import { describe, expect, it, vi } from "vitest";

import { buildApp } from "@/app";
import type { TokenVerifier } from "@/auth/tokenVerifier";
import { FakeMailer } from "@/mail/mailer";
import {
    EmailAlreadyUsedError,
    UserAdminService,
    type UserAdminPort,
} from "@/users/userAdminService";

function setup() {
    const port: UserAdminPort = {
        setBlocked: vi.fn().mockResolvedValue(undefined),
        deleteSessions: vi.fn().mockResolvedValue(undefined),
        revokeRefreshTokens: vi.fn().mockResolvedValue(undefined),
        createUser: vi.fn().mockResolvedValue({ userId: "auth0|new" }),
        getUserEmail: vi.fn().mockResolvedValue("user@example.com"),
        createPasswordChangeTicket: vi
            .fn()
            .mockResolvedValue("https://tenant/lo/reset?ticket=abc#"),
    };
    const mailer = new FakeMailer(() => {});
    const verifyToken: TokenVerifier = async (token) => {
        if (token === "admin") return { userId: "auth0|a", roles: ["admin"] };
        if (token === "member") return { userId: "auth0|m", roles: ["member"] };
        throw new Error("bad token");
    };
    const app = buildApp({
        verifyToken,
        userAdmin: new UserAdminService(
            port,
            {
                connection: "db",
                resultUrl: "http://app",
                ttlSeconds: 86400,
                mailer,
                unlockTtlSeconds: 1800,
                customDomain: "auth.example.com",
                language: "en",
            },
            () => "generated-password",
        ),
        adminRole: "admin",
        logger: false,
    });
    return { app, port, mailer };
}

describe("admin routes", () => {
    it("rejects a request without a token", async () => {
        const { app, port } = setup();
        const response = await app.inject({
            method: "POST",
            url: "/admin/users/auth0|u1/block",
        });
        expect(response.statusCode).toBe(401);
        expect(response.json()).toMatchObject({
            resultCode: "1",
            messageList: [{ messageCode: "UNAUTHORIZED", fieldID: [] }],
            data: {},
        });
        expect(port.setBlocked).not.toHaveBeenCalled();
    });

    it("rejects an invalid token", async () => {
        const { app } = setup();
        const response = await app.inject({
            method: "POST",
            url: "/admin/users/auth0|u1/block",
            headers: { authorization: "Bearer nope" },
        });
        expect(response.statusCode).toBe(401);
    });

    it("rejects a user without the admin role", async () => {
        const { app, port } = setup();
        const response = await app.inject({
            method: "POST",
            url: "/admin/users/auth0|u1/block",
            headers: { authorization: "Bearer member" },
        });
        expect(response.statusCode).toBe(403);
        expect(response.json().messageList[0].messageCode).toBe("FORBIDDEN");
        expect(port.setBlocked).not.toHaveBeenCalled();
    });

    it("blocks the account and ends its sessions and refresh tokens", async () => {
        const { app, port } = setup();
        const response = await app.inject({
            method: "POST",
            url: "/admin/users/auth0|u1/block",
            headers: { authorization: "Bearer admin" },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ resultCode: "0", messageList: [], data: { user_id: "auth0|u1" } });
        expect(port.setBlocked).toHaveBeenCalledWith("auth0|u1", true);
        expect(port.deleteSessions).toHaveBeenCalledWith("auth0|u1");
        expect(port.revokeRefreshTokens).toHaveBeenCalledWith("auth0|u1");
    });

    it("unblocks the account without touching sessions", async () => {
        const { app, port } = setup();
        const response = await app.inject({
            method: "POST",
            url: "/admin/users/auth0|u1/unblock",
            headers: { authorization: "Bearer admin" },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ resultCode: "0", messageList: [], data: { user_id: "auth0|u1" } });
        expect(port.setBlocked).toHaveBeenCalledWith("auth0|u1", false);
        expect(port.deleteSessions).not.toHaveBeenCalled();
    });

    it("emails one message that says the account is unlocked and carries a 30-minute link on the custom domain", async () => {
        const { app, port, mailer } = setup();
        await app.inject({
            method: "POST",
            url: "/admin/users/auth0|u1/unblock",
            headers: { authorization: "Bearer admin" },
        });
        expect(port.createPasswordChangeTicket).toHaveBeenCalledWith(
            expect.objectContaining({ userId: "auth0|u1", ttlSeconds: 1800 }),
        );
        expect(mailer.sent).toHaveLength(1);
        expect(mailer.sent[0]).toMatchObject({
            to: "user@example.com",
            subject: "Your Dolphin account has been unlocked",
        });
        expect(mailer.sent[0]?.text).toContain("https://auth.example.com/lo/reset?ticket=abc");
        expect(mailer.sent[0]?.text).toContain("30 minutes");
    });

    it("ends all sessions and revokes refresh tokens", async () => {
        const { app, port } = setup();
        const response = await app.inject({
            method: "DELETE",
            url: "/admin/users/auth0|u1/sessions",
            headers: { authorization: "Bearer admin" },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ resultCode: "0", messageList: [], data: { user_id: "auth0|u1" } });
        expect(port.deleteSessions).toHaveBeenCalledWith("auth0|u1");
        expect(port.revokeRefreshTokens).toHaveBeenCalledWith("auth0|u1");
        expect(port.setBlocked).not.toHaveBeenCalled();
    });

    it("answers the health check without a token", async () => {
        const { app } = setup();
        const response = await app.inject({ method: "GET", url: "/health" });
        expect(response.statusCode).toBe(200);
    });
});

