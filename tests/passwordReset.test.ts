import { describe, expect, it, vi } from "vitest";

import { buildApp } from "@/app";
import { quoteForSearch } from "@/auth0/passwordResetAdapter";
import { FakeMailer } from "@/mail/mailer";
import {
    PasswordResetService,
    type PasswordResetAccount,
    type PasswordResetPort,
} from "@/passwordReset/passwordResetService";
import { RequestRateLimiter } from "@/passwordReset/requestRateLimiter";
import { UserAdminService, type UserAdminPort } from "@/users/userAdminService";

const RULES = { minIntervalSeconds: 60, maxPerWindow: 5, windowSeconds: 3600 };

function clock(start = 1_000_000) {
    let now = start;
    return {
        now: () => now,
        advanceSeconds: (seconds: number) => {
            now += seconds * 1000;
        },
    };
}

const account = (overrides: Partial<PasswordResetAccount> = {}): PasswordResetAccount => ({
    userId: "auth0|u1",
    email: "user@example.com",
    blocked: false,
    emailVerified: true,
    ...overrides,
});

/** Finds the account for its email or its User ID, like the real lookup does. */
function fakePort(found: PasswordResetAccount | null = account()): PasswordResetPort {
    return {
        findAccount: vi.fn(async (identifier: string) =>
            found && (identifier === found.email || identifier === "usr000001") ? found : null,
        ),
        createResetTicket: vi.fn().mockResolvedValue("https://tenant/u/reset-verify?ticket=abc#"),
    };
}

describe("RequestRateLimiter", () => {
    it("allows the first request and refuses a second one within 60 seconds", () => {
        const time = clock();
        const limiter = new RequestRateLimiter(RULES, time.now);
        expect(limiter.attempt("a")).toEqual({ allowed: true });
        time.advanceSeconds(20);
        expect(limiter.attempt("a")).toEqual({ allowed: false, retryAfterSeconds: 40 });
    });

    it("allows the next request after 60 seconds", () => {
        const time = clock();
        const limiter = new RequestRateLimiter(RULES, time.now);
        limiter.attempt("a");
        time.advanceSeconds(60);
        expect(limiter.attempt("a")).toEqual({ allowed: true });
    });

    it("keeps each key apart", () => {
        const limiter = new RequestRateLimiter(RULES, clock().now);
        expect(limiter.attempt("a")).toEqual({ allowed: true });
        expect(limiter.attempt("b")).toEqual({ allowed: true });
    });

    it("refuses the sixth request within an hour and says when the oldest one leaves the window", () => {
        const time = clock();
        const limiter = new RequestRateLimiter(RULES, time.now);
        for (let i = 0; i < 5; i++) {
            expect(limiter.attempt("a")).toEqual({ allowed: true });
            time.advanceSeconds(61);
        }
        // 5 x 61 seconds have passed since the first request.
        expect(limiter.attempt("a")).toEqual({ allowed: false, retryAfterSeconds: 3600 - 305 });
        time.advanceSeconds(3600 - 305);
        expect(limiter.attempt("a")).toEqual({ allowed: true });
    });

    it("does not count a refused request", () => {
        const time = clock();
        const limiter = new RequestRateLimiter(RULES, time.now);
        limiter.attempt("a");
        time.advanceSeconds(30);
        limiter.attempt("a");
        time.advanceSeconds(30);
        expect(limiter.attempt("a")).toEqual({ allowed: true });
    });
});

describe("PasswordResetService", () => {
    function setup(found: PasswordResetAccount | null = account()) {
        const port = fakePort(found);
        const time = clock();
        const mailer = new FakeMailer(() => {});
        const service = new PasswordResetService(port, new RequestRateLimiter(RULES, time.now), {
            mailer,
            ttlSeconds: 1800,
            customDomain: "auth.example.com",
            language: "en",
        });
        return { service, port, time, mailer };
    }

    it("emails a 30-minute link on the custom domain to a known account found by email", async () => {
        const { service, port, mailer } = setup();
        const result = await service.request("user@example.com");
        expect(result.status).toBe("accepted");
        if (result.status === "accepted") await result.done;
        expect(port.createResetTicket).toHaveBeenCalledWith("auth0|u1", 1800);
        expect(mailer.sent).toHaveLength(1);
        expect(mailer.sent[0]).toMatchObject({ to: "user@example.com", subject: "Reset your Dolphin password" });
        expect(mailer.sent[0]?.text).toContain("https://auth.example.com/u/reset-verify?ticket=abc");
        expect(mailer.sent[0]?.text).toContain("30 minutes");
    });

    it("finds the account by User ID and sends to the account's own email", async () => {
        const { service, mailer } = setup();
        const result = await service.request("USR000001");
        if (result.status === "accepted") await result.done;
        expect(mailer.sent.map((message) => message.to)).toEqual(["user@example.com"]);
    });

    it("looks the account up with a trimmed, lower-case identifier", async () => {
        const { service, port } = setup();
        await service.request("  USR000001 ");
        expect(port.findAccount).toHaveBeenCalledWith("usr000001");
    });

    it("answers an unknown identifier the same way and sends nothing", async () => {
        const { service, port, mailer } = setup(null);
        const result = await service.request("nobody@example.com");
        expect(result.status).toBe("accepted");
        if (result.status === "accepted") await result.done;
        expect(port.createResetTicket).not.toHaveBeenCalled();
        expect(mailer.sent).toHaveLength(0);
    });

    it("sends nothing for a blocked account (a reset must not unlock it) but answers the same", async () => {
        const { service, port, mailer } = setup(account({ blocked: true }));
        const result = await service.request("user@example.com");
        expect(result.status).toBe("accepted");
        if (result.status === "accepted") await result.done;
        expect(port.createResetTicket).not.toHaveBeenCalled();
        expect(mailer.sent).toHaveLength(0);
    });

    it("sends nothing when the email of the account is not verified", async () => {
        const { service, mailer } = setup(account({ emailVerified: false }));
        const result = await service.request("user@example.com");
        if (result.status === "accepted") await result.done;
        expect(mailer.sent).toHaveLength(0);
    });

    it("shares the limit between the email and the User ID of the same account", async () => {
        const { service } = setup();
        expect((await service.request("user@example.com")).status).toBe("accepted");
        expect(await service.request("USR000001")).toEqual({ status: "rate-limited", retryAfterSeconds: 60 });
    });

    it("limits an unknown identifier by what was typed, ignoring case", async () => {
        const { service } = setup(null);
        expect((await service.request("Nobody@Example.com")).status).toBe("accepted");
        expect((await service.request("nobody@example.com")).status).toBe("rate-limited");
        expect((await service.request("someone.else@example.com")).status).toBe("accepted");
    });

    it("gives the same kind of answer for known and unknown identifiers when limited", async () => {
        const known = setup();
        const unknown = setup(null);
        await known.service.request("user@example.com");
        await unknown.service.request("nobody@example.com");
        expect(await known.service.request("user@example.com")).toEqual(
            await unknown.service.request("nobody@example.com"),
        );
    });
});

