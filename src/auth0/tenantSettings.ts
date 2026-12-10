/**
 * The repeatable tenant settings that `npm run tenant:setup` puts in place, so Dev, staging and
 * production are configured the same way with one command. Each setting is a "step": it reads what
 * the tenant has now, compares it with what we want, and (with --apply) writes only what differs.
 * A failed or not configured step never stops the others; the run ends with one list of reasons.
 *
 * Every change made by an applied step still needs its row in section 4 of the plan document.
 */
import { ManagementRequestError, type ManagementRequest } from "./managementRequest.ts";
import { applyPasswordPolicy, hasPasswordPolicy } from "./passwordPolicy.ts";

type Json = Record<string, unknown>;

export interface SettingsConfig {
    /** Tenant session limits from the stories (US-10: 30 minutes idle, US-11: 12 hours absolute). */
    sessionIdleMinutes: number;
    sessionAbsoluteMinutes: number;
    /** Public client id of the app users sign in to (Dolphin React). */
    frontendClientId: string;
    /**
     * HTTPS address of the Dolphin app in this environment. The Application Login URI is this address
     * and the tenant Error Page is its `/auth-error` page.
     */
    appUrl: string;
    /** Database connection and its password rules (US-01, US-06). */
    dbConnection: string;
    passwordMinLength: number;
    passwordHistorySize: number;
}

export interface Change {
    key: string;
    now: unknown;
    wanted: unknown;
}

export interface SettingStep {
    id: string;
    title: string;
    /** Management API scopes the token needs for this step (named in the failure reason). */
    scopes: string[];
    /** Set when the step cannot run because something is not configured: says what to set. */
    skip?: string;
    /** Reads the tenant, returns the changes still to make (empty = already as wanted) and a writer. */
    plan: (request: ManagementRequest) => Promise<{ changes: Change[]; write: () => Promise<void> }>;
}

export type StepStatus = "ok" | "changed" | "would-change" | "skipped" | "failed";

export interface StepResult {
    id: string;
    title: string;
    status: StepStatus;
    /** For skipped and failed: why, and what to do. */
    reason?: string;
    changes: Change[];
}

const isObject = (value: unknown): value is Json =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** Compares with sorted keys, so key order never counts as a difference. */
function canonical(value: unknown): string {
    const sort = (item: unknown): unknown => {
        if (Array.isArray(item)) return item.map(sort);
        if (isObject(item)) {
            return Object.fromEntries(
                Object.keys(item)
                    .sort()
                    .map((key) => [key, sort(item[key])]),
            );
        }
        return item;
    };
    return JSON.stringify(sort(value));
}

/** The wanted values that the current object does not have yet. Only the keys in `wanted` are looked at. */
export function diffWanted(current: Json, wanted: Json, prefix = ""): Change[] {
    const changes: Change[] = [];
    for (const [key, value] of Object.entries(wanted)) {
        const now = current[key];
        if (isObject(value) && isObject(now)) {
            changes.push(...diffWanted(now, value, `${prefix}${key}.`));
        } else if (canonical(now) !== canonical(value)) {
            changes.push({ key: `${prefix}${key}`, now, wanted: value });
        }
    }
    return changes;
}

/**
 * The PATCH body: the wanted keys only. A nested object is merged with the current one first,
 * because Auth0 replaces a nested object as a whole (for example `error_page`).
 */
export function buildPatchBody(current: Json, wanted: Json): Json {
    const body: Json = {};
    for (const [key, value] of Object.entries(wanted)) {
        const now = current[key];
        body[key] = isObject(value) && isObject(now) ? { ...now, ...value } : value;
    }
    return body;
}

/** A step that reads one object, compares it with the wanted keys and PATCHes the object. */
function patchStep(options: {
    id: string;
    title: string;
    scopes: string[];
    path: string;
    wanted: Json;
    skip?: string;
}): SettingStep {
    const { path, wanted } = options;
    return {
        id: options.id,
        title: options.title,
        scopes: options.scopes,
        skip: options.skip,
        plan: async (request) => {
            const current = ((await request("GET", path)) ?? {}) as Json;
            return {
                changes: diffWanted(current, wanted),
                write: async () => {
                    await request("PATCH", path, buildPatchBody(current, wanted));
                },
            };
        },
    };
}

