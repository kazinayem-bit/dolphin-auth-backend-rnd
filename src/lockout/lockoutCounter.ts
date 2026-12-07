import { normalizeIdentifier } from "@/passwordReset/passwordResetService";

/** One entry of the Auth0 tenant log, reduced to what the counter needs. */
export interface LoginLogEvent {
    /** Auth0's log ID: the same event read twice must count once. */
    id: string;
    /**
     * Auth0 log type. `fp` wrong password, `fu` unknown identifier, `s` successful login.
     * Everything else is ignored.
     */
    type: string;
    /** Account of the attempt. Empty for `fu`. */
    userId?: string;
    /** What was typed: the email or the User ID. */
    userName?: string;
}

export interface LockoutOutcome {
    /** Wrong attempts counted for this account or identifier, before any reset caused by the lock. */
    count: number;
    /** Attempts left before the lock: 4, 3, 2, 1, 0 (G-01, G-05). */
    remaining: number;
    /** The account has to be blocked now. Never true for an unknown identifier. */
    lock: boolean;
    /** The account to block. Empty for an unknown identifier. */
    userId?: string;
}

/** Part of the key that tells accounts and typed identifiers apart. */
export type CounterKind = "account" | "identifier";

const MAX_REMEMBERED_EVENTS = 10_000;

/**
 * Counts wrong passwords the way the lockout story wants (US-08, gaps G-01, G-04, G-05, G-34):
 *
 * - one counter per account, so the email and the User ID of the same account share it
 *   (the Auth0 `fp` event carries the account's `user_id` whatever was typed);
 * - a successful login (`s`) resets it, an unlock resets it (`reset`);
 * - an identifier with no account (`fu`) is counted by what was typed, with the same
 *   countdown, but it is never locked: there is nothing to block (G-05);
 * - the lock is asked for on the 5th wrong password, and the counter starts from zero again,
 *   because Auth0's block flag does not expire and the unlock goes through the backend.
 *
 * Auth0's logs have no event for an unlock through the Management API (the entry has no user),
 * so an unlock cannot be read from them: the code that unblocks must call `reset`.
 *
 * The counts are kept in memory: lost on restart, not shared between servers. The real backend
 * needs a shared store.
 */
export class LockoutCounter {
    private readonly counts = new Map<string, number>();
    /** Counts of typed identifiers that have no account, newest last, at most maxUnknownIdentifiers. */
    private readonly unknown = new Map<string, number>();
    private readonly seen = new Set<string>();

    /**
     * @param maxUnknownIdentifiers how many unknown identifiers are remembered (the story leaves
     *   open how long and how many, US-08 Dependencies); the oldest are forgotten first, and they
     *   never push out real accounts.
     */
    constructor(
        private readonly threshold: number = 5,
        private readonly maxUnknownIdentifiers: number = 10_000,
    ) {
        if (!Number.isInteger(threshold) || threshold < 1) {
            throw new Error("The lockout threshold must be a whole number of at least 1");
        }
    }

    /** Takes one log event. Returns the result for a wrong attempt, otherwise null. */
    record(event: LoginLogEvent): LockoutOutcome | null {
        if (event.type !== "fp" && event.type !== "fu" && event.type !== "s") return null;
        if (!this.remember(event.id)) return null;

        if (event.type === "s") {
            if (event.userId) this.counts.delete(accountKey(event.userId));
            return null;
        }

        const userId = event.type === "fp" ? event.userId : undefined;
        const typed = event.userName ? normalizeIdentifier(event.userName) : "";

        if (userId) {
            const key = accountKey(userId);
            const count = (this.counts.get(key) ?? 0) + 1;
            const lock = count >= this.threshold;
            if (lock) this.counts.delete(key);
            else this.counts.set(key, count);
            return { count, remaining: Math.max(this.threshold - count, 0), lock, userId };
        }
        if (!typed) return null;

        const count = (this.unknown.get(typed) ?? 0) + 1;
        this.unknown.delete(typed);
        this.unknown.set(typed, count); // newest last
        if (this.unknown.size > this.maxUnknownIdentifiers) {
            const oldest = this.unknown.keys().next().value;
            if (oldest !== undefined) this.unknown.delete(oldest);
        }
        return { count, remaining: Math.max(this.threshold - count, 0), lock: false };
    }

    /** Forgets the count of an account (after an unlock). */
    reset(userId: string): void {
        this.counts.delete(accountKey(userId));
    }

    countFor(id: string, kind: CounterKind = "account"): number {
        return kind === "account" ? (this.counts.get(accountKey(id)) ?? 0) : (this.unknown.get(id) ?? 0);
    }

    /** False when the event was already counted. Keeps the newest events only. */
    private remember(id: string): boolean {
        if (this.seen.has(id)) return false;
        this.seen.add(id);
        if (this.seen.size > MAX_REMEMBERED_EVENTS) {
            const oldest = this.seen.values().next().value;
            if (oldest !== undefined) this.seen.delete(oldest);
        }
        return true;
    }
}

const accountKey = (userId: string) => `account:${userId}`;
