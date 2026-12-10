import { describe, expect, it } from "vitest";

import { ManagementRequestError, type ManagementRequest } from "@/auth0/managementRequest";
import {
    appAddresses,
    buildPatchBody,
    buildSettingSteps,
    diffWanted,
    explainFailure,
    formatResults,
    hasFailures,
    runSettingSteps,
    type SettingsConfig,
} from "@/auth0/tenantSettings";

const CONFIG: SettingsConfig = {
    sessionIdleMinutes: 30,
    sessionAbsoluteMinutes: 720,
    frontendClientId: "client123",
    appUrl: "https://dev.dolphin.looop.co.jp",
    dbConnection: "Username-Password-Authentication",
    passwordMinLength: 12,
    passwordHistorySize: 1,
};

/** A tenant that answers GET from a map and records every PATCH. */
function fakeTenant(data: Record<string, unknown>, failing: Record<string, ManagementRequestError> = {}) {
    const patches: Array<{ path: string; body: unknown }> = [];
    const request: ManagementRequest = async (method, path, body) => {
        const error = failing[path];
        if (error) throw error;
        if (method === "PATCH") {
            patches.push({ path, body });
            return {};
        }
        if (!(path in data)) throw new ManagementRequestError(404, "not_found", `No ${path}`, method, path);
        return data[path];
    };
    return { request, patches };
}

const TENANT_AS_WANTED = {
    "tenants/settings": {
        idle_session_lifetime: 0.5,
        session_lifetime: 12,
        idle_ephemeral_session_lifetime: 0.5,
        ephemeral_session_lifetime: 12,
        error_page: { url: "https://dev.dolphin.looop.co.jp/auth-error", show_log_link: false, html: "" },
    },
    prompts: { identifier_first: false },
    "attack-protection/brute-force-protection": { shields: ["block"], max_attempts: 10 },
    "attack-protection/suspicious-ip-throttling": { shields: ["block"] },
    "clients/client123": { initiate_login_uri: "https://dev.dolphin.looop.co.jp/" },
    "connections?name=Username-Password-Authentication&strategy=auth0": [
        { id: "con_1", name: "Username-Password-Authentication" },
    ],
    "connections/con_1": {
        options: {
            disable_signup: true,
            password_options: {
                complexity: {
                    min_length: 12,
                    character_types: ["uppercase", "number", "special"],
                    character_type_rule: "all",
                },
                history: { active: true, size: 1 },
            },
        },
    },
};

describe("diffWanted", () => {
    it("returns nothing when the tenant already has the wanted values", () => {
        expect(diffWanted({ a: 1, extra: "x" }, { a: 1 })).toEqual([]);
    });

    it("names each differing key with the old and the new value", () => {
        expect(diffWanted({ a: 1, b: 2 }, { a: 1, b: 3 })).toEqual([{ key: "b", now: 2, wanted: 3 }]);
    });

    it("looks inside nested objects and leaves other nested keys alone", () => {
        const changes = diffWanted({ error_page: { url: "", html: "<p>x</p>" } }, { error_page: { url: "https://x" } });
        expect(changes).toEqual([{ key: "error_page.url", now: "", wanted: "https://x" }]);
    });

    it("compares lists by content", () => {
        expect(diffWanted({ shields: ["block", "user_notification"] }, { shields: ["block"] })).toHaveLength(1);
        expect(diffWanted({ shields: ["block"] }, { shields: ["block"] })).toEqual([]);
    });
});

describe("buildPatchBody", () => {
    it("merges a nested object with the current one, because Auth0 replaces nested objects whole", () => {
        const body = buildPatchBody(
            { error_page: { html: "<p>x</p>", show_log_link: true, url: "" } },
            { error_page: { url: "https://x" } },
        );
        expect(body).toEqual({ error_page: { html: "<p>x</p>", show_log_link: true, url: "https://x" } });
    });

    it("sends top-level values as they are", () => {
        expect(buildPatchBody({ shields: ["block", "user_notification"] }, { shields: ["block"] })).toEqual({
            shields: ["block"],
        });
    });
});

describe("explainFailure", () => {
    it("tells the token is not accepted on 401", () => {
        const text = explainFailure(new ManagementRequestError(401, "invalid_token", "bad", "GET", "x"));
        expect(text).toContain("new one");
        expect(text).toContain("AUTH0_MANAGEMENT_TOKEN");
    });

    it("treats a malformed token (400 from Auth0) as a token problem", () => {
        const text = explainFailure(
            new ManagementRequestError(400, "invalid_request", "Bad HTTP authentication header format", "GET", "x"),
        );
        expect(text).toContain("AUTH0_MANAGEMENT_TOKEN");
    });

    it("names the missing scope on 403", () => {
        const error = new ManagementRequestError(
            403,
            "insufficient_scope",
            "Insufficient scope, expected any of: update:clients",
            "PATCH",
            "clients/x",
        );
        expect(explainFailure(error, { scopes: ["update:clients"] })).toContain("update:clients");
    });

    it("falls back to the scopes of the step on 403 without a hint", () => {
        const error = new ManagementRequestError(403, "access_denied", "nope", "GET", "x");
        expect(explainFailure(error, { scopes: ["read:prompts", "update:prompts"] })).toContain("read:prompts");
    });

    it("explains a missing object on 404 and a network failure", () => {
        expect(explainFailure(new ManagementRequestError(404, "not_found", "No client", "GET", "x"))).toContain(
            "Not found",
        );
        expect(explainFailure(new ManagementRequestError(0, "network", "fetch failed", "GET", "x"))).toContain(
            "Cannot reach Auth0",
        );
    });

    it("understands the errors of the auth0 SDK (statusCode and body)", () => {
        const text = explainFailure({ statusCode: 403, message: "Forbidden", body: { message: "expected any of: create:users" } });
        expect(text).toContain("create:users");
    });
});

