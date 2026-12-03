import type { FastifyReply, FastifyRequest } from "fastify";

import type { AuthenticatedUser, TokenVerifier } from "@/auth/tokenVerifier";

declare module "fastify" {
    interface FastifyRequest {
        user?: AuthenticatedUser;
    }
}

/**
 * Route guard: 401 without a valid token, 403 without the required role.
 * Auth0 does not guard Dolphin's screens or routes, so every request is
 * checked here (gap G-26).
 */
export function requireRole(verifyToken: TokenVerifier, role: string) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
        const header = request.headers.authorization ?? "";
        const [scheme, token] = header.split(" ");
        if (scheme !== "Bearer" || !token) {
            return reply.code(401).send({ error: "unauthorized" });
        }

        try {
            request.user = await verifyToken(token);
        } catch {
            return reply.code(401).send({ error: "unauthorized" });
        }

        if (!request.user.roles.includes(role)) {
            return reply.code(403).send({ error: "forbidden" });
        }
    };
}
