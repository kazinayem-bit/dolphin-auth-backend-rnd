import type { TimedLoginLogEvent, LoginLogPort } from "@/lockout/loginLogPort";
import type { AccountStatus, AccountStatusPort } from "@/lockout/lockoutMonitor";

interface AdapterOptions {
    domain: string;
    /** Machine-to-machine app with the scopes read:logs and read:users. */
    clientId: string;
    clientSecret: string;
    /** Replaceable for tests. */
    fetchImpl?: typeof fetch;
}

interface RawLogEntry {
    log_id: string;
    type: string;
    date: string;
    user_id?: string;
    user_name?: string;
    /** The entry has more fields (IP address, client, description): they are never read. */
    [field: string]: unknown;
}

/** Wrong password, unknown identifier, successful login. */
const LOGIN_RESULT_TYPES = ["fp", "fu", "s"];
const PAGE_SIZE = 100;
/** The logs search stops at 1000 results; ten pages is more than 5 seconds of logins will ever make. */
const MAX_PAGES = 10;

/** Keeps only what the counter needs: never the IP address, tokens or the description. */
export function toLoginEvent(raw: RawLogEntry): TimedLoginLogEvent {
    return {
        id: raw.log_id,
        type: raw.type,
        date: raw.date,
        ...(raw.user_id ? { userId: raw.user_id } : {}),
        ...(raw.user_name ? { userName: raw.user_name } : {}),
    };
}

/** One Management API token, renewed shortly before it ends. */
function tokenSource({ domain, clientId, clientSecret, fetchImpl = fetch }: AdapterOptions) {
    let token: { value: string; until: number } | undefined;
    return async (): Promise<string> => {
        if (token && token.until > Date.now()) return token.value;
        const response = await fetchImpl(`https://${domain}/oauth/token`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                grant_type: "client_credentials",
                client_id: clientId,
                client_secret: clientSecret,
                audience: `https://${domain}/api/v2/`,
            }),
        });
        const body = (await response.json()) as { access_token?: string; expires_in?: number };
        if (!response.ok || !body.access_token) {
            throw new Error(`Could not get a Management API token (status ${response.status})`);
        }
        token = { value: body.access_token, until: Date.now() + Math.max((body.expires_in ?? 600) - 60, 30) * 1000 };
        return token.value;
    };
}

/** Reads login results from the tenant log by date (the search reading, 1 to 3 seconds late). */
export function createLoginLogAdapter(options: AdapterOptions): LoginLogPort {
    const { domain, fetchImpl = fetch } = options;
    const getToken = tokenSource(options);

    return {
        async fetchSince(isoTime) {
            const query = `date:[${isoTime} TO *] AND (${LOGIN_RESULT_TYPES.map((t) => `type:${t}`).join(" OR ")})`;
            const events: TimedLoginLogEvent[] = [];
            for (let page = 0; page < MAX_PAGES; page++) {
                const params = new URLSearchParams({
                    q: query,
                    sort: "date:1",
                    per_page: String(PAGE_SIZE),
                    page: String(page),
                });
                const response = await fetchImpl(`https://${domain}/api/v2/logs?${params}`, {
                    headers: { authorization: `Bearer ${await getToken()}` },
                });
                if (!response.ok) throw new Error(`Auth0 logs answered status ${response.status}`);
                const entries = (await response.json()) as RawLogEntry[];
                events.push(...entries.filter((e) => LOGIN_RESULT_TYPES.includes(e.type)).map(toLoginEvent));
                if (entries.length < PAGE_SIZE) break;
            }
            return events;
        },
    };
}

/** Looks an account up by its user ID. */
export function createAccountStatusAdapter(options: AdapterOptions): AccountStatusPort {
    const { domain, fetchImpl = fetch } = options;
    const getToken = tokenSource(options);

    return {
        async status(userId): Promise<AccountStatus> {
            const response = await fetchImpl(
                `https://${domain}/api/v2/users/${encodeURIComponent(userId)}?fields=blocked,email_verified`,
                { headers: { authorization: `Bearer ${await getToken()}` } },
            );
            if (response.status === 404) return "pending";
            if (!response.ok) throw new Error(`Auth0 users answered status ${response.status}`);
            const user = (await response.json()) as { blocked?: boolean; email_verified?: boolean };
            if (user.blocked) return "blocked";
            return user.email_verified ? "active" : "pending";
        },
    };
}
