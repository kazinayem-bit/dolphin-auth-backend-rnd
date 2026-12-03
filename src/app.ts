import Fastify from "fastify";
import { z } from "zod";

import { requireRole } from "@/auth/requireRole";
import type { TokenVerifier } from "@/auth/tokenVerifier";
import { EmailAlreadyUsedError, type UserAdminService } from "@/users/userAdminService";

const inviteBody = z.object({ email: z.string().trim().email() });

interface AppDependencies {
    verifyToken: TokenVerifier;
    userAdmin: UserAdminService;
    adminRole: string;
    logger?: boolean;
}

export function buildApp({
    verifyToken,
    userAdmin,
    adminRole,
    logger = true,
}: AppDependencies) {
    const app = Fastify({ logger });
    const adminOnly = requireRole(verifyToken, adminRole);

    app.get("/health", async () => ({ status: "ok" }));

    app.post<{ Params: { userId: string } }>(
        "/admin/users/:userId/block",
        { preHandler: adminOnly },
        async (request, reply) => {
            await userAdmin.block(request.params.userId);
            return reply.code(204).send();
        },
    );

    app.post<{ Params: { userId: string } }>(
        "/admin/users/:userId/unblock",
        { preHandler: adminOnly },
        async (request, reply) => {
            await userAdmin.unblock(request.params.userId);
            return reply.code(204).send();
        },
    );

    app.delete<{ Params: { userId: string } }>(
        "/admin/users/:userId/sessions",
        { preHandler: adminOnly },
        async (request, reply) => {
            await userAdmin.endAllSessions(request.params.userId);
            return reply.code(204).send();
        },
    );

    app.post(
        "/admin/invitations",
        { preHandler: adminOnly },
        async (request, reply) => {
            const body = inviteBody.safeParse(request.body);
            if (!body.success) {
                return reply.code(400).send({ error: "A valid email is required" });
            }
            try {
                const invited = await userAdmin.invite(body.data.email);
                return reply.code(201).send(invited);
            } catch (error) {
                if (error instanceof EmailAlreadyUsedError) {
                    return reply.code(409).send({ error: error.message });
                }
                throw error;
            }
        },
    );

    app.post<{ Params: { userId: string } }>(
        "/admin/users/:userId/invitations",
        { preHandler: adminOnly },
        async (request) => userAdmin.reinvite(request.params.userId),
    );

    return app;
}
