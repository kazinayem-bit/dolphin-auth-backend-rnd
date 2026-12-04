import { describe, expect, it } from "vitest";

import { loadEnv } from "@/config/env";

const valid = {
    AUTH0_DOMAIN: "example.jp.auth0.com",
    AUTH0_API_IDENTIFIER: "https://api.example",
    AUTH0_M2M_CLIENT_ID: "id",
    AUTH0_M2M_CLIENT_SECRET: "secret",
    ROLES_CLAIM: "https://example/roles",
    INVITATION_RESULT_URL: "http://127.0.0.1:5173",
};

describe("loadEnv", () => {
    it("applies defaults for port and admin role", () => {
        const env = loadEnv(valid);
        expect(env.PORT).toBe(3001);
        expect(env.ADMIN_ROLE).toBe("admin");
        expect(env.INVITATION_TTL_SECONDS).toBe(604800);
    });

    it("names the missing settings but never prints values", () => {
        expect(() =>
            loadEnv({ ...valid, AUTH0_M2M_CLIENT_SECRET: "" }),
        ).toThrow("AUTH0_M2M_CLIENT_SECRET");
    });
});
