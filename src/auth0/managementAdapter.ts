import { ManagementClient } from "auth0";

import { EmailAlreadyUsedError, type UserAdminPort } from "@/users/userAdminService";

interface ManagementAdapterOptions {
    domain: string;
    clientId: string;
    clientSecret: string;
}

/** Calls the Auth0 Management API with the machine-to-machine app. */
export function createManagementAdapter({
    domain,
    clientId,
    clientSecret,
}: ManagementAdapterOptions): UserAdminPort {
    const management = new ManagementClient({ domain, clientId, clientSecret });

    return {
        async setBlocked(userId, blocked) {
            await management.users.update(userId, { blocked });
        },
        async deleteSessions(userId) {
            await management.users.sessions.delete(userId);
        },
        async revokeRefreshTokens(userId) {
            await management.users.refreshToken.delete(userId);
        },
        async createUser({ email, password, connection }) {
            try {
                const user = await management.users.create({
                    email,
                    password,
                    connection,
                    email_verified: false,
                    verify_email: false,
                });
                if (!user.user_id) throw new Error("Auth0 returned no user id");
                return { userId: user.user_id };
            } catch (error) {
                if ((error as { statusCode?: number }).statusCode === 409) {
                    throw new EmailAlreadyUsedError();
                }
                throw error;
            }
        },
        async getUserEmail(userId) {
            const user = await management.users.get(userId, { fields: "email", include_fields: true });
            if (!user.email) throw new Error("The account has no email address");
            return user.email;
        },
        async createPasswordChangeTicket({ userId, resultUrl, ttlSeconds }) {
            const { ticket } = await management.tickets.changePassword({
                user_id: userId,
                result_url: resultUrl,
                ttl_sec: ttlSeconds,
                // Opening the link proves the user owns the email address.
                mark_email_as_verified: true,
            });
            return ticket;
        },
    };
}
