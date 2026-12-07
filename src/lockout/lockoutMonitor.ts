import type { LockoutCounter, LoginLogEvent } from "@/lockout/lockoutCounter";
import type { LoginLogPort } from "@/lockout/loginLogPort";

/**
 * What the monitor needs to know about the account behind a wrong password.
 * - `active`: counts toward the lock.
 * - `blocked`: already locked (or deactivated): attempts are ignored.
 * - `pending`: not activated yet (email not verified) or no such account any more: handled like
 *   an unknown identifier, it increments no account counter (US-08 AC9).
 */
export type AccountStatus = "active" | "blocked" | "pending";

export interface AccountStatusPort {
    status(userId: string): Promise<AccountStatus>;
}

export interface LockoutMonitorOptions {
    logs: LoginLogPort;
    accounts: AccountStatusPort;
    counter: LockoutCounter;
    /** Blocks the account and ends its sessions (UserAdminService.block). */
    block: (userId: string) => Promise<void>;
    now?: () => Date;
    /** How far before the newest event a read starts, to catch events the log shows late. */
    overlapSeconds?: number;
    /** How long an account status is remembered. */
    statusTtlSeconds?: number;
    onError?: (message: string, error: unknown) => void;
}

export interface PollResult {
    /** Events read in this poll. */
    read: number;
    /** Accounts that still need blocking after this poll (the block call failed). */
    failedBlocks: string[];
    readFailed?: boolean;
    skipped?: boolean;
}

/**
 * Reads the Auth0 login log every few seconds, counts the wrong passwords and blocks an account
 * at the threshold (US-08, G-02, G-04, G-05).
 *
 * What it cannot do: Auth0 shows an event 1 to 3 seconds late, so a fast sixth attempt can still
 * get through (accepted gap, plan doc 5.1). A block that fails is retried at every poll until it
 * works; the count is not touched again meanwhile.
 *
 * It starts from "now": attempts from before it started are not counted.
 */
export class LockoutMonitor {
    private readonly now: () => Date;
    private readonly overlapMs: number;
    private readonly statusTtlMs: number;
    private readonly statusCache = new Map<string, { status: AccountStatus; until: number }>();
    private readonly pendingBlocks = new Set<string>();
    private cursor: number;
    private running = false;
    private timer: ReturnType<typeof setInterval> | undefined;

    constructor(private readonly options: LockoutMonitorOptions) {
        this.now = options.now ?? (() => new Date());
        this.overlapMs = (options.overlapSeconds ?? 10) * 1000;
        this.statusTtlMs = (options.statusTtlSeconds ?? 60) * 1000;
        this.cursor = this.now().getTime();
    }

    start(intervalSeconds: number): void {
        if (this.timer) return;
        this.timer = setInterval(() => {
            this.poll().catch((error: unknown) => this.options.onError?.("lockout poll failed", error));
        }, intervalSeconds * 1000);
        this.timer.unref();
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
    }

    /** Forget what is known about an account (call after an unblock). */
    forget(userId: string): void {
        this.statusCache.delete(userId);
    }

    async poll(): Promise<PollResult> {
        if (this.running) return { read: 0, failedBlocks: [...this.pendingBlocks], skipped: true };
        this.running = true;
        try {
            let read = 0;
            let readFailed = false;
            try {
                const events = await this.options.logs.fetchSince(new Date(this.cursor - this.overlapMs).toISOString());
                events.sort((a, b) => a.date.localeCompare(b.date));
                for (const event of events) await this.handle(event);
                read = events.length;
                const newest = events.length > 0 ? Date.parse(events[events.length - 1]?.date ?? "") : 0;
                // Quiet time moves the start forward too, so a read never grows without end.
                this.cursor = Math.max(this.cursor, Number.isNaN(newest) ? 0 : newest, this.now().getTime() - this.overlapMs);
            } catch (error) {
                readFailed = true;
                this.options.onError?.("reading the Auth0 log failed", error);
            }

            await this.retryBlocks();
            return { read, failedBlocks: [...this.pendingBlocks], ...(readFailed ? { readFailed } : {}) };
        } finally {
            this.running = false;
        }
    }

    private async handle(event: LoginLogEvent): Promise<void> {
        let counted = event;
        if (event.type === "fp" && event.userId) {
            const status = await this.statusOf(event.userId);
            if (status === "blocked") return;
            if (status === "pending") {
                // Like an unknown identifier: counted by what was typed, never blocks.
                const { userId: _ignored, ...withoutAccount } = event;
                counted = { ...withoutAccount, type: "fu" };
            }
        }
        const outcome = this.options.counter.record(counted);
        if (outcome?.lock && outcome.userId) this.pendingBlocks.add(outcome.userId);
    }

    private async retryBlocks(): Promise<void> {
        for (const userId of [...this.pendingBlocks]) {
            try {
                await this.options.block(userId);
                this.pendingBlocks.delete(userId);
                this.statusCache.set(userId, { status: "blocked", until: this.now().getTime() + this.statusTtlMs });
            } catch (error) {
                this.options.onError?.(`blocking ${userId} failed, will retry`, error);
            }
        }
    }

    private async statusOf(userId: string): Promise<AccountStatus> {
        const now = this.now().getTime();
        const cached = this.statusCache.get(userId);
        if (cached && cached.until > now) return cached.status;
        const status = await this.options.accounts.status(userId);
        this.statusCache.set(userId, { status, until: now + this.statusTtlMs });
        return status;
    }
}
