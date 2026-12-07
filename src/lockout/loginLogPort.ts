import type { LoginLogEvent } from "@/lockout/lockoutCounter";

/** A log entry with the time Auth0 wrote it (ISO 8601). */
export interface TimedLoginLogEvent extends LoginLogEvent {
    date: string;
}

/**
 * Reads the login results (types `fp`, `fu`, `s`) from the Auth0 tenant log. Kept small so tests
 * can replace it.
 *
 * Measured on 2026-12-06 (plan doc, 5.1): the search reading (`q=date:[<time> TO *]`) shows an
 * event 1 to 3 seconds late, the checkpoint reading (`from=<log id>`) about 11 seconds late. The
 * adapter therefore reads by date, and the monitor starts a little before the newest event it
 * saw, relying on the counter ignoring an event it has already counted.
 */
export interface LoginLogPort {
    /** Events at or after the given time (ISO 8601), in any order. All pages. */
    fetchSince(isoTime: string): Promise<TimedLoginLogEvent[]>;
}
