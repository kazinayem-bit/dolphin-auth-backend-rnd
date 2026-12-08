import { describe, expect, it } from "vitest";

import { SessionPolicy } from "@/session/sessionPolicy";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 11, 8, 9, 0, 0);

function setup() {
    const clock = { now: START };
    const policy = new SessionPolicy({
        idleMinutes: 30,
        absoluteMinutes: 720,
        now: () => clock.now,
    });
    return { clock, policy };
}

describe("SessionPolicy", () => {
    it("accepts a request inside both limits and returns the three times", () => {
        const { clock, policy } = setup();
        clock.now = START + 5 * MINUTE;

        const result = policy.check("auth0|a", START, START);

        expect(result).toEqual({
            status: "active",
            times: {
                serverTime: new Date(START + 5 * MINUTE),
                idleExpiresAt: new Date(START + 35 * MINUTE),
                absoluteExpiresAt: new Date(START + 12 * HOUR),
            },
        });
    });

    it("refuses a request exactly at the idle limit, with no grace period", () => {
        const { clock, policy } = setup();
        policy.check("auth0|a", START, START);

        clock.now = START + 30 * MINUTE - 1;
        expect(policy.check("auth0|a", START, START).status).toBe("active");

        // that request moved the limit, so measure from it
        clock.now = START + 30 * MINUTE - 1 + 30 * MINUTE;
        expect(policy.check("auth0|a", START, START)).toEqual({ status: "expired", reason: "idle" });
    });

    it("extends the idle limit with every request", () => {
        const { clock, policy } = setup();
        for (let minute = 10; minute <= 120; minute += 10) {
            clock.now = START + minute * MINUTE;
            expect(policy.check("auth0|a", START, START).status).toBe("active");
        }
    });

    it("never extends the absolute limit, however active the user is", () => {
        const { clock, policy } = setup();
        // a request every 10 minutes keeps the idle limit alive right up to the end
        for (let minute = 10; minute < 12 * 60; minute += 10) {
            clock.now = START + minute * MINUTE;
            expect(policy.check("auth0|a", START, START).status).toBe("active");
        }

        clock.now = START + 12 * HOUR;
        expect(policy.check("auth0|a", START, START)).toEqual({
            status: "expired",
            reason: "absolute",
        });
    });

    it("reports the absolute limit when both have passed", () => {
        const { clock, policy } = setup();
        clock.now = START + 13 * HOUR;
        expect(policy.check("auth0|a", START, START)).toEqual({
            status: "expired",
            reason: "absolute",
        });
    });

    it("counts the first request from the token's issue time, not from now", () => {
        const { clock, policy } = setup();
        clock.now = START + 31 * MINUTE;

        expect(policy.check("auth0|a", START, START)).toEqual({ status: "expired", reason: "idle" });
    });

    it("keeps an expired session expired on later requests", () => {
        const { clock, policy } = setup();
        policy.check("auth0|a", START, START);
        clock.now = START + 45 * MINUTE;
        expect(policy.check("auth0|a", START, START).status).toBe("expired");

        clock.now = START + 46 * MINUTE;
        expect(policy.check("auth0|a", START, START).status).toBe("expired");
    });

    it("starts a new sign-in clean, even for the same user", () => {
        const { clock, policy } = setup();
        policy.check("auth0|a", START, START);
        clock.now = START + 45 * MINUTE;
        expect(policy.check("auth0|a", START, START).status).toBe("expired");

        const secondStart = START + 45 * MINUTE;
        expect(policy.check("auth0|a", secondStart, secondStart).status).toBe("active");
    });

    it("tracks users separately", () => {
        const { clock, policy } = setup();
        policy.check("auth0|a", START, START);
        clock.now = START + 25 * MINUTE;
        policy.check("auth0|b", START, START + 20 * MINUTE);

        clock.now = START + 40 * MINUTE;
        expect(policy.check("auth0|a", START, START).status).toBe("expired");
        expect(policy.check("auth0|b", START, START + 20 * MINUTE).status).toBe("active");
    });

    it("forgets sessions that are idle for good, so memory does not grow", () => {
        const { clock, policy } = setup();
        for (let i = 0; i < 50; i++) policy.check(`auth0|u${i}`, START, START);
        const entries = () => (policy as unknown as { lastActivity: Map<string, number> }).lastActivity.size;
        expect(entries()).toBe(50);

        clock.now = START + 2 * HOUR;
        policy.check("auth0|late", clock.now, clock.now);

        expect(entries()).toBe(1);
    });
});
