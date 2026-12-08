const MINUTE = 60_000;

export interface SessionTimes {
    serverTime: Date;
    idleExpiresAt: Date;
    absoluteExpiresAt: Date;
}

export type SessionCheck =
    | { status: "active"; times: SessionTimes }
    | { status: "expired"; reason: "idle" | "absolute" };

interface SessionPolicyOptions {
    idleMinutes: number;
    absoluteMinutes: number;
    /** Current time in milliseconds. Only tests pass their own. */
    now?: () => number;
}

/**
 * The two session limits of US-10 and US-11, decided by the server with no grace period:
 *
 * - absolute: 12 hours after the session started, never extended by activity
 * - idle: 30 minutes without a request, extended by every request
 *
 * A request at or after either time is refused. The session start comes from the access token
 * (the Auth0 Action puts it there), so the absolute limit needs no storage. The last activity is
 * kept in memory: it is lost on a restart and not shared between servers (README, Session end).
 */
export class SessionPolicy {
    private readonly idleMs: number;
    private readonly absoluteMs: number;
    private readonly now: () => number;
    private readonly lastActivity = new Map<string, number>();
    private lastSweepAt = 0;

    constructor({ idleMinutes, absoluteMinutes, now = Date.now }: SessionPolicyOptions) {
        this.idleMs = idleMinutes * MINUTE;
        this.absoluteMs = absoluteMinutes * MINUTE;
        this.now = now;
    }

    /**
     * Checks one request and, when the session is still alive, counts it as activity.
     * `sessionStartedAt` and `issuedAt` are milliseconds from the token. The first request of a
     * session counts from the token's issue time, so a token that waited unused is not fresh.
     */
    check(userId: string, sessionStartedAt: number, issuedAt: number): SessionCheck {
        const now = this.now();
        this.sweep(now);

        const absoluteExpiresAt = sessionStartedAt + this.absoluteMs;
        if (now >= absoluteExpiresAt) {
            return { status: "expired", reason: "absolute" };
        }

        // One entry per session: a new sign-in has a new start time, so it starts clean.
        const key = `${userId}|${sessionStartedAt}`;
        const lastActivityAt = this.lastActivity.get(key) ?? issuedAt;
        if (now >= lastActivityAt + this.idleMs) {
            return { status: "expired", reason: "idle" };
        }

        this.lastActivity.set(key, now);
        return {
            status: "active",
            times: {
                serverTime: new Date(now),
                idleExpiresAt: new Date(now + this.idleMs),
                absoluteExpiresAt: new Date(absoluteExpiresAt),
            },
        };
    }

    /** Drops the entries of sessions that are idle for good, at most once per idle period. */
    private sweep(now: number) {
        if (now - this.lastSweepAt < this.idleMs) return;
        this.lastSweepAt = now;
        for (const [key, at] of this.lastActivity) {
            if (now >= at + this.idleMs) this.lastActivity.delete(key);
        }
    }
}
