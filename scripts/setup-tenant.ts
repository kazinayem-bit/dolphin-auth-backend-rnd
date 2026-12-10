/**
 * Sets up the Auth0 tenant objects the backend R&D needs. Safe to re-run:
 * every step checks first and only creates what is missing.
 *
 * Dry run (default): prints what it would do, changes nothing.
 *   npm run tenant:setup
 * Apply:
 *   npm run tenant:setup -- --apply
 *
 * It also puts the repeatable tenant settings in place (session lifetimes, login profile, attack
 * protection emails, Application Login URI, Error Page, database connection rules), so Dev, staging and
 * production are configured the same way. A setting that is not configured or that fails is listed with
 * its reason at the end; the other steps still run. See "The setup script" in the plan document.
 *
 * Needs AUTH0_DOMAIN and AUTH0_MANAGEMENT_TOKEN (a short-lived token from
 * Dashboard > Applications > APIs > Auth0 Management API > API Explorer).
 * The token is used only here and is never stored.
 * Log every applied step in docs/auth0/auth0-configuration-and-plan.md, section 4.
 */
import { ManagementClient } from "auth0";

import { createManagementRequest } from "../src/auth0/managementRequest.ts";
import { buildPostLoginActionCode, postLoginActionNeedsUpdate } from "../src/auth0/postLoginAction.ts";
import {
    MANUAL_SETTINGS,
    buildSettingSteps,
    explainFailure,
    formatResults,
    hasFailures,
    runSettingSteps,
} from "../src/auth0/tenantSettings.ts";

const apply = process.argv.includes("--apply");

const domain = process.env.AUTH0_DOMAIN ?? "";
const token = process.env.AUTH0_MANAGEMENT_TOKEN ?? "";
const audience = process.env.AUTH0_API_IDENTIFIER || "https://api.dolphin.looop.co.jp";
const rolesClaim = process.env.ROLES_CLAIM || "https://dolphin.looop.co.jp/roles";
const adminRole = process.env.ADMIN_ROLE || "admin";

const API_NAME = "Dolphin Backend API (R&D)";
const ADMIN_PERMISSION = "admin:users";
const M2M_NAME = "Dolphin Auth Backend R&D (M2M)";
const ACTION_NAME = "Add roles to tokens";
const M2M_SCOPES = [
    "read:users",
    "update:users",
    "delete:sessions",
    "delete:refresh_tokens",
    "create:users",
    "create:user_tickets",
    // Reads the logs, to measure how fast failed logins show up (lockout, G-01 to G-05)
    "read:logs",
];

const sessionStartedClaim =
    process.env.SESSION_STARTED_CLAIM || "https://dolphin.looop.co.jp/session_started_at";

const actionCode = buildPostLoginActionCode({ rolesClaim, sessionStartedClaim });

const missing = [
    !domain && "AUTH0_DOMAIN (the tenant domain, for example looop-dev.jp.auth0.com)",
    !token &&
        "AUTH0_MANAGEMENT_TOKEN (a short-lived token: Dashboard > Applications > APIs > Auth0 Management API > API Explorer)",
].filter(Boolean);
if (missing.length > 0) {
    console.error("Cannot start. Not set in the .env file:");
    for (const name of missing) console.error(`  - ${name}`);
    process.exit(1);
}

const management = new ManagementClient({ domain, token });
const mgmtAudience = `https://${domain}/api/v2/`;

async function collect<T>(pageable: AsyncIterable<T>): Promise<T[]> {
    const items: T[] = [];
    for await (const item of pageable) items.push(item);
    return items;
}

function step(done: boolean, text: string): boolean {
    console.log(`${done ? "[exists]" : apply ? "[create]" : "[would create]"} ${text}`);
    return !done && apply;
}

