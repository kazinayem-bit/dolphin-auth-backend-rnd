/**
 * Sets the password rules of the Auth0 database connection to the story rules (US-01, US-06, G-18):
 * at least 12 characters, uppercase, number, special character, no reuse of the previous password.
 *
 * Dry run (default): shows the current and the wanted rules, changes nothing.
 *   npm run password:policy
 * Apply:
 *   npm run password:policy -- --apply
 *
 * Settings (in .env, see .env.example): PASSWORD_MIN_LENGTH (default 12), PASSWORD_HISTORY_SIZE
 * (default 1: blocks the password being replaced, 2 also the one before) and AUTH0_DB_CONNECTION
 * (default Username-Password-Authentication).
 *
 * Needs AUTH0_DOMAIN and AUTH0_MANAGEMENT_TOKEN with the scopes read:connections and
 * update:connections (a short-lived token, like for tenant:setup; never stored).
 * Log every applied change in docs/auth0/auth0-configuration-and-plan.md, section 4.
 */
import { ManagementClient } from "auth0";

import { loadEnv } from "../src/config/env.ts";
import {
    applyPasswordPolicy,
    hasPasswordPolicy,
} from "../src/auth0/passwordPolicy.ts";

const apply = process.argv.includes("--apply");
const env = loadEnv();
const domain = env.AUTH0_DOMAIN;
const token = process.env.AUTH0_MANAGEMENT_TOKEN ?? "";
const connectionName = env.AUTH0_DB_CONNECTION;

if (!token) {
    console.error(
        "Set AUTH0_MANAGEMENT_TOKEN (scopes read:connections, update:connections).",
    );
    process.exit(1);
}

const settings = {
    minLength: env.PASSWORD_MIN_LENGTH,
    historySize: env.PASSWORD_HISTORY_SIZE,
};
const management = new ManagementClient({ domain, token });

const page = await management.connections.list({
    name: connectionName,
    strategy: ["auth0"],
});
const connections: Array<{ id?: string; name?: string }> = [];
for await (const item of page) connections.push(item);
const found = connections.find((item) => item.name === connectionName);
if (!found?.id) {
    console.error(`Connection "${connectionName}" not found.`);
    process.exit(1);
}

const connection = await management.connections.get(found.id);
const options = (connection.options ?? {}) as Record<string, unknown>;
const complexity = (options.password_options ?? {}) as {
    complexity?: unknown;
    history?: unknown;
};

console.log(`Connection: ${connectionName} (${found.id})`);
console.log(
    "Now:   ",
    JSON.stringify({
        complexity: complexity.complexity,
        history: complexity.history,
    }),
);
console.log("Wanted:", JSON.stringify(settings));

if (hasPasswordPolicy(options, settings)) {
    console.log("Already set. Nothing to do.");
    process.exit(0);
}
if (!apply) {
    console.log("Dry run. Run again with --apply to change it.");
    process.exit(0);
}

await management.connections.update(found.id, {
    options: applyPasswordPolicy(options, settings),
});
console.log("Done. Add a row to the change log (plan doc, section 4).");
