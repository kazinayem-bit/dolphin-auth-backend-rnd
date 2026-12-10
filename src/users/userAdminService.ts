import { randomBytes } from "node:crypto";

import { onCustomDomain } from "@/mail/linkHost";
import type { Mailer } from "@/mail/mailer";
import { invitationMail, unlockMail, type MailLanguage } from "@/mail/templates";

/** The Auth0 calls the service needs. Kept small so tests can replace it. */
export interface UserAdminPort {
    setBlocked(userId: string, blocked: boolean): Promise<void>;
    deleteSessions(userId: string): Promise<void>;
    revokeRefreshTokens(userId: string): Promise<void>;
    /** Throws EmailAlreadyUsedError when the email already has an account. */
    createUser(input: {
        email: string;
        password: string;
        connection: string;
    }): Promise<{ userId: string }>;
    /** The email address of the account. */
    getUserEmail(userId: string): Promise<string>;
    /** Returns the link that lets the user set their own password. Sends no email. */
    createPasswordChangeTicket(input: {
        userId: string;
        resultUrl: string;
        ttlSeconds: number;
    }): Promise<string>;
}

export interface UserAdminHooks {
    /** Called after an account was unblocked. */
    onUnblocked?: (userId: string) => void;
}

export class EmailAlreadyUsedError extends Error {
    constructor() {
        super("An account with this email already exists");
    }
}

export interface InvitationSettings {
    /** Auth0 database connection the new users are created in. */
    connection: string;
    /** Where the user lands after setting the password (the app). */
    resultUrl: string;
    /** How long the invitation link works. */
    ttlSeconds: number;
    /** Sends the invitation and unlock emails. Dolphin sends them; Auth0 sends none. */
    mailer: Mailer;
    /** How long the reset link in the unlock email works (the story wants 30 minutes). */
    unlockTtlSeconds: number;
    /** Custom domain the links are put on (the custom screens need it). */
    customDomain?: string;
    language: MailLanguage;
}

/** A password nobody knows: the user sets their own through the invitation link. */
const randomPassword = () => `${randomBytes(32).toString("base64url")}aA1!`;

/**
 * Admin actions on a user's account.
 *
 * Blocking uses Auth0's administrator block, which "does not expire
 * automatically" (gap G-02). Ending sessions and revoking refresh tokens are
 * both needed because a deleted session alone can leave refresh tokens alive
 * (gap G-07). Access tokens already issued stay valid until they expire.
 */
export class UserAdminService {
    constructor(
        private readonly auth0: UserAdminPort,
        private readonly invitation?: InvitationSettings,
        private readonly generatePassword: () => string = randomPassword,
        private readonly hooks: UserAdminHooks = {},
    ) {}

    /**
     * Invites a new user (story: the admin sends the invitation, the user opens
     * the link from the email). Creates the account with a password nobody knows
     * and emails a one-time link where the user sets their own. The link is not
     * returned: only the user who owns the email address may have it.
     */
    async invite(email: string): Promise<{ userId: string }> {
        const { userId } = await this.auth0.createUser({
            email,
            password: this.generatePassword(),
            connection: this.settings().connection,
        });
        await this.sendInvitation(userId, email);
        return { userId };
    }

    /**
     * Emails a new link to a user who has not set a password yet (resend).
     * Links sent earlier stop working: Auth0 makes only the newest ticket valid.
     */
    async reinvite(userId: string): Promise<void> {
        await this.sendInvitation(userId, await this.auth0.getUserEmail(userId));
    }

    private settings(): InvitationSettings {
        if (!this.invitation) throw new Error("Invitations are not configured");
        return this.invitation;
    }

    private async sendInvitation(userId: string, email: string): Promise<void> {
        const { resultUrl, ttlSeconds, mailer, customDomain, language } = this.settings();
        const ticket = await this.auth0.createPasswordChangeTicket({ userId, resultUrl, ttlSeconds });
        await mailer.send(
            invitationMail({
                to: email,
                link: onCustomDomain(ticket, customDomain),
                validMinutes: Math.round(ttlSeconds / 60),
                language,
            }),
        );
    }

    /** Ends every session of the user and stops renewal of their tokens. */
    async endAllSessions(userId: string): Promise<void> {
        await this.auth0.deleteSessions(userId);
        await this.auth0.revokeRefreshTokens(userId);
    }

    /** Blocks the account, then ends its sessions. */
    async block(userId: string): Promise<void> {
        await this.auth0.setBlocked(userId, true);
        await this.endAllSessions(userId);
    }

    /**
     * Unblocks the account. Auth0's log has no entry that says an account was unblocked, so the
     * lockout counter is told here (`onUnblocked`) and starts again from zero.
     * When emails are configured, the user gets one email that says the account is unlocked
     * and carries a reset link (US-09, G-13).
     */
    async unblock(userId: string): Promise<void> {
        await this.auth0.setBlocked(userId, false);
        this.hooks.onUnblocked?.(userId);
        if (this.invitation) await this.sendUnlock(userId, this.invitation);
    }

    private async sendUnlock(userId: string, settings: InvitationSettings): Promise<void> {
        const { resultUrl, unlockTtlSeconds, mailer, customDomain, language } = settings;
        const [email, ticket] = await Promise.all([
            this.auth0.getUserEmail(userId),
            this.auth0.createPasswordChangeTicket({ userId, resultUrl, ttlSeconds: unlockTtlSeconds }),
        ]);
        await mailer.send(
            unlockMail({
                to: email,
                link: onCustomDomain(ticket, customDomain),
                validMinutes: Math.round(unlockTtlSeconds / 60),
                language,
            }),
        );
    }
}
