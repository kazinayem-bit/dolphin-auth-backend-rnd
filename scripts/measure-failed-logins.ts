/**
 * Measures how fast the Auth0 logs show failed logins, to decide how the
 * backend can build the lockout (gaps G-01, G-02, G-04, G-05, G-34).
 *
 * It does NOT make login attempts. Start it, then make wrong-password attempts
 * for a TEST user by hand or with the headless browser. It watches the tenant
 * logs for the given time and reports, per event type, how long after the event
 * time each way of reading the logs first showed it:
 *
 *   checkpoint  GET /api/v2/logs?from=<last log id>&take=100  (what a poller would use)
 *   search      GET /api/v2/logs?q=date:[<start> TO *]        (search index)
 *
 * A log stream (webhook) is not measured here: it needs a public HTTPS address.
 *
 * Run (the M2M app needs the read:logs scope):
 *   npm run measure:logs -- 240            # watch for 240 seconds (default 180)
 *
 * Needs AUTH0_DOMAIN, AUTH0_M2M_CLIENT_ID and AUTH0_M2M_CLIENT_SECRET.
 * The lag is "first seen here" minus Auth0's event time, so it includes any
 * difference between this computer's clock and Auth0's. Polling every 2 seconds
 * adds up to 2 seconds. Nothing secret is printed.
 */
export {};

const domain = process.env.AUTH0_DOMAIN ?? "";
const clientId = process.env.AUTH0_M2M_CLIENT_ID ?? "";
const clientSecret = process.env.AUTH0_M2M_CLIENT_SECRET ?? "";
const watchSeconds = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 180);
const POLL_MS = 2000;

if (!domain || !clientId || !clientSecret) {
    console.error("Set AUTH0_DOMAIN, AUTH0_M2M_CLIENT_ID and AUTH0_M2M_CLIENT_SECRET.");
    process.exit(1);
}

interface LogEvent {
    log_id: string;
    type: string;
    date: string;
    user_id?: string;
    user_name?: string;
    description?: string;
}

async function getToken(): Promise<string> {
    const response = await fetch(`https://${domain}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            grant_type: "client_credentials",
            client_id: clientId,
            client_secret: clientSecret,
            audience: `https://${domain}/api/v2/`,
        }),
    });
    const body = (await response.json()) as { access_token?: string; error_description?: string };
    if (!body.access_token) throw new Error(`Token request failed: ${body.error_description}`);
    return body.access_token;
}

let token = await getToken();
const tokenFetchedAt = Date.now();

async function logs(query: string): Promise<LogEvent[]> {
    if (Date.now() - tokenFetchedAt > 20 * 60_000) token = await getToken();
    const response = await fetch(`https://${domain}/api/v2/logs?${query}`, {
        headers: { authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
        const text = await response.text();
        throw new Error(`Logs API ${response.status}: ${text.slice(0, 200)}`);
    }
    return (await response.json()) as LogEvent[];
}

const startIso = new Date(Date.now() - 2000).toISOString();
const latest = await logs("per_page=1&sort=date:-1");
let checkpoint = latest[0]?.log_id;

const seenCheckpoint = new Map<string, number>();
const seenSearch = new Map<string, number>();
const events = new Map<string, LogEvent>();

console.log(`Watching ${domain} for ${watchSeconds} s. Make the wrong-password attempts now.`);

const end = Date.now() + watchSeconds * 1000;
while (Date.now() < end) {
    const now = Date.now();

    const newer = await logs(`take=100${checkpoint ? `&from=${checkpoint}` : ""}`);
    for (const event of newer) {
        events.set(event.log_id, event);
        if (!seenCheckpoint.has(event.log_id)) seenCheckpoint.set(event.log_id, now);
        checkpoint = event.log_id;
    }

    const found = await logs(
        `q=${encodeURIComponent(`date:[${startIso} TO *]`)}&sort=date:1&per_page=100`,
    );
    for (const event of found) {
        events.set(event.log_id, event);
        if (!seenSearch.has(event.log_id)) seenSearch.set(event.log_id, now);
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}

const seconds = (ms: number | undefined) => (ms === undefined ? "never" : (ms / 1000).toFixed(1));
const rows = [...events.values()]
    .filter((e) => Date.parse(e.date) >= Date.parse(startIso))
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));

console.log("\nEvents (lag = seconds from Auth0 event time to first seen here)");
console.log("type | event time (UTC) | user | checkpoint lag | search lag");
for (const e of rows) {
    const t = Date.parse(e.date);
    const user = e.user_id ?? e.user_name ?? "(no user)";
    const cp = seenCheckpoint.get(e.log_id);
    const se = seenSearch.get(e.log_id);
    console.log(
        [
            e.type,
            e.date.slice(11, 19),
            user,
            seconds(cp === undefined ? undefined : cp - t),
            seconds(se === undefined ? undefined : se - t),
        ].join(" | "),
    );
}

function median(values: number[]) {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
}

console.log("\nPer type: count, median and max lag in seconds (checkpoint / search)");
const byType = new Map<string, LogEvent[]>();
for (const e of rows) byType.set(e.type, [...(byType.get(e.type) ?? []), e]);
for (const [type, list] of byType) {
    const lag = (seen: Map<string, number>) =>
        list.flatMap((e) => {
            const s = seen.get(e.log_id);
            return s === undefined ? [] : [s - Date.parse(e.date)];
        });
    const cp = lag(seenCheckpoint);
    const se = lag(seenSearch);
    const fmt = (v: number[]) =>
        v.length ? `${seconds(median(v))} / ${seconds(Math.max(...v))}` : "never seen";
    console.log(`${type}: ${list.length} events, checkpoint ${fmt(cp)}, search ${fmt(se)}`);
}
