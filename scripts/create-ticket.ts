/**
 * Creates a password-change link for one user, the same call the backend uses
 * for invitations, to try the flow by hand (for example G-14: is the user signed
 * in after setting the password?).
 *
 *   npm run ticket -- <userId> <resultUrl|-> [clientId]
 *
 * Auth0 does not allow a resultUrl together with a clientId. With a clientId (and "-" as the
 * resultUrl) Auth0 sends the user to the application's first Allowed Callback URL after the password is set. Use a TEST user only. Needs AUTH0_DOMAIN, AUTH0_M2M_CLIENT_ID,
 * AUTH0_M2M_CLIENT_SECRET (scope create:user_tickets). The link is a secret:
 * do not paste it into chats or tickets.
 */
import { ManagementClient } from "auth0";

const [userId, resultUrl, clientId] = process.argv.slice(2);
const domain = process.env.AUTH0_DOMAIN ?? "";
const m2mId = process.env.AUTH0_M2M_CLIENT_ID ?? "";
const m2mSecret = process.env.AUTH0_M2M_CLIENT_SECRET ?? "";

if (!userId || !resultUrl) {
    console.error("Usage: npm run ticket -- <userId> <resultUrl|-> [clientId]");
    process.exit(1);
}
if (!domain || !m2mId || !m2mSecret) {
    console.error("Set AUTH0_DOMAIN, AUTH0_M2M_CLIENT_ID and AUTH0_M2M_CLIENT_SECRET.");
    process.exit(1);
}

const management = new ManagementClient({ domain, clientId: m2mId, clientSecret: m2mSecret });
const { ticket } = await management.tickets.changePassword({
    user_id: userId,
    ...(resultUrl !== "-" ? { result_url: resultUrl } : {}),
    ttl_sec: 3600,
    mark_email_as_verified: true,
    ...(clientId ? { client_id: clientId } : {}),
});
console.log(ticket);
