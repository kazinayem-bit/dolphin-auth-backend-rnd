/**
 * Read-only check of the lockout adapters against the tenant: reads the login results of the last
 * N minutes (default 120) and looks up one account's status. Changes nothing, blocks nothing.
 *
 *   npm run lockout:smoke -- 120 auth0|6b15054abd9d72730bdf0b81
 *
 * Needs AUTH0_DOMAIN, AUTH0_M2M_CLIENT_ID, AUTH0_M2M_CLIENT_SECRET (scopes read:logs, read:users).
 */
import { createAccountStatusAdapter, createLoginLogAdapter } from "@/auth0/lockoutAdapters";

const options = {
    domain: process.env.AUTH0_DOMAIN ?? "",
    clientId: process.env.AUTH0_M2M_CLIENT_ID ?? "",
    clientSecret: process.env.AUTH0_M2M_CLIENT_SECRET ?? "",
};
const minutes = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 120);
const userId = process.argv.find((a) => a.includes("|"));

const started = performance.now();
const events = await createLoginLogAdapter(options).fetchSince(new Date(Date.now() - minutes * 60_000).toISOString());
const took = performance.now() - started;

const byType = new Map<string, number>();
for (const event of events) byType.set(event.type, (byType.get(event.type) ?? 0) + 1);
console.log(`Last ${minutes} min: ${events.length} login results in ${took.toFixed(0)} ms`, Object.fromEntries(byType));
const newest = events.at(-1);
if (newest) console.log("Newest:", { type: newest.type, date: newest.date, hasUserId: Boolean(newest.userId) });

if (userId) console.log(`Status of ${userId}:`, await createAccountStatusAdapter(options).status(userId));