/** Database connection: password rules and signup switched off (admin-controlled onboarding). */
function connectionStep(config: SettingsConfig): SettingStep {
    return {
        id: "connection",
        title: `Database connection "${config.dbConnection}": password rules, sign-up off`,
        scopes: ["read:connections", "update:connections"],
        plan: async (request) => {
            const name = encodeURIComponent(config.dbConnection);
            const found = (await request("GET", `connections?name=${name}&strategy=auth0`)) as Json[];
            const connection = (Array.isArray(found) ? found : []).find((item) => item.name === config.dbConnection);
            if (!connection?.id) {
                throw new ManagementRequestError(
                    404,
                    "not_found",
                    `Connection "${config.dbConnection}" not found`,
                    "GET",
                    "connections",
                );
            }
            const path = `connections/${connection.id}`;
            const full = (await request("GET", path)) as Json;
            const options = (full.options ?? {}) as Json;
            const policy = { minLength: config.passwordMinLength, historySize: config.passwordHistorySize };

            const changes: Change[] = [];
            if (!hasPasswordPolicy(options, policy)) {
                changes.push({
                    key: "options.password_options",
                    now: (options.password_options as Json | undefined)?.complexity,
                    wanted: `min length ${policy.minLength}, uppercase + number + special, history ${policy.historySize}`,
                });
            }
            if (options.disable_signup !== true) {
                changes.push({ key: "options.disable_signup", now: options.disable_signup, wanted: true });
            }
            return {
                changes,
                write: async () => {
                    await request("PATCH", path, {
                        options: { ...applyPasswordPolicy(options, policy), disable_signup: true },
                    });
                },
            };
        },
    };
}

/** The app address with one trailing slash, and the address of its error page. */
export function appAddresses(appUrl: string): { loginUri: string; errorPageUrl: string } {
    const base = appUrl.trim().replace(/\/+$/, "");
    return { loginUri: `${base}/`, errorPageUrl: `${base}/auth-error` };
}

/** All settings steps for one environment. A step with something missing in the config says what to set. */
export function buildSettingSteps(config: SettingsConfig): SettingStep[] {
    const { loginUri, errorPageUrl } = appAddresses(config.appUrl);
    const idleHours = config.sessionIdleMinutes / 60;
    const absoluteHours = config.sessionAbsoluteMinutes / 60;
    return [
        patchStep({
            id: "sessions",
            title: `Session lifetimes: ${config.sessionIdleMinutes} min idle, ${config.sessionAbsoluteMinutes} min maximum`,
            scopes: ["read:tenant_settings", "update:tenant_settings"],
            path: "tenants/settings",
            wanted: {
                idle_session_lifetime: idleHours,
                session_lifetime: absoluteHours,
                idle_ephemeral_session_lifetime: idleHours,
                ephemeral_session_lifetime: absoluteHours,
            },
        }),
        patchStep({
            id: "login-profile",
            title: "Authentication profile: Identifier + Password (not Identifier First)",
            scopes: ["read:prompts", "update:prompts"],
            path: "prompts",
            wanted: { identifier_first: false },
        }),
        patchStep({
            id: "brute-force",
            title: "Brute-force protection: block only, no Auth0 email to the user",
            scopes: ["read:attack_protection", "update:attack_protection"],
            path: "attack-protection/brute-force-protection",
            wanted: { shields: ["block"] },
        }),
        patchStep({
            id: "suspicious-ip",
            title: "Suspicious IP throttling: block only, no Auth0 email to admins",
            scopes: ["read:attack_protection", "update:attack_protection"],
            path: "attack-protection/suspicious-ip-throttling",
            wanted: { shields: ["block"] },
        }),
        patchStep({
            id: "login-uri",
            title: `Application Login URI of the app: ${config.appUrl ? loginUri : "(not set)"}`,
            scopes: ["read:clients", "update:clients"],
            path: `clients/${config.frontendClientId}`,
            wanted: { initiate_login_uri: loginUri },
            skip:
                !config.frontendClientId || !config.appUrl
                    ? "Not configured: set AUTH0_FRONTEND_CLIENT_ID and APP_URL (the HTTPS address of the Dolphin app in this environment) in .env"
                    : undefined,
        }),
        patchStep({
            id: "error-page",
            title: `Tenant Error Page: redirect to ${config.appUrl ? errorPageUrl : "(not set)"}`,
            scopes: ["read:tenant_settings", "update:tenant_settings"],
            path: "tenants/settings",
            wanted: { error_page: { url: errorPageUrl, show_log_link: false } },
            skip: config.appUrl
                ? undefined
                : "Not configured: set APP_URL (the HTTPS address of the Dolphin app in this environment) in .env. Run the setup after that app version, with its /auth-error page, is deployed",
        }),
        connectionStep(config),
    ];
}

