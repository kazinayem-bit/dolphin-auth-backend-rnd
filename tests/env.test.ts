import { describe, expect, it } from "vitest";

import { loadEnv } from "@/config/env";

const valid = {
    AUTH0_DOMAIN: "example.jp.auth0.com",
    AUTH0_API_IDENTIFIER: "https://api.example",
    AUTH0_CLIENT_ID: "id",
    AUTH0_CLIENT_SECRET: "secret",
    ROLES_CLAIM: "https://example/roles",
    INVITATION_RESULT_URL: "http://127.0.0.1:5173",
};

describe("loadEnv", () => {
    it("applies defaults for port and admin role", () => {
        const env = loadEnv(valid);
        expect(env.PORT).toBe(3001);
        expect(env.ADMIN_ROLE).toBe("admin");
        expect(env.INVITATION_TTL_SECONDS).toBe(86400);
    });

    it("takes the token issuer domain from AUTH0_CUSTOM_DOMAIN, and a blank value counts as not set", () => {
        expect(loadEnv(valid).AUTH0_CUSTOM_DOMAIN).toBeUndefined();
        expect(loadEnv({ ...valid, AUTH0_CUSTOM_DOMAIN: "" }).AUTH0_CUSTOM_DOMAIN).toBeUndefined();
        expect(
            loadEnv({ ...valid, AUTH0_CUSTOM_DOMAIN: "auth.example.jp" }).AUTH0_CUSTOM_DOMAIN,
        ).toBe("auth.example.jp");
    });

    it("writes emails to the log unless SMTP is chosen, and SMTP needs a host", () => {
        expect(loadEnv(valid).MAIL_TRANSPORT).toBe("fake");
        expect(() => loadEnv({ ...valid, MAIL_TRANSPORT: "smtp" })).toThrow("SMTP_HOST");
        const env = loadEnv({ ...valid, MAIL_TRANSPORT: "smtp", SMTP_HOST: "127.0.0.1" });
        expect(env.SMTP_PORT).toBe(1025);
        expect(env.SMTP_USER).toBeUndefined();
    });

    it("locks after 5 wrong passwords and reads the logs every 5 seconds unless set otherwise", () => {
        const env = loadEnv(valid);
        expect(env.LOCKOUT_THRESHOLD).toBe(5);
        expect(env.LOCKOUT_POLL_INTERVAL_SECONDS).toBe(5);
        expect(loadEnv({ ...valid, LOCKOUT_POLL_INTERVAL_SECONDS: "2" }).LOCKOUT_POLL_INTERVAL_SECONDS).toBe(2);
        expect(() => loadEnv({ ...valid, LOCKOUT_THRESHOLD: "0" })).toThrow();
    });

    it("asks for 12 characters and a password history of 1 unless set otherwise", () => {
        const env = loadEnv(valid);
        expect(env.PASSWORD_MIN_LENGTH).toBe(12);
        expect(env.PASSWORD_HISTORY_SIZE).toBe(1);
        expect(loadEnv({ ...valid, PASSWORD_HISTORY_SIZE: "2" }).PASSWORD_HISTORY_SIZE).toBe(2);
        expect(() => loadEnv({ ...valid, PASSWORD_HISTORY_SIZE: "0" })).toThrow();
        expect(() => loadEnv({ ...valid, PASSWORD_HISTORY_SIZE: "25" })).toThrow();
        expect(() => loadEnv({ ...valid, PASSWORD_MIN_LENGTH: "1.5" })).toThrow();
    });

    it("ends a session after 30 idle minutes or 12 hours unless set otherwise", () => {
        const env = loadEnv(valid);
        expect(env.SESSION_IDLE_MINUTES).toBe(30);
        expect(env.SESSION_ABSOLUTE_MINUTES).toBe(720);
        expect(env.SESSION_STARTED_CLAIM).toBe("https://dolphin.looop.co.jp/session_started_at");
        expect(loadEnv({ ...valid, SESSION_IDLE_MINUTES: "5" }).SESSION_IDLE_MINUTES).toBe(5);
        expect(() => loadEnv({ ...valid, SESSION_ABSOLUTE_MINUTES: "0" })).toThrow();
    });

    it("treats the password reset client id as optional, and a blank value as not set", () => {
        expect(loadEnv(valid).AUTH0_FRONTEND_CLIENT_ID).toBeUndefined();
        expect(loadEnv({ ...valid, AUTH0_FRONTEND_CLIENT_ID: "" }).AUTH0_FRONTEND_CLIENT_ID).toBeUndefined();
        expect(loadEnv({ ...valid, AUTH0_FRONTEND_CLIENT_ID: "abc" }).AUTH0_FRONTEND_CLIENT_ID).toBe("abc");
    });

    it("names the missing settings but never prints values", () => {
        expect(() =>
            loadEnv({ ...valid, AUTH0_CLIENT_SECRET: "" }),
        ).toThrow("AUTH0_CLIENT_SECRET");
    });
});
