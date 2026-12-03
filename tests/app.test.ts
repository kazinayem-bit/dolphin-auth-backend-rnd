import { describe, expect, it, vi } from "vitest";

import { buildApp } from "@/app";
import type { TokenVerifier } from "@/auth/tokenVerifier";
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
        createPasswordChangeTicket: vi
            .fn()
            .mockResolvedValue("https://tenant/lo/reset?ticket=abc#"),
    };
    const verifyToken: TokenVerifier = async (token) => {
        if (token === "admin") return { userId: "auth0|a", roles: ["admin"] };
        if (token === "member") return { userId: "auth0|m", roles: ["member"] };
        throw new Error("bad token");
    };
    const app = buildApp({
        verifyToken,
        userAdmin: new UserAdminService(
            port,
            { connection: "db", resultUrl: "http://app", ttlSeconds: 604800 },
            () => "generated-password",
        ),
        adminRole: "admin",
        logger: false,
    });
    return { app, port };
}

describe("admin routes", () => {
    it("rejects a request without a token", async () => {
        const { app, port } = setup();
        const response = await app.inject({
            method: "POST",
            url: "/admin/users/auth0|u1/block",
        });
        expect(response.statusCode).toBe(401);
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
        expect(port.setBlocked).not.toHaveBeenCalled();
    });

    it("blocks the account and ends its sessions and refresh tokens", async () => {
        const { app, port } = setup();
        const response = await app.inject({
            method: "POST",
            url: "/admin/users/auth0|u1/block",
            headers: { authorization: "Bearer admin" },
        });
        expect(response.statusCode).toBe(204);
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
        expect(response.statusCode).toBe(204);
        expect(port.setBlocked).toHaveBeenCalledWith("auth0|u1", false);
        expect(port.deleteSessions).not.toHaveBeenCalled();
    });

    it("ends all sessions and revokes refresh tokens", async () => {
        const { app, port } = setup();
        const response = await app.inject({
            method: "DELETE",
            url: "/admin/users/auth0|u1/sessions",
            headers: { authorization: "Bearer admin" },
        });
        expect(response.statusCode).toBe(204);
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

    it("creates the account and returns the link for the user to set a password", async () => {
        const { app, port } = setup();
        const response = await post(app, "/admin/invitations", { email: "new@example.com" });
        expect(response.statusCode).toBe(201);
        expect(response.json()).toEqual({
            userId: "auth0|new",
            invitationUrl: "https://tenant/lo/reset?ticket=abc#",
        });
        expect(port.createUser).toHaveBeenCalledWith({
            email: "new@example.com",
            password: "generated-password",
            connection: "db",
        });
        expect(port.createPasswordChangeTicket).toHaveBeenCalledWith({
            userId: "auth0|new",
            resultUrl: "http://app",
            ttlSeconds: 604800,
        });
    });

    it("rejects an invalid email without calling Auth0", async () => {
        const { app, port } = setup();
        const response = await post(app, "/admin/invitations", { email: "not-an-email" });
        expect(response.statusCode).toBe(400);
        expect(port.createUser).not.toHaveBeenCalled();
    });

    it("answers 409 when the email already has an account", async () => {
        const { app, port } = setup();
        vi.mocked(port.createUser).mockRejectedValue(new EmailAlreadyUsedError());
        const response = await post(app, "/admin/invitations", { email: "taken@example.com" });
        expect(response.statusCode).toBe(409);
        expect(port.createPasswordChangeTicket).not.toHaveBeenCalled();
    });

    it("only lets an admin invite", async () => {
        const { app, port } = setup();
        const response = await post(app, "/admin/invitations", { email: "a@example.com" }, "member");
        expect(response.statusCode).toBe(403);
        expect(port.createUser).not.toHaveBeenCalled();
    });

    it("gives a new link to a user who has not set a password yet", async () => {
        const { app, port } = setup();
        const response = await post(app, "/admin/users/auth0|u1/invitations");
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ invitationUrl: "https://tenant/lo/reset?ticket=abc#" });
        expect(port.createUser).not.toHaveBeenCalled();
        expect(port.createPasswordChangeTicket).toHaveBeenCalledWith(
            expect.objectContaining({ userId: "auth0|u1" }),
        );
    });
});