/** Settings we cannot set by API yet, listed at the end of every run so nobody assumes they are done. */
export const MANUAL_SETTINGS = [
    "Security > Multi-factor Auth > Additional Settings > \"Allow users to skip MFA on trusted browsers\" = off (no confirmed API field)",
    "Applications > Dolphin React > Application URIs (callback, logout, web origins) of this environment",
    "Custom screens (ACUL): deployed by the toolkit pipeline (Deploy step), not by this script",
];

/** Turns a failed call into a sentence that says what to fix. */
export function explainFailure(error: unknown, step?: Pick<SettingStep, "scopes">): string {
    // The `auth0` SDK's errors carry statusCode and body; our own helper carries status and code.
    const e = error as {
        status?: number;
        statusCode?: number;
        code?: string;
        message?: string;
        body?: { errorCode?: string; message?: string };
    };
    const status = e.status ?? e.statusCode ?? 0;
    const code = e.code ?? e.body?.errorCode ?? "";
    const message = e.body?.message ?? e.message ?? String(error);
    const scopes = step?.scopes.length ? ` (needs: ${step.scopes.join(", ")})` : "";

    if (status === 0 && code === "network") {
        return `Cannot reach Auth0: ${message}. Check AUTH0_DOMAIN, the network and the company proxy`;
    }
    if (status === 401 || /authentication header|invalid.?token|jwt/i.test(message)) {
        return "The Management token is not accepted (expired or wrong tenant). Get a new one from API Explorer and put it in AUTH0_MANAGEMENT_TOKEN";
    }
    if (status === 403) {
        const expected = /expected any of: ([^"]+)/.exec(message)?.[1];
        return `The token may not do this: ${expected ? `needs ${expected}` : `missing scope${scopes}`}. Add the scope to the token's application and run again`;
    }
    if (status === 404) return `Not found: ${message}. Check the id or name set in .env`;
    if (status === 429) return "Auth0 rate limit reached. Wait a minute and run again";
    if (status === 400 || status === 422) return `Auth0 refused the value: ${message}`;
    return `${message}${status ? ` (HTTP ${status})` : ""}`;
}

/**
 * Runs every step on its own: a failure or a missing setting is recorded and the next step still runs.
 * Without `apply` nothing is written.
 */
export async function runSettingSteps(
    request: ManagementRequest,
    steps: SettingStep[],
    apply: boolean,
): Promise<StepResult[]> {
    const results: StepResult[] = [];
    for (const step of steps) {
        const base = { id: step.id, title: step.title };
        if (step.skip) {
            results.push({ ...base, status: "skipped", reason: step.skip, changes: [] });
            continue;
        }
        try {
            const { changes, write } = await step.plan(request);
            if (changes.length === 0) {
                results.push({ ...base, status: "ok", changes });
            } else if (!apply) {
                results.push({ ...base, status: "would-change", changes });
            } else {
                await write();
                results.push({ ...base, status: "changed", changes });
            }
        } catch (error) {
            results.push({ ...base, status: "failed", reason: explainFailure(error, step), changes: [] });
        }
    }
    return results;
}

const LABEL: Record<StepStatus, string> = {
    ok: "[ok]            ",
    changed: "[changed]       ",
    "would-change": "[would change]  ",
    skipped: "[SKIPPED]       ",
    failed: "[FAILED]        ",
};

/** The lines printed for the results: one line per step, then the changes or the reason under it. */
export function formatResults(results: StepResult[]): string[] {
    const lines: string[] = [];
    for (const result of results) {
        lines.push(`${LABEL[result.status]}${result.title}`);
        for (const change of result.changes) {
            lines.push(`                  ${change.key}: ${JSON.stringify(change.now)} -> ${JSON.stringify(change.wanted)}`);
        }
        if (result.reason) lines.push(`                  Reason: ${result.reason}`);
    }
    return lines;
}

/** True when the run must end with a failure exit code: a step failed. (Skipped steps only warn.) */
export const hasFailures = (results: StepResult[]): boolean => results.some((r) => r.status === "failed");
