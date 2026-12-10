import { ManagementClient } from "auth0";

import type { PasswordResetAccount, PasswordResetPort } from "@/passwordReset/passwordResetService";

interface PasswordResetAdapterOptions {
    domain: string;
    /** Machine-to-machine app (scope read:users) used to find the account. */
    clientId: string;
    clientSecret: string;
    /** Database connection the users are in. */
    connection: string;
    /** Public client ID of the application the reset link is for (for example Dolphin React). */
    resetClientId: string;
}

/** Quotes a value for an Auth0 user search (Lucene) so typed text cannot change the query. */
export function quoteForSearch(value: string): string {
    return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Calls Auth0: finds the account and creates the reset link (Dolphin emails it). */
export function createPasswordResetAdapter({
    domain,
    clientId,
    clientSecret,
    connection,
    resetClientId,
}: PasswordResetAdapterOptions): PasswordResetPort {
    const management = new ManagementClient({ domain, clientId, clientSecret });

    return {
        async findAccount(identifier): Promise<PasswordResetAccount | null> {
            // The by-email lookup is consistent at once. The username search can lag behind a
            // new account by a few seconds (search index).
            const users = identifier.includes("@")
                ? await management.users.listUsersByEmail({ email: identifier })
                : await firstPage(
                      management.users.list({
                          q: `username:${quoteForSearch(identifier)}`,
                          search_engine: "v3",
                          per_page: 2,
                      }),
                  );

            const user = users.find((candidate) =>
                candidate.identities?.some((identity) => identity.connection === connection),
            );
            if (!user?.user_id || !user.email) return null;
            return {
                userId: user.user_id,
                email: user.email,
                blocked: Boolean(user.blocked),
                emailVerified: Boolean(user.email_verified),
            };
        },

        async createResetTicket(userId, ttlSeconds) {
            // A ticket only gives the link; Auth0 sends no email for it.
            const { ticket } = await management.tickets.changePassword({
                user_id: userId,
                client_id: resetClientId,
                ttl_sec: ttlSeconds,
            });
            return ticket;
        },
    };
}

async function firstPage<T>(pageable: Promise<AsyncIterable<T>>): Promise<T[]> {
    const items: T[] = [];
    for await (const item of await pageable) {
        items.push(item);
        if (items.length >= 2) break;
    }
    return items;
}
