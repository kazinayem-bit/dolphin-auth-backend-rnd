import { describe, expect, it } from "vitest";

import { LockoutCounter, type LoginLogEvent } from "@/lockout/lockoutCounter";

let nextId = 0;
const event = (overrides: Partial<LoginLogEvent> & Pick<LoginLogEvent, "type">): LoginLogEvent => ({
    id: `log-${++nextId}`,
    ...overrides,
});

const wrongPassword = (userId = "auth0|u1", userName = "user@example.com") =>
    event({ type: "fp", userId, userName });
const unknownUser = (userName: string) => event({ type: "fu", userName });

describe("LockoutCounter", () => {
    it("counts wrong passwords per account and says how many attempts are left", () => {
        const counter = new LockoutCounter(5);

        expect(counter.record(wrongPassword())).toMatchObject({ count: 1, remaining: 4, lock: false });
        expect(counter.record(wrongPassword())).toMatchObject({ count: 2, remaining: 3, lock: false });
    });

    it("asks for the lock on the 5th wrong password and starts again from zero", () => {
        const counter = new LockoutCounter(5);
        for (let i = 0; i < 4; i++) counter.record(wrongPassword());

        const outcome = counter.record(wrongPassword());

        expect(outcome).toMatchObject({ count: 5, remaining: 0, lock: true, userId: "auth0|u1" });
        expect(counter.countFor("auth0|u1")).toBe(0);
    });

    it("shares one counter between the email and the User ID of the same account (G-04, G-34)", () => {
        const counter = new LockoutCounter(5);

        counter.record(wrongPassword("auth0|u1", "user@example.com"));
        const outcome = counter.record(wrongPassword("auth0|u1", "USR000001"));

        expect(outcome).toMatchObject({ count: 2, remaining: 3 });
    });

    it("keeps accounts apart", () => {
        const counter = new LockoutCounter(5);

        counter.record(wrongPassword("auth0|u1"));
        const other = counter.record(wrongPassword("auth0|u2", "other@example.com"));

        expect(other).toMatchObject({ count: 1, remaining: 4 });
    });

    it("resets the counter on a successful login (G-04)", () => {
        const counter = new LockoutCounter(5);
        counter.record(wrongPassword());
        counter.record(wrongPassword());

        expect(counter.record(event({ type: "s", userId: "auth0|u1" }))).toBeNull();

        expect(counter.countFor("auth0|u1")).toBe(0);
        expect(counter.record(wrongPassword())).toMatchObject({ count: 1, remaining: 4 });
    });

    it("counts an unknown identifier by what was typed and never asks for a lock (G-05)", () => {
        const counter = new LockoutCounter(5);
        const outcomes = Array.from({ length: 6 }, () => counter.record(unknownUser("Nobody@Example.com")));

        expect(outcomes.map((o) => o?.remaining)).toEqual([4, 3, 2, 1, 0, 0]);
        expect(outcomes.every((o) => o?.lock === false)).toBe(true);
        expect(counter.countFor("nobody@example.com", "identifier")).toBe(6);
    });

    it("remembers only the newest unknown identifiers, so made-up names cannot fill the memory", () => {
        const counter = new LockoutCounter(5, 3);

        for (const name of ["a@x.jp", "b@x.jp", "c@x.jp", "d@x.jp"]) counter.record(unknownUser(name));

        expect(counter.countFor("a@x.jp", "identifier")).toBe(0);
        expect(counter.countFor("d@x.jp", "identifier")).toBe(1);
    });

    it("keeps an unknown identifier that is still being tried, and forgets the one that is not", () => {
        const counter = new LockoutCounter(5, 3);
        counter.record(unknownUser("a@x.jp"));
        counter.record(unknownUser("b@x.jp"));
        counter.record(unknownUser("c@x.jp"));
        counter.record(unknownUser("a@x.jp")); // a is newest again

        counter.record(unknownUser("d@x.jp")); // pushes out the oldest: b

        expect(counter.countFor("a@x.jp", "identifier")).toBe(2);
        expect(counter.countFor("b@x.jp", "identifier")).toBe(0);
    });

    it("does not let unknown identifiers push out real accounts", () => {
        const counter = new LockoutCounter(5, 2);
        counter.record(wrongPassword());

        for (const name of ["a@x.jp", "b@x.jp", "c@x.jp"]) counter.record(unknownUser(name));

        expect(counter.countFor("auth0|u1")).toBe(1);
    });

    it("counts the same unknown identifier whatever its case and spaces", () => {
        const counter = new LockoutCounter(5);

        counter.record(unknownUser("Nobody@Example.com"));
        const outcome = counter.record(unknownUser("  nobody@example.com "));

        expect(outcome).toMatchObject({ count: 2 });
    });

    it("counts a repeated log event once (polling windows overlap)", () => {
        const counter = new LockoutCounter(5);
        const attempt = wrongPassword();

        counter.record(attempt);
        const again = counter.record(attempt);

        expect(again).toBeNull();
        expect(counter.countFor("auth0|u1")).toBe(1);
    });

    it("ignores events that are not login results", () => {
        const counter = new LockoutCounter(5);

        expect(counter.record(event({ type: "sapi", userId: "auth0|u1" }))).toBeNull();
        expect(counter.record(event({ type: "scpr", userId: "auth0|u1" }))).toBeNull();
        expect(counter.countFor("auth0|u1")).toBe(0);
    });

    it("ignores a wrong password that has no account and no typed name", () => {
        const counter = new LockoutCounter(5);

        expect(counter.record(event({ type: "fp" }))).toBeNull();
    });

    it("forgets an account's count when told it was unlocked", () => {
        const counter = new LockoutCounter(5);
        counter.record(wrongPassword());
        counter.record(wrongPassword());

        counter.reset("auth0|u1");

        expect(counter.countFor("auth0|u1")).toBe(0);
    });

    it("takes the threshold from its setting", () => {
        const counter = new LockoutCounter(2);

        counter.record(wrongPassword());

        expect(counter.record(wrongPassword())).toMatchObject({ lock: true });
    });

    it("rejects a threshold below 1", () => {
        expect(() => new LockoutCounter(0)).toThrow();
    });
});
