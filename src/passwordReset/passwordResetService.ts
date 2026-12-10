import { onCustomDomain } from "@/mail/linkHost";
import type { Mailer } from "@/mail/mailer";
import { passwordResetMail, type MailLanguage } from "@/mail/templates";
import type { RequestRateLimiter } from "@/passwordReset/requestRateLimiter";

export interface PasswordResetAccount {
    userId: string;
    email: string;
    /** Auth0's administrator block: locked or deactivated accounts. */
    blocked: boolean;
    emailVerified: boolean;
}

/** The Auth0 calls the service needs. Kept small so tests can replace it. */
export interface PasswordResetPort {
    /** Finds the account by email or User ID, or null when there is none. */
    findAccount(identifier: string): Promise<PasswordResetAccount | null>;
    /** Creates a one-time link where the account's user chooses a new password. Sends no email. */
    createResetTicket(userId: string, ttlSeconds: number): Promise<string>;
}

/** How the reset email is made and sent. Dolphin sends it; Auth0 sends nothing. */
export interface PasswordResetDelivery {
    mailer: Mailer;
    /** How long the link works (the story wants 30 minutes). */
    ttlSeconds: number;
    /** Custom domain the link is put on (the custom screens need it). */
    customDomain?: string;
    language: MailLanguage;
}

export type PasswordResetRequestResult =
    | { status: "rate-limited"; retryAfterSeconds: number }
    /** `done` finishes when the email was sent; the caller must not wait for it. */
    | { status: "accepted"; done: Promise<void> };

/** Same account whatever the case of the typed email or User ID. */
export function normalizeIdentifier(identifier: string): string {
    return identifier.trim().toLowerCase();
}

/**
 * Forgot password (G-35): accepts an email or a User ID.
 *
 * The answer must not tell whether the account exists (G-05), so:
 * - the account is looked up for every request, so known and unknown identifiers cost the same;
 * - the limit applies to the account when there is one (so email and User ID share it,
 *   G-12) and to the typed identifier when there is not;
 * - the link and email are only made afterwards, in the background, so its time is not visible;
 * - blocked accounts (locked, deactivated) and accounts whose email is not verified get the
 *   same answer but no email: a reset must not unlock an account (G-13).
 */
export class PasswordResetService {
    constructor(
        private readonly port: PasswordResetPort,
        private readonly limiter: RequestRateLimiter,
        private readonly delivery: PasswordResetDelivery,
    ) {}

    async request(rawIdentifier: string): Promise<PasswordResetRequestResult> {
        const identifier = normalizeIdentifier(rawIdentifier);
        const account = await this.port.findAccount(identifier);

        const key = account ? `account:${account.userId}` : `identifier:${identifier}`;
        const limit = this.limiter.attempt(key);
        if (!limit.allowed) {
            return { status: "rate-limited", retryAfterSeconds: limit.retryAfterSeconds };
        }

        const eligible = account && !account.blocked && account.emailVerified;
        return {
            status: "accepted",
            done: eligible ? this.sendLink(account) : Promise.resolve(),
        };
    }

    private async sendLink(account: PasswordResetAccount): Promise<void> {
        const { mailer, ttlSeconds, customDomain, language } = this.delivery;
        const ticket = await this.port.createResetTicket(account.userId, ttlSeconds);
        await mailer.send(
            passwordResetMail({
                to: account.email,
                link: onCustomDomain(ticket, customDomain),
                validMinutes: Math.round(ttlSeconds / 60),
                language,
            }),
        );
    }
}
