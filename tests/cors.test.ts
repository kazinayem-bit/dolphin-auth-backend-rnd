import { describe, expect, it } from "vitest";

import { buildApp } from "@/app";
import { loadEnv } from "@/config/env";
import { UserAdminService, type UserAdminPort } from "@/users/userAdminService";

const LOGIN = "https://login.example.com";

function appWith(allowedOrigins?: string[]) {
    return buildApp({
        verifyToken: async () => {
            throw new Error("no token");
        },
        userAdmin: new UserAdminService({} as UserAdminPort),
        adminRole: "admin",
        allowedOrigins,
        logger: false,
    });
}

const preflight = (app: ReturnType<typeof appWith>, origin: string) =>
    app.inject({
        method: "OPTIONS",
        url: "/admin/users/invitations",
        headers: {
            origin,
            "access-control-request-method": "POST",
            "access-control-request-headers": "content-type,authorization",
        },
    });

describe("CORS", () => {
    it("allows a listed origin, with the headers a browser asks for", async () => {
        const response = await preflight(appWith([LOGIN]), LOGIN);
        expect(response.statusCode).toBe(204);
        expect(response.headers["access-control-allow-origin"]).toBe(LOGIN);
        expect(response.headers["access-control-allow-headers"]).toContain("Authorization");
    });

    it("does not allow an origin that is not listed", async () => {
        const response = await preflight(appWith([LOGIN]), "https://evil.example.com");
        expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("sets no CORS headers when no origin is configured", async () => {
        const response = await appWith().inject({
            method: "GET",
            url: "/docs/json",
            headers: { origin: LOGIN },
        });
        expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("lets the browser read Retry-After", async () => {
        const response = await appWith([LOGIN]).inject({
            method: "GET",
            url: "/docs/json",
            headers: { origin: LOGIN },
        });
        expect(response.headers["access-control-expose-headers"]).toContain("Retry-After");
    });
});

describe("CORS_ALLOWED_ORIGINS", () => {
    const valid = {
        AUTH0_DOMAIN: "d",
        AUTH0_API_IDENTIFIER: "a",
        AUTH0_M2M_CLIENT_ID: "c",
        AUTH0_M2M_CLIENT_SECRET: "s",
        ROLES_CLAIM: "r",
        INVITATION_RESULT_URL: "http://127.0.0.1:5173",
    };

    it("is an empty list when blank or missing", () => {
        expect(loadEnv(valid).CORS_ALLOWED_ORIGINS).toEqual([]);
        expect(loadEnv({ ...valid, CORS_ALLOWED_ORIGINS: " " }).CORS_ALLOWED_ORIGINS).toEqual([]);
    });

    it("splits a comma separated list and trims it", () => {
        expect(
            loadEnv({ ...valid, CORS_ALLOWED_ORIGINS: "http://a.test, https://b.test ," }).CORS_ALLOWED_ORIGINS,
        ).toEqual(["http://a.test", "https://b.test"]);
    });
});