describe("POST /password-reset-requests", () => {
    function setup(found: PasswordResetAccount | null = account(), withRoute = true) {
        const port = fakePort(found);
        const time = clock();
        const app = buildApp({
            verifyToken: async () => {
                throw new Error("no token is needed for this route");
            },
            userAdmin: new UserAdminService({} as UserAdminPort),
            adminRole: "admin",
            passwordReset: withRoute
                ? new PasswordResetService(port, new RequestRateLimiter(RULES, time.now), {
                      mailer: new FakeMailer(() => {}),
                      ttlSeconds: 1800,
                      language: "en",
                  })
                : undefined,
            logger: false,
        });
        const post = (identifier: unknown) =>
            app.inject({ method: "POST", url: "/password-reset-requests", payload: { identifier } });
        return { app, port, post, time };
    }

    const withoutTime = (body: { processDatetime: string }) => ({ ...body, processDatetime: "" });

    it("needs no token and answers with the Search Hub format", async () => {
        const { post } = setup();
        const response = await post("user@example.com");
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
            resultCode: "0",
            messageList: [],
            processDatetime: expect.stringMatching(/^[0-9]{14}$/),
            data: { outcome: "ACCEPTED" },
        });
    });

    it("answers a known and an unknown identifier identically and never returns an email address", async () => {
        const known = await setup().post("user@example.com");
        const unknown = await setup(null).post("nobody@example.com");
        expect(known.statusCode).toBe(unknown.statusCode);
        expect(withoutTime(known.json())).toEqual(withoutTime(unknown.json()));
        expect(known.body).not.toContain("user@example.com");
    });

    it("rejects an empty identifier", async () => {
        const { post, port } = setup();
        const response = await post("   ");
        expect(response.statusCode).toBe(400);
        expect(response.json().messageList[0]).toMatchObject({
            messageCode: "INVALID_REQUEST",
            fieldID: ["identifier"],
        });
        expect(port.findAccount).not.toHaveBeenCalled();
    });

    it("answers 429 with the seconds to wait, in the body and in the Retry-After header", async () => {
        const { post, time } = setup();
        await post("user@example.com");
        time.advanceSeconds(15);
        const response = await post("USR000001");
        expect(response.statusCode).toBe(429);
        expect(response.headers["retry-after"]).toBe("45");
        expect(response.json()).toMatchObject({
            resultCode: "1",
            messageList: [{ messageCode: "RATE_LIMITED", fieldID: ["identifier"] }],
            data: { retry_after_seconds: 45 },
        });
    });

    it("still answers 200 when making the link fails afterwards", async () => {
        const { post, port } = setup();
        vi.mocked(port.createResetTicket).mockRejectedValue(new Error("Auth0 is down"));
        const response = await post("user@example.com");
        expect(response.statusCode).toBe(200);
        expect(response.body).not.toContain("Auth0 is down");
    });

    it("is not available when the feature is not configured", async () => {
        const { post } = setup(account(), false);
        expect((await post("user@example.com")).statusCode).toBe(404);
    });

    it("appears in the API docs when configured", async () => {
        const { app } = setup();
        const docs = await app.inject({ method: "GET", url: "/docs/json" });
        expect(Object.keys(docs.json().paths)).toContain("/password-reset-requests");
    });
});

describe("quoteForSearch", () => {
    it("quotes a value and escapes quotes and backslashes so typed text cannot change the query", () => {
        expect(quoteForSearch("USR000001")).toBe('"USR000001"');
        expect(quoteForSearch('a" OR user_id:*')).toBe('"a\\" OR user_id:*"');
        expect(quoteForSearch("a\\b")).toBe('"a\\\\b"');
    });
});