describe("invitations", () => {
    const post = (app: ReturnType<typeof setup>["app"], url: string, payload?: object, token = "admin") =>
        app.inject({
            method: "POST",
            url,
            headers: { authorization: `Bearer ${token}` },
            payload,
        });

    it("creates the account and emails the link for the user to set a password", async () => {
        const { app, port, mailer } = setup();
        const response = await post(app, "/admin/invitations", { email: "new@example.com" });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
            resultCode: "0",
            messageList: [],
            processDatetime: expect.stringMatching(/^[0-9]{14}$/),
            data: { user_id: "auth0|new" },
        });
        // the link goes only to the invited person, never back to the admin
        expect(response.body).not.toContain("ticket=");
        expect(mailer.sent).toHaveLength(1);
        expect(mailer.sent[0]).toMatchObject({ to: "new@example.com", subject: "Set your Dolphin password" });
        expect(mailer.sent[0]?.text).toContain("https://auth.example.com/lo/reset?ticket=abc");
        expect(mailer.sent[0]?.text).toContain("24 hours");
        expect(port.createUser).toHaveBeenCalledWith({
            email: "new@example.com",
            password: "generated-password",
            connection: "db",
        });
        expect(port.createPasswordChangeTicket).toHaveBeenCalledWith({
            userId: "auth0|new",
            resultUrl: "http://app",
            ttlSeconds: 86400,
        });
    });

    it("rejects an invalid email without calling Auth0", async () => {
        const { app, port } = setup();
        const response = await post(app, "/admin/invitations", { email: "not-an-email" });
        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({
            resultCode: "1",
            messageList: [
                { messageCode: "INVALID_REQUEST", fieldID: ["email"], message: "A valid email is required" },
            ],
            data: {},
        });
        expect(port.createUser).not.toHaveBeenCalled();
    });

    it("answers 409 when the email already has an account", async () => {
        const { app, port, mailer } = setup();
        vi.mocked(port.createUser).mockRejectedValue(new EmailAlreadyUsedError());
        const response = await post(app, "/admin/invitations", { email: "taken@example.com" });
        expect(response.statusCode).toBe(409);
        expect(response.json().messageList[0]).toMatchObject({
            messageCode: "EMAIL_ALREADY_USED",
            fieldID: ["email"],
        });
        expect(port.createPasswordChangeTicket).not.toHaveBeenCalled();
        expect(mailer.sent).toHaveLength(0);
    });

    it("only lets an admin invite", async () => {
        const { app, port } = setup();
        const response = await post(app, "/admin/invitations", { email: "a@example.com" }, "member");
        expect(response.statusCode).toBe(403);
        expect(port.createUser).not.toHaveBeenCalled();
    });

    it("emails a new link to a user who has not set a password yet", async () => {
        const { app, port, mailer } = setup();
        const response = await post(app, "/admin/users/auth0|u1/invitations");
        expect(response.statusCode).toBe(200);
        expect(response.json().data).toEqual({ user_id: "auth0|u1" });
        expect(mailer.sent).toHaveLength(1);
        expect(mailer.sent[0]?.to).toBe("user@example.com");
        expect(port.createUser).not.toHaveBeenCalled();
        expect(port.createPasswordChangeTicket).toHaveBeenCalledWith(
            expect.objectContaining({ userId: "auth0|u1" }),
        );
    });
});

describe("response format", () => {
    it("answers an unknown route in the same envelope", async () => {
        const { app } = setup();
        const response = await app.inject({ method: "GET", url: "/nope" });
        expect(response.statusCode).toBe(404);
        expect(response.json()).toMatchObject({
            resultCode: "1",
            messageList: [{ messageCode: "NOT_FOUND" }],
            data: {},
        });
    });

    it("hides the details of an unexpected error", async () => {
        const { app, port } = setup();
        vi.mocked(port.setBlocked).mockRejectedValue(new Error("secret detail from Auth0"));
        const response = await app.inject({
            method: "POST",
            url: "/admin/users/auth0|u1/unblock",
            headers: { authorization: "Bearer admin" },
        });
        expect(response.statusCode).toBe(500);
        expect(response.json().messageList[0].messageCode).toBe("INTERNAL_ERROR");
        expect(response.body).not.toContain("secret detail");
    });
});

describe("api docs", () => {
    it("lists every route in the OpenAPI document without a token", async () => {
        const { app } = setup();
        const response = await app.inject({ method: "GET", url: "/docs/json" });
        expect(response.statusCode).toBe(200);
        const paths = Object.keys(response.json().paths);
        expect(paths).toEqual(
            expect.arrayContaining([
                "/health",
                "/admin/users/{userId}/block",
                "/admin/users/{userId}/unblock",
                "/admin/users/{userId}/sessions",
                "/admin/invitations",
                "/admin/users/{userId}/invitations",
            ]),
        );
    });
});
