/**
 * Shows which fields the Auth0 logs carry for failed-login events, to see
 * whether the backend can tell which account an attempt belongs to (G-04, G-05).
 *
 *   npm run inspect:logs                 # last 15 minutes, types fp, fu
 *   npm run inspect:logs -- 60 fp,fu,s   # last 60 minutes, those types
 *   npm run inspect:logs -- 10 all list  # every event type of the last 10 minutes, one line each
 *
 * Prints, per event type, the field names of the newest event and the
 * identifying fields (user id, typed user name, connection, description). It does not print IP
 * addresses, tokens or passwords. Needs AUTH0_DOMAIN, AUTH0_M2M_CLIENT_ID,
 * AUTH0_M2M_CLIENT_SECRET (scope read:logs).
 */
export {};

const domain = process.env.AUTH0_DOMAIN ?? "";
const clientId = process.env.AUTH0_M2M_CLIENT_ID ?? "";
const clientSecret = process.env.AUTH0_M2M_CLIENT_SECRET ?? "";
const minutes = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 15);
const types = (process.argv.find((a) => /^[a-z_,]+$/.test(a)) ?? "fp,fu").split(",");

if (!domain || !clientId || !clientSecret) {
    console.error("Set AUTH0_DOMAIN, AUTH0_M2M_CLIENT_ID and AUTH0_M2M_CLIENT_SECRET.");
    process.exit(1);
}

const tokenResponse = await fetch(`https://${domain}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
        grant_type: "client_credentials",
        client_id: clientId,
        client_secret: clientSecret,
        audience: `https://${domain}/api/v2/`,
    }),
});
const { access_token: token } = (await tokenResponse.json()) as { access_token?: string };
if (!token) throw new Error("Could not get a Management API token");

const since = new Date(Date.now() - minutes * 60_000).toISOString();
const query =
    types[0] === "all"
        ? `date:[${since} TO *]`
        : `date:[${since} TO *] AND type:(${types.join(" OR ")})`;
const response = await fetch(
    `https://${domain}/api/v2/logs?q=${encodeURIComponent(query)}&sort=date:-1&per_page=100`,
    { headers: { authorization: `Bearer ${token}` } },
);
if (!response.ok) throw new Error(`Logs API ${response.status}: ${(await response.text()).slice(0, 200)}`);
const events = (await response.json()) as Record<string, unknown>[];

console.log(`${events.length} events of type ${types.join(", ")} in the last ${minutes} minutes\n`);

if (process.argv.includes("list")) {
    // One line per event, oldest first: time, type, account, typed name, application, text
    for (const event of [...events].reverse()) {
        console.log(
            [
                String(event.date).slice(11, 19),
                event.type,
                event.user_id || "(no user id)",
                event.user_name || "(no user name)",
                event.client_name ?? "-",
                event.description ?? "",
            ].join(" | "),
        );
    }
    process.exit(0);
}
const newestByType = new Map<string, Record<string, unknown>>();
for (const event of events) {
    const type = String(event.type);
    if (!newestByType.has(type)) newestByType.set(type, event);
}
for (const [type, event] of newestByType) {
    const details = (event.details ?? {}) as Record<string, unknown>;
    console.log(`type ${type}`);
    console.log("  fields:", Object.keys(event).filter((k) => k !== "ip").join(", "));
    console.log("  details fields:", Object.keys(details).join(", ") || "(none)");
    console.log("  user_id:", event.user_id ?? "(absent)");
    console.log("  user_name:", event.user_name ?? "(absent)");
    console.log("  connection:", event.connection ?? "(absent)");
    console.log("  description:", event.description ?? "(absent)");
    console.log("  client_name:", event.client_name ?? "(absent)");
    const request = (details.request ?? {}) as Record<string, unknown>;
    const body = (request.body ?? {}) as Record<string, unknown>;
    console.log("  details.request.body fields:", Object.keys(body).join(", ") || "(none)");
    console.log("  typed username in body:", body.username ?? body.email ?? "(absent)");
    console.log();
}
