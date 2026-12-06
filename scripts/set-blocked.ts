/**
 * Sets or removes Auth0's administrator block on one user, for manual tests
 * (for example: what does the login page show for a blocked account, G-06).
 * It uses the same call as the backend's block and unblock routes.
 *
 *   npm run set-blocked -- <userId> true     # block
 *   npm run set-blocked -- <userId> false    # unblock
 *
 * Use a TEST user only. Needs AUTH0_DOMAIN, AUTH0_M2M_CLIENT_ID,
 * AUTH0_M2M_CLIENT_SECRET (scope update:users).
 */
import { ManagementClient } from "auth0";

const [userId, flag] = process.argv.slice(2);
const domain = process.env.AUTH0_DOMAIN ?? "";
const clientId = process.env.AUTH0_M2M_CLIENT_ID ?? "";
const clientSecret = process.env.AUTH0_M2M_CLIENT_SECRET ?? "";

if (!userId || (flag !== "true" && flag !== "false")) {
    console.error("Usage: npm run set-blocked -- <userId> true|false");
    process.exit(1);
}
if (!domain || !clientId || !clientSecret) {
    console.error("Set AUTH0_DOMAIN, AUTH0_M2M_CLIENT_ID and AUTH0_M2M_CLIENT_SECRET.");
    process.exit(1);
}

const management = new ManagementClient({ domain, clientId, clientSecret });
const blocked = flag === "true";
await management.users.update(userId, { blocked });
const user = await management.users.get(userId);
console.log(`${user.email}: blocked is now ${String(user.blocked ?? false)}`);
