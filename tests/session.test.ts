import { describe, expect, it, vi } from "vitest";

import { buildApp } from "@/app";
import { FakeMailer } from "@/mail/mailer";
import { userFromClaims, type AuthenticatedUser, type TokenVerifier } from "@/auth/tokenVerifier";
import { SessionPolicy } from "@/session/sessionPolicy";
import { UserAdminService, type UserAdminPort } from "@/users/userAdminService";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 11, 8, 9, 0, 0);

function setup() {
    const clock = { now: START };
    const port: UserAdminPort = {
        setBlocked: vi.fn().mockResolvedValue(undefined),
        deleteSessions: vi.fn().mockResolvedValue(undefined),
        revokeRefreshTokens: vi.fn().mockResolvedValue(undefined),
        createUser: vi.fn().mockResolvedValue({ userId: "auth0|new" }),
        getUserEmail: vi.fn().mockResolvedValue("user@example.com"),
        createPasswordChangeTicket: vi.fn().mockResolvedValue("https://tenant/lo/reset?ticket=abc#"),
    };
    const users: Record<string, AuthenticatedUser> = {
        admin: { userId: "auth0|a", roles: ["admin"], sessionStartedAt: START, issuedAt: START },
        member: { userId: "auth0|m", roles: ["member"], sessionStartedAt: START, issuedAt: START },
        // a token from before the Action was updated: no session start
        old: { userId: "auth0|o", roles: ["admin"], issuedAt: START },
    };
    const verifyToken: TokenVerifier = async (token) => {
        const user = users[token];
        if (!user) throw new Error("bad token");
        return user;
    };
    const app = buildApp({
        verifyToken,
        userAdmin: new UserAdminService(
            port,
            {
                connection: "db",
                resultUrl: "http://app",
                ttlSeconds: 86400,
                mailer: new FakeMailer(() => {}),
                unlockTtlSeconds: 1800,
                language: "en",
            },
            () => "generated-password",
        ),
        adminRole: "admin",
        sessionPolicy: new SessionPolicy({
            idleMinutes: 30,
            absoluteMinutes: 720,
            now: () => clock.now,
        }),
        logger: false,
    });
    return { app, port, clock };
}

const extend = (app: ReturnType<typeof setup>["app"], token?: string) =>
    app.inject({
        method: "POST",
        url: "/session/extend",
        headers: token ? { authorization: `Bearer ${token}` } : {},
    });

describe("POST /session/extend", () => {
    it("returns the server time and both expiry times", async () => {
        const { app, clock } = setup();
        clock.now = START + 10 * MINUTE;

        const response = await extend(app, "member");

        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({
            resultCode: "0",
            data: {
                server_time: new Date(START + 10 * MINUTE).toISOString(),
                idle_expires_at: new Date(START + 40 * MINUTE).toISOString(),
                absolute_expires_at: new Date(START + 12 * HOUR).toISOString(),
            },
        });
    });

    it("moves the idle time with each call and never the 12-hour time", async () => {
        const { app, clock } = setup();
        clock.now = START + 10 * MINUTE;
        const first = (await extend(app, "member")).json().data;
        clock.now = START + 25 * MINUTE;
        const second = (await extend(app, "member")).json().data;

        expect(second.idle_expires_at).not.toBe(first.idle_expires_at);
        expect(second.absolute_expires_at).toBe(first.absolute_expires_at);
    });

    it("needs a valid token but no role", async () => {
        const { app } = setup();
        expect((await extend(app)).statusCode).toBe(401);
        expect((await extend(app, "nope")).statusCode).toBe(401);
        expect((await extend(app, "member")).statusCode).toBe(200);
    });

    it("refuses an idle session with SESSION_EXPIRED and the reason", async () => {
        const { app, clock } = setup();
        clock.now = START + 30 * MINUTE;

        const response = await extend(app, "member");

        expect(response.statusCode).toBe(401);
        expect(response.json()).toMatchObject({
            resultCode: "1",
            messageList: [{ messageCode: "SESSION_EXPIRED" }],
            data: { reason: "idle" },
        });
    });

    it("refuses a session at the 12-hour limit even when the user was active", async () => {
        const { app, clock } = setup();
        for (let minute = 10; minute < 12 * 60; minute += 10) {
            clock.now = START + minute * MINUTE;
            expect((await extend(app, "member")).statusCode).toBe(200);
        }
        clock.now = START + 12 * HOUR;

        const response = await extend(app, "member");

        expect(response.statusCode).toBe(401);
        expect(response.json().data).toEqual({ reason: "absolute" });
    });

    it("refuses a token without the session start", async () => {
        const { app } = setup();
        const response = await extend(app, "old");
        expect(response.statusCode).toBe(401);
        expect(response.json().messageList[0].messageCode).toBe("UNAUTHORIZED");
    });
});

