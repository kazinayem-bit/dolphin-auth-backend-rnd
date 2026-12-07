import { randomBytes } from "node:crypto";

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
    /** Returns the link that lets the user set their own password. */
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
     * and returns a one-time link where the user sets their own. Sending the
     * email is the caller's job until an email provider is set up (gap G-15).
     */
    async invite(email: string): Promise<{ userId: string; invitationUrl: string }> {
        const { userId } = await this.auth0.createUser({
            email,
            password: this.generatePassword(),
            connection: this.settings().connection,
        });
        return { userId, invitationUrl: await this.invitationLink(userId) };
    }

    /**
     * Gives a new link to a user who has not set a password yet (resend).
     * Links given out earlier keep working until they expire (Auth0 cannot
     * cancel a ticket).
     */
    async reinvite(userId: string): Promise<{ invitationUrl: string }> {
        return { invitationUrl: await this.invitationLink(userId) };
    }

    private settings(): InvitationSettings {
        if (!this.invitation) throw new Error("Invitations are not configured");
        return this.invitation;
    }

    private invitationLink(userId: string): Promise<string> {
        const { resultUrl, ttlSeconds } = this.settings();
        return this.auth0.createPasswordChangeTicket({ userId, resultUrl, ttlSeconds });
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
     */
    async unblock(userId: string): Promise<void> {
        await this.auth0.setBlocked(userId, false);
        this.hooks.onUnblocked?.(userId);
    }
}