async function setupObjects() {
    console.log(`${apply ? "APPLY" : "DRY RUN"} on ${domain}\n`);

    // 1. API (audience) with the admin permission and RBAC switched on
    const servers = await collect(await management.resourceServers.list());
    let api = servers.find((s) => s.identifier === audience);
    if (step(Boolean(api), `API "${API_NAME}" (${audience})`)) {
        api = await management.resourceServers.create({
            identifier: audience,
            name: API_NAME,
            signing_alg: "RS256",
            enforce_policies: true,
            token_dialect: "access_token_authz",
            scopes: [{ value: ADMIN_PERMISSION, description: "Use the admin routes" }],
        });
    }

    // 2. Role "admin" holding the admin permission
    const roles = await collect(await management.roles.list());
    let role = roles.find((r) => r.name === adminRole);
    if (step(Boolean(role), `Role "${adminRole}"`)) {
        role = await management.roles.create({
            name: adminRole,
            description: "Can use the Dolphin admin routes",
        });
    }
    if (role?.id && apply) {
        await management.roles.permissions.add(role.id, {
            permissions: [
                { resource_server_identifier: audience, permission_name: ADMIN_PERMISSION },
            ],
        });
        console.log(`[ensure] permission ${ADMIN_PERMISSION} on role ${adminRole}`);
    }

    // 3. Action that puts the roles into the tokens, bound to the login flow
    const actions = await collect(await management.actions.list());
    let action = actions.find((a) => a.name === ACTION_NAME);
    if (
        step(Boolean(action), `Action "${ACTION_NAME}" (claim ${rolesClaim}), deployed + bound to post-login`)
    ) {
        action = await management.actions.create({
            name: ACTION_NAME,
            supported_triggers: [{ id: "post-login", version: "v3" }],
            code: actionCode,
            runtime: "node22",
        });
    }
    // An Action that exists but has other code (an older version, or edited by hand) is brought up to
    // date, so every environment ends up with the same code and the same claim names.
    let codeChanged = false;
    if (action?.id) {
        const current = await management.actions.get(action.id);
        codeChanged = postLoginActionNeedsUpdate(current.code, actionCode);
        console.log(
            `${codeChanged ? (apply ? "[update]" : "[would update]") : "[exists]"} code of Action "${ACTION_NAME}"`,
        );
        if (codeChanged && apply) {
            await management.actions.update(action.id, { code: actionCode });
        }
    }
    if (apply && action?.id) {
        // The new or changed action must be built before it can be deployed.
        for (let i = 0; i < 20; i++) {
            const current = await management.actions.get(action.id);
            if (current.status === "built") break;
            await new Promise((resolve) => setTimeout(resolve, 1500));
        }
        await management.actions.deploy(action.id);
        const bound = await collect(
            await management.actions.triggers.bindings.list("post-login"),
        );
        const existing = bound.map((b) => ({
            ref: { type: "action_id" as const, value: b.action?.id ?? "" },
            display_name: b.display_name,
        }));
        if (!existing.some((b) => b.ref.value === action!.id)) {
            await management.actions.triggers.bindings.updateMany("post-login", {
                bindings: [
                    ...existing,
                    { ref: { type: "action_id", value: action.id }, display_name: ACTION_NAME },
                ],
            });
            console.log("[ensure] action bound to post-login");
        }
    }

    // 4. Machine-to-machine app for the Management API, minimum scopes only
    const clients = await collect(await management.clients.list());
    let m2m = clients.find((c) => c.name === M2M_NAME);
    if (step(Boolean(m2m), `M2M app "${M2M_NAME}" with ${M2M_SCOPES.join(", ")}`)) {
        m2m = await management.clients.create({
            name: M2M_NAME,
            app_type: "non_interactive",
            grant_types: ["client_credentials"],
        });
    }
    if (m2m?.client_id) {
        const grants = await collect(
            await management.clientGrants.list({ client_id: m2m.client_id, audience: mgmtAudience }),
        );
        const grant = grants[0];
        if (!grant) {
            if (apply) {
                await management.clientGrants.create({
                    client_id: m2m.client_id,
                    audience: mgmtAudience,
                    scope: M2M_SCOPES,
                });
            }
            console.log(`${apply ? "[create]" : "[would create]"} Management API grant`);
        } else {
            // Add scopes that are missing. Scopes already granted are never removed.
            const missing = M2M_SCOPES.filter((scope) => !(grant.scope ?? []).includes(scope));
            if (missing.length > 0 && apply && grant.id) {
                await management.clientGrants.update(grant.id, {
                    scope: [...(grant.scope ?? []), ...missing],
                });
            }
            console.log(
                missing.length === 0
                    ? "[exists] Management API grant has all scopes"
                    : `${apply ? "[update]" : "[would update]"} Management API grant, add: ${missing.join(", ")}`,
            );
        }
        if (apply) {
            console.log(`\nM2M client id: ${m2m.client_id}`);
            console.log("Copy the client secret from the dashboard into .env (it is not printed here).");
        }
    }

}

/** The repeatable settings. Each step runs on its own, so one failure never hides the others. */
async function setupSettings(): Promise<boolean> {
    console.log("\nTenant settings");
    const results = await runSettingSteps(
        createManagementRequest(domain, token),
        buildSettingSteps({
            sessionIdleMinutes: Number(process.env.SESSION_IDLE_MINUTES) || 30,
            sessionAbsoluteMinutes: Number(process.env.SESSION_ABSOLUTE_MINUTES) || 720,
            frontendClientId: process.env.AUTH0_FRONTEND_CLIENT_ID ?? "",
            appUrl: process.env.APP_URL ?? "",
            dbConnection: process.env.AUTH0_DB_CONNECTION || "Username-Password-Authentication",
            passwordMinLength: Number(process.env.PASSWORD_MIN_LENGTH) || 12,
            passwordHistorySize: Number(process.env.PASSWORD_HISTORY_SIZE) || 1,
        }),
        apply,
    );
    for (const line of formatResults(results)) console.log(line);

    console.log("\nNot done by this script (do by hand):");
    for (const item of MANUAL_SETTINGS) console.log(`  - ${item}`);

    const skipped = results.filter((r) => r.status === "skipped").length;
    if (skipped > 0) console.log(`\n${skipped} setting(s) skipped because they are not configured (see the reasons above).`);
    return !hasFailures(results);
}

async function main() {
    let objectsOk = true;
    try {
        await setupObjects();
    } catch (error) {
        objectsOk = false;
        console.error(`\n[FAILED] Tenant objects (API, role, Action, M2M app): ${explainFailure(error)}`);
    }
    const settingsOk = await setupSettings();

    console.log(
        apply
            ? "\nDone. Add a row per changed setting or created object to section 4 of docs/auth0/auth0-configuration-and-plan.md."
            : "\nDry run only. Re-run with --apply to make the changes.",
    );
    if (!objectsOk || !settingsOk) {
        console.error("\nSome steps FAILED (see [FAILED] above). Fix the reason and run again: finished steps are not repeated.");
        process.exit(1);
    }
}

main().catch((error) => {
    console.error(explainFailure(error));
    process.exit(1);
});
