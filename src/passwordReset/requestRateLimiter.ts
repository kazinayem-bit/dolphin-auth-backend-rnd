export interface RateLimitRules {
    /** Smallest time between two accepted requests of the same key. */
    minIntervalSeconds: number;
    /** Most accepted requests of the same key inside one window. */
    maxPerWindow: number;
    windowSeconds: number;
}

export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * Limits how often one key may start a request (story: 60 seconds between
 * requests and 5 per hour per account, G-12). Only accepted requests count.
 * The history is kept in memory: it is lost on restart and not shared between
 * several servers. The real backend needs a shared store (database or cache).
 */
export class RequestRateLimiter {
    private readonly accepted = new Map<string, number[]>();

    constructor(
        private readonly rules: RateLimitRules,
        private readonly now: () => number = Date.now,
    ) {}

    /** Records the request when it is allowed, otherwise says how long to wait. */
    attempt(key: string): RateLimitResult {
        const now = this.now();
        const windowMs = this.rules.windowSeconds * 1000;
        const recent = (this.accepted.get(key) ?? []).filter((time) => now - time < windowMs);

        const waits: number[] = [];
        const last = recent[recent.length - 1];
        if (last !== undefined) {
            const sinceLast = now - last;
            if (sinceLast < this.rules.minIntervalSeconds * 1000) {
                waits.push(this.rules.minIntervalSeconds * 1000 - sinceLast);
            }
        }
        const oldest = recent[0];
        if (oldest !== undefined && recent.length >= this.rules.maxPerWindow) {
            waits.push(oldest + windowMs - now);
        }

        if (waits.length > 0) {
            this.accepted.set(key, recent);
            return { allowed: false, retryAfterSeconds: Math.ceil(Math.max(...waits) / 1000) };
        }

        recent.push(now);
        this.accepted.set(key, recent);
        return { allowed: true };
    }
}