describe("admin routes with session end on", () => {
    const block = (app: ReturnType<typeof setup>["app"], token: string) =>
        app.inject({
            method: "POST",
            url: "/admin/users/auth0|u1/block",
            headers: { authorization: `Bearer ${token}` },
        });

    it("works inside the limits", async () => {
        const { app, port, clock } = setup();
        clock.now = START + 5 * MINUTE;
        expect((await block(app, "admin")).statusCode).toBe(200);
        expect(port.setBlocked).toHaveBeenCalledWith("auth0|u1", true);
    });

    it("refuses an idle admin session and does not run the action", async () => {
        const { app, port, clock } = setup();
        clock.now = START + 31 * MINUTE;

        const response = await block(app, "admin");

        expect(response.statusCode).toBe(401);
        expect(response.json().messageList[0].messageCode).toBe("SESSION_EXPIRED");
        expect(port.setBlocked).not.toHaveBeenCalled();
    });

    it("counts an admin request as activity", async () => {
        const { app, clock } = setup();
        clock.now = START + 20 * MINUTE;
        expect((await block(app, "admin")).statusCode).toBe(200);
        clock.now = START + 45 * MINUTE;
        expect((await block(app, "admin")).statusCode).toBe(200);
    });

    it("still answers 403 for a member before it looks at the session", async () => {
        const { app, clock } = setup();
        clock.now = START + 5 * MINUTE;
        expect((await block(app, "member")).statusCode).toBe(403);
    });

    it("refuses an admin token without the session start", async () => {
        const { app, port } = setup();
        expect((await block(app, "old")).statusCode).toBe(401);
        expect(port.setBlocked).not.toHaveBeenCalled();
    });
});

describe("userFromClaims", () => {
    const rolesClaim = "https://example/roles";
    const startClaim = "https://example/session_started_at";

    it("reads the roles, the session start and the issue time, as milliseconds", () => {
        const user = userFromClaims(
            { sub: "auth0|a", iat: 1_800_000_100, [rolesClaim]: ["admin"], [startClaim]: 1_800_000_000 },
            rolesClaim,
            startClaim,
        );
        expect(user).toEqual({
            userId: "auth0|a",
            roles: ["admin"],
            sessionStartedAt: 1_800_000_000_000,
            issuedAt: 1_800_000_100_000,
        });
    });

    it("leaves the session start empty when the claim is missing or not a number", () => {
        expect(userFromClaims({ sub: "auth0|a", iat: 1 }, rolesClaim, startClaim).sessionStartedAt).toBeUndefined();
        expect(
            userFromClaims({ sub: "auth0|a", iat: 1, [startClaim]: "yesterday" }, rolesClaim, startClaim)
                .sessionStartedAt,
        ).toBeUndefined();
    });

    it("refuses a token without a subject", () => {
        expect(() => userFromClaims({ iat: 1 }, rolesClaim, startClaim)).toThrow("no subject");
    });
});
