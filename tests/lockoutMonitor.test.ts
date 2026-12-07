import { describe, expect, it, vi } from "vitest";

import { LockoutCounter, type LoginLogEvent } from "@/lockout/lockoutCounter";
import {
    LockoutMonitor,
    type AccountStatus,
    type AccountStatusPort,
    type LockoutMonitorOptions,
} from "@/lockout/lockoutMonitor";
import type { LoginLogPort } from "@/lockout/loginLogPort";
import { UserAdminService, type UserAdminPort } from "@/users/userAdminService";

interface TimedEvent extends LoginLogEvent {
    date: string;
}

let nextId = 0;
const at = (second: number) => new Date(Date.UTC(2026, 11, 7, 3, 0, second)).toISOString();
const wrong = (second: number, userId = "auth0|u1"): TimedEvent => ({
    id: `e${++nextId}`,
    type: "fp",
    userId,
    userName: "user@example.com",
    date: at(second),
});
const unknown = (second: number, name: string): TimedEvent => ({
    id: `e${++nextId}`,
    type: "fu",
    userName: name,
    date: at(second),
});
const success = (second: number, userId = "auth0|u1"): TimedEvent => ({
    id: `e${++nextId}`,
    type: "s",
    userId,
    date: at(second),
});

/** A log that only shows events once their "visible from" second has passed, like the real lag. */
function fakeLog(events: TimedEvent[]) {
    const asked: string[] = [];
    const port: LoginLogPort = {
        fetchSince: vi.fn(async (iso: string) => {
            asked.push(iso);
            return events.filter((event) => event.date >= iso);
        }),
    };
    return { port, asked, events };
}

function setup(
    events: TimedEvent[],
    options: Partial<LockoutMonitorOptions> & { status?: AccountStatus; clockSecond?: number } = {},
) {
    const log = fakeLog(events);
    const counter = new LockoutCounter(5);
    const block = vi.fn(async (_userId: string) => {});
    const accounts: AccountStatusPort = { status: vi.fn(async () => options.status ?? "active") };
    let second = options.clockSecond ?? 0;
    const monitor = new LockoutMonitor({
        logs: log.port,
        accounts,
        counter,
        block,
        now: () => new Date(Date.UTC(2026, 11, 7, 3, 0, second)),
        overlapSeconds: 10,
        ...options,
    });
    return { monitor, counter, block, accounts, log, setSecond: (s: number) => (second = s) };
}

