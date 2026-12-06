/**
 * Experiment for the User ID stories (G-29 to G-35): can a user sign in with an
 * email OR a User ID like USR000001 in the same field, and do failed attempts
 * map to the same account? Everything is created in ISOLATION so Dolphin React
 * and the existing database connection are not touched:
 *
 *   - a new database connection `Dolphin-UserID-Test` with email and username as identifiers
 *   - a new test application `Dolphin UserID Test (R&D)` that can use ONLY that connection
 *   - two test users with the usernames USR000001 and USR000002
 *
 *   npm run userid:experiment -- setup      # create everything, print what to test
 *   npm run userid:experiment -- cleanup    # delete users, application and connection
 *
 * Needs AUTH0_DOMAIN and AUTH0_MANAGEMENT_TOKEN (a short-lived Management API
 * token with the connections, clients and users scopes). Log every run in
 * docs/auth0/auth0-configuration-and-plan.md, section 4.
 */
import { randomBytes } from "node:crypto";

import { ManagementClient } from "auth0";

const domain = process.env.AUTH0_DOMAIN ?? "";
const token = process.env.AUTH0_MANAGEMENT_TOKEN ?? "";
const command = process.argv[2];

if (!domain || !token || (command !== "setup" && command !== "cleanup")) {
    console.error("Usage: npm run userid:experiment -- setup|cleanup (needs AUTH0_DOMAIN, AUTH0_MANAGEMENT_TOKEN)");
    process.exit(1);
}

const CONNECTION = "Dolphin-UserID-Test";
const APP = "Dolphin UserID Test (R&D)";
const USERS = [
    { email: "userid.test1@looop.co.jp", username: "USR000001" },
    { email: "userid.test2@looop.co.jp", username: "USR000002" },
];

const management = new ManagementClient({ domain, token });

async function collect<T>(pageable: AsyncIterable<T>): Promise<T[]> {
    const items: T[] = [];
    for await (const item of pageable) items.push(item);
    return items;
}

async function findConnection() {
    const all = await collect(await management.connections.list({ name: CONNECTION }));
    return all.find((c) => c.name === CONNECTION);
}

async function findApp() {
    const all = await collect(await management.clients.list());
    return all.find((c) => c.name === APP);
}

async function setup() {
    let connection = await findConnection();
    if (connection) {
        console.log(`[exists] connection ${CONNECTION}`);
    } else {
        connection = await management.connections.create({
            name: CONNECTION,
            strategy: "auth0",
            options: {
                attributes: {
                    email: {
                        identifier: { active: true },
                        signup: { status: "required", verification: { active: false } },
                    },
                    username: {
                        identifier: { active: true },
                        signup: { status: "required" },
                        validation: {
                            min_length: 9,
                            max_length: 9,
                            allowed_types: { email: false, phone_number: false },
                        },
                    },
                },
                precedence: ["email", "phone_number", "username"],
                disable_signup: true,
                passwordPolicy: "good",
            },
        });
        console.log(`[create] connection ${CONNECTION}`);
    }
    if (!connection.id) throw new Error("Connection has no id");

    let app = await findApp();
    if (app) {
        console.log(`[exists] application ${APP}`);
    } else {
        app = await management.clients.create({
            name: APP,
            app_type: "spa",
            callbacks: ["http://127.0.0.1:5173/"],
            allowed_logout_urls: ["http://127.0.0.1:5173/"],
            web_origins: ["http://127.0.0.1:5173"],
            grant_types: ["implicit", "authorization_code", "refresh_token"],
        });
        console.log(`[create] application ${APP}`);
    }
    if (!app.client_id) throw new Error("Application has no client id");

    // Only the test connection may be used by the test application.
    const enabled = await collect(await management.clients.connections.get(app.client_id));
    for (const other of enabled) {
        if (other.id && other.id !== connection.id) {
            await management.connections.clients.update(other.id, [
                { client_id: app.client_id, status: false },
            ]);
            console.log(`[disable] ${other.name} for the test application`);
        }
    }
    await management.connections.clients.update(connection.id, [
        { client_id: app.client_id, status: true },
    ]);
    console.log("[ensure] test connection enabled for the test application");

    // Auth0 only lets the Management API create users in a connection that is enabled for the
    // application the token came from (the "azp" claim), so enable it there as well.
    const caller = (JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as { azp?: string }).azp;
    if (caller) {
        await management.connections.clients.update(connection.id, [{ client_id: caller, status: true }]);
        console.log("[ensure] test connection enabled for the application that owns the management token");
    }

    const password = `Tt-${randomBytes(9).toString("base64url")}9!`;
    for (const user of USERS) {
        try {
            const created = await management.users.create({
                connection: CONNECTION,
                email: user.email,
                username: user.username,
                password,
                email_verified: true,
            });
            console.log(`[create] user ${user.username} ${user.email} -> ${created.user_id}`);
        } catch (error) {
            console.log(`[skip] user ${user.username}: ${(error as Error).message}`);
        }
    }

    console.log("\nTest application client id:", app.client_id);
    console.log("Test password for both users (throwaway, shown once):", password);
    console.log(
        `\nSign-in address:\nhttps://${domain}/authorize?response_type=token&client_id=${app.client_id}&redirect_uri=http://127.0.0.1:5173/&scope=openid`,
    );
}

async function cleanup() {
    const connection = await findConnection();
    if (connection?.id) {
        const users = await collect(
            await management.users.list({ q: `identities.connection:"${CONNECTION}"`, search_engine: "v3" }),
        );
        for (const user of users) {
            if (user.user_id) {
                await management.users.delete(user.user_id);
                console.log(`[delete] user ${user.user_id}`);
            }
        }
    }
    const app = await findApp();
    if (app?.client_id) {
        await management.clients.delete(app.client_id);
        console.log(`[delete] application ${APP}`);
    }
    if (connection?.id) {
        await management.connections.delete(connection.id);
        console.log(`[delete] connection ${CONNECTION}`);
    }
    console.log("Cleanup done.");
}

await (command === "setup" ? setup() : cleanup());
