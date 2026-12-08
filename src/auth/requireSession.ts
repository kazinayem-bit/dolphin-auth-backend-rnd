import type { FastifyReply, FastifyRequest } from "fastify";

import { fail, MessageCode } from "@/http/envelope";
import type { SessionPolicy, SessionTimes } from "@/session/sessionPolicy";

declare module "fastify" {
    interface FastifyRequest {
        /** The session's times after the check, set by `requireSession`. */
        sessionTimes?: SessionTimes;
    }
}

/**
 * Route guard that runs after the token check (`requireUser` or `requireRole`): 401 when the
 * session is at or past its idle or 12-hour limit (US-10, US-11, gap G-10). Every request that
 * passes counts as activity. A token without the session start is refused too, so the limit
 * cannot be skipped by an old token.
 */
export function requireSession(policy: SessionPolicy) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
        const user = request.user;
        if (user?.sessionStartedAt === undefined || user.issuedAt === undefined) {
            return reply
                .code(401)
                .send(
                    fail(
                        MessageCode.unauthorized,
                        "The access token has no session start time. Sign in again.",
                    ),
                );
        }

        const result = policy.check(user.userId, user.sessionStartedAt, user.issuedAt);
        if (result.status === "expired") {
            return reply
                .code(401)
                .send(
                    fail(MessageCode.sessionExpired, "The session has ended. Sign in again.", [], {
                        reason: result.reason,
                    }),
                );
        }
        request.sessionTimes = result.times;
    };
}
