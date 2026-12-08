import type { FastifyReply, FastifyRequest } from "fastify";

import type { AuthenticatedUser, TokenVerifier } from "@/auth/tokenVerifier";
import { fail, MessageCode } from "@/http/envelope";

declare module "fastify" {
    interface FastifyRequest {
        user?: AuthenticatedUser;
    }
}

const unauthorized = () => fail(MessageCode.unauthorized, "A valid access token is required");
const forbidden = () => fail(MessageCode.forbidden, "The admin role is required");

/** Route guard: 401 without a valid token. Sets `request.user`. */
export function requireUser(verifyToken: TokenVerifier) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
        const header = request.headers.authorization ?? "";
        const [scheme, token] = header.split(" ");
        if (scheme !== "Bearer" || !token) {
            return reply.code(401).send(unauthorized());
        }

        try {
            request.user = await verifyToken(token);
        } catch {
            return reply.code(401).send(unauthorized());
        }
    };
}

/**
 * Route guard: 401 without a valid token, 403 without the required role.
 * Auth0 does not guard Dolphin's screens or routes, so every request is
 * checked here (gap G-26).
 */
export function requireRole(verifyToken: TokenVerifier, role: string) {
    const signedIn = requireUser(verifyToken);
    return async (request: FastifyRequest, reply: FastifyReply) => {
        // A refusal comes back as the reply: stop there, the answer is already sent.
        const refused = await signedIn(request, reply);
        if (refused) return refused;

        if (!request.user?.roles.includes(role)) {
            return reply.code(403).send(forbidden());
        }
    };
}