describe("LockoutMonitor", () => {
    it("blocks the account when the 5th wrong password shows up", async () => {
        const events = [1, 2, 3, 4, 5].map((s) => wrong(s));
        const { monitor, block } = setup(events);

        await monitor.poll();

        expect(block).toHaveBeenCalledTimes(1);
        expect(block).toHaveBeenCalledWith("auth0|u1");
    });

    it("does not block before the 5th, and counts across several polls", async () => {
        const events = [wrong(1), wrong(2), wrong(3)];
        const { monitor, block, counter, setSecond } = setup(events);
        await monitor.poll();
        expect(block).not.toHaveBeenCalled();

        events.push(wrong(8), wrong(9));
        setSecond(10);
        await monitor.poll();

        expect(block).toHaveBeenCalledTimes(1);
        expect(counter.countFor("auth0|u1")).toBe(0);
    });

    it("starts from now: attempts from before the monitor started do not count", async () => {
        const events = [wrong(-60), wrong(-59), wrong(-58), wrong(-57), wrong(-56)];
        const { monitor, block } = setup(events);

        await monitor.poll();

        expect(block).not.toHaveBeenCalled();
    });

    it("counts an event once although the next poll reads it again (overlap)", async () => {
        const events = [wrong(1), wrong(2)];
        const { monitor, counter, setSecond } = setup(events);

        await monitor.poll();
        setSecond(5);
        await monitor.poll();
        setSecond(10);
        await monitor.poll();

        expect(counter.countFor("auth0|u1")).toBe(2);
    });

    it("reads again from a little before the newest event, to catch events the log shows late", async () => {
        const events = [wrong(20)];
        const { monitor, log, setSecond } = setup(events, { clockSecond: 19 });
        await monitor.poll();

        setSecond(25);
        await monitor.poll();

        expect(log.asked[1]).toBe(at(10)); // newest event 20 s minus the 10 s overlap
    });

    it("counts an event that was written late, behind a newer one", async () => {
        const events = [wrong(20)];
        const { monitor, counter, setSecond } = setup(events, { clockSecond: 19 });
        await monitor.poll();

        events.push(wrong(18)); // happened earlier, became visible only now
        setSecond(25);
        await monitor.poll();

        expect(counter.countFor("auth0|u1")).toBe(2);
    });

    it("resets the count on a successful login", async () => {
        const events = [wrong(1), wrong(2), wrong(3), success(4), wrong(5), wrong(6), wrong(7), wrong(8)];
        const { monitor, block } = setup(events);

        await monitor.poll();

        expect(block).not.toHaveBeenCalled();
    });

    it("keeps trying to block when the block call fails, and does not count the retry again", async () => {
        const events = [1, 2, 3, 4, 5].map((s) => wrong(s));
        const { monitor, block, setSecond } = setup(events);
        block.mockRejectedValueOnce(new Error("Auth0 is down"));

        const first = await monitor.poll();
        setSecond(10);
        const second = await monitor.poll();

        expect(first.failedBlocks).toEqual(["auth0|u1"]);
        expect(second.failedBlocks).toEqual([]);
        expect(block).toHaveBeenCalledTimes(2);
        setSecond(20);
        await monitor.poll();
        expect(block).toHaveBeenCalledTimes(2);
    });

    it("ignores wrong passwords of an account that is already blocked", async () => {
        const events = [1, 2, 3, 4, 5, 6].map((s) => wrong(s));
        const { monitor, block, counter } = setup(events, { status: "blocked" });

        await monitor.poll();

        expect(block).not.toHaveBeenCalled();
        expect(counter.countFor("auth0|u1")).toBe(0);
    });

    it("treats a pending (not yet activated) account like an unknown identifier: no block, no account count (US-08 AC9)", async () => {
        const events = [1, 2, 3, 4, 5, 6].map((s) => wrong(s));
        const { monitor, block, counter } = setup(events, { status: "pending" });

        await monitor.poll();

        expect(block).not.toHaveBeenCalled();
        expect(counter.countFor("auth0|u1")).toBe(0);
        expect(counter.countFor("user@example.com", "identifier")).toBe(6);
    });

    it("never blocks for unknown identifiers", async () => {
        const events = Array.from({ length: 8 }, (_, i) => unknown(i + 1, "nobody@example.com"));
        const { monitor, block } = setup(events);

        await monitor.poll();

        expect(block).not.toHaveBeenCalled();
    });

    it("asks for the status of an account only once in a while (many attempts, one lookup)", async () => {
        const events = [wrong(1), wrong(2), wrong(3)];
        const { monitor, accounts } = setup(events);

        await monitor.poll();

        expect(accounts.status).toHaveBeenCalledTimes(1);
    });

    it("keeps going after a failed read of the log, and reads the same stretch again", async () => {
        const events = [wrong(1)];
        const { monitor, log, counter, setSecond } = setup(events);
        (log.port.fetchSince as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("429"));

        await expect(monitor.poll()).resolves.toMatchObject({ readFailed: true });
        setSecond(5);
        await monitor.poll();

        expect(counter.countFor("auth0|u1")).toBe(1);
    });

    it("does not start a second poll while one is still running", async () => {
        let release: () => void = () => {};
        const events = [wrong(1)];
        const { monitor, log } = setup(events);
        (log.port.fetchSince as ReturnType<typeof vi.fn>).mockImplementationOnce(
            () => new Promise((resolve) => (release = () => resolve([]))),
        );

        const first = monitor.poll();
        const second = await monitor.poll();
        release();
        await first;

        expect(second).toMatchObject({ skipped: true });
    });
});

describe("unblocking resets the count", () => {
    it("tells the counter when an admin unblocks the account", async () => {
        const auth0 = {
            setBlocked: vi.fn().mockResolvedValue(undefined),
            deleteSessions: vi.fn(),
            revokeRefreshTokens: vi.fn(),
        } as unknown as UserAdminPort;
        const counter = new LockoutCounter(5);
        counter.record({ id: "a", type: "fp", userId: "auth0|u1", userName: "x" });
        const service = new UserAdminService(auth0, undefined, undefined, {
            onUnblocked: (userId) => counter.reset(userId),
        });

        await service.unblock("auth0|u1");

        expect(counter.countFor("auth0|u1")).toBe(0);
    });
});