describe("buildSettingSteps", () => {
    it("skips the login URI step with the setting to fill in when the app is not configured", () => {
        const step = buildSettingSteps({ ...CONFIG, frontendClientId: "", appUrl: "" }).find((s) => s.id === "login-uri");
        expect(step?.skip).toContain("AUTH0_FRONTEND_CLIENT_ID");
        expect(step?.skip).toContain("APP_URL");
    });

    it("skips the error page step until its address is set", () => {
        const step = buildSettingSteps({ ...CONFIG, appUrl: "" }).find((s) => s.id === "error-page");
        expect(step?.skip).toContain("APP_URL");
    });

    it("builds both addresses from one app address, with or without a trailing slash", () => {
        const wanted = { loginUri: "https://dev.dolphin.looop.co.jp/", errorPageUrl: "https://dev.dolphin.looop.co.jp/auth-error" };
        expect(appAddresses("https://dev.dolphin.looop.co.jp")).toEqual(wanted);
        expect(appAddresses("https://dev.dolphin.looop.co.jp/")).toEqual(wanted);
    });

    it("turns the minutes of the stories into the hours Auth0 stores", () => {
        const tenant = fakeTenant({ "tenants/settings": {} });
        const step = buildSettingSteps(CONFIG).find((s) => s.id === "sessions");
        return step!.plan(tenant.request).then(({ changes }) => {
            expect(changes).toContainEqual({ key: "idle_session_lifetime", now: undefined, wanted: 0.5 });
            expect(changes).toContainEqual({ key: "session_lifetime", now: undefined, wanted: 12 });
        });
    });
});

describe("runSettingSteps", () => {
    it("reports ok for every step and writes nothing when the tenant is already as wanted", async () => {
        const tenant = fakeTenant(TENANT_AS_WANTED);
        const results = await runSettingSteps(tenant.request, buildSettingSteps(CONFIG), true);
        expect(results.map((r) => r.status)).toEqual(Array(7).fill("ok"));
        expect(tenant.patches).toEqual([]);
    });

    it("dry run lists the changes and writes nothing", async () => {
        const tenant = fakeTenant({ ...TENANT_AS_WANTED, prompts: { identifier_first: true } });
        const results = await runSettingSteps(tenant.request, buildSettingSteps(CONFIG), false);
        expect(results.find((r) => r.id === "login-profile")?.status).toBe("would-change");
        expect(tenant.patches).toEqual([]);
    });

    it("apply writes only the steps that differ", async () => {
        const tenant = fakeTenant({ ...TENANT_AS_WANTED, prompts: { identifier_first: true } });
        const results = await runSettingSteps(tenant.request, buildSettingSteps(CONFIG), true);
        expect(results.find((r) => r.id === "login-profile")?.status).toBe("changed");
        expect(tenant.patches).toEqual([{ path: "prompts", body: { identifier_first: false } }]);
    });

    it("keeps going after a failed step and gives the reason", async () => {
        const denied = new ManagementRequestError(403, "insufficient_scope", "expected any of: read:prompts", "GET", "prompts");
        const tenant = fakeTenant(TENANT_AS_WANTED, { prompts: denied });
        const results = await runSettingSteps(tenant.request, buildSettingSteps(CONFIG), true);
        const failed = results.find((r) => r.id === "login-profile");
        expect(failed?.status).toBe("failed");
        expect(failed?.reason).toContain("read:prompts");
        expect(results.find((r) => r.id === "brute-force")?.status).toBe("ok");
        expect(hasFailures(results)).toBe(true);
    });

    it("records a not configured step as skipped, not as a failure", async () => {
        const tenant = fakeTenant(TENANT_AS_WANTED);
        const results = await runSettingSteps(tenant.request, buildSettingSteps({ ...CONFIG, appUrl: "" }), true);
        expect(results.find((r) => r.id === "error-page")?.status).toBe("skipped");
        expect(hasFailures(results)).toBe(false);
    });

    it("fixes the password rules and the sign-up switch of the connection together", async () => {
        const tenant = fakeTenant({
            ...TENANT_AS_WANTED,
            "connections/con_1": { options: { disable_signup: false, password_options: { complexity: { min_length: 8 } } } },
        });
        const results = await runSettingSteps(tenant.request, buildSettingSteps(CONFIG), true);
        expect(results.find((r) => r.id === "connection")?.status).toBe("changed");
        const patch = tenant.patches.find((p) => p.path === "connections/con_1")?.body as {
            options: { disable_signup: boolean; password_options: { complexity: { min_length: number } } };
        };
        expect(patch.options.disable_signup).toBe(true);
        expect(patch.options.password_options.complexity.min_length).toBe(12);
    });

    it("reports a missing connection as a failure with its name", async () => {
        const tenant = fakeTenant({ ...TENANT_AS_WANTED, "connections?name=Username-Password-Authentication&strategy=auth0": [] });
        const results = await runSettingSteps(tenant.request, buildSettingSteps(CONFIG), true);
        const failed = results.find((r) => r.id === "connection");
        expect(failed?.status).toBe("failed");
        expect(failed?.reason).toContain("Username-Password-Authentication");
    });
});

describe("formatResults", () => {
    it("prints the change under a step and the reason under a skipped step", async () => {
        const tenant = fakeTenant({ ...TENANT_AS_WANTED, prompts: { identifier_first: true } });
        const results = await runSettingSteps(tenant.request, buildSettingSteps({ ...CONFIG, appUrl: "" }), false);
        const text = formatResults(results).join("\n");
        expect(text).toContain("identifier_first: true -> false");
        expect(text).toContain("Reason: Not configured: set APP_URL");
    });
});
