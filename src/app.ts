import cors from "@fastify/cors";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify, { type FastifyError } from "fastify";
import { z } from "zod";

import { requireRole, requireUser } from "@/auth/requireRole";
import { requireSession } from "@/auth/requireSession";
import type { TokenVerifier } from "@/auth/tokenVerifier";
import { errorSchema, fail, MessageCode, ok, successSchema } from "@/http/envelope";
import type { PasswordResetService } from "@/passwordReset/passwordResetService";
import type { SessionPolicy } from "@/session/sessionPolicy";
import { EmailAlreadyUsedError, type UserAdminService } from "@/users/userAdminService";

const inviteBody = z.object({ email: z.string().trim().email() });
const resetBody = z.object({ identifier: z.string().trim().min(1).max(254) });

interface AppDependencies {
    verifyToken: TokenVerifier;
    userAdmin: UserAdminService;
    adminRole: string;
    /** Forgot password. The route is only added when this is given. */
    passwordReset?: PasswordResetService;
    /**
     * Session end (US-10, US-11). When given, every admin route also refuses a session past its
     * idle or 12-hour limit, and `POST /session/extend` is added. Without it neither exists.
     */
    sessionPolicy?: SessionPolicy;
    /** Browser origins allowed to call the API (the login screens, the app). Empty or missing: no CORS. */
    allowedOrigins?: string[];
    logger?: boolean;
}

/** Shown in the API docs: every admin route needs a bearer access token. */
const adminSecurity = [{ bearerAuth: [] }];

const userIdData = { user_id: { type: "string", description: "Auth0 user ID" } } as const;
const invitationData = {
    ...userIdData,
    invitation_url: {
        type: "string",
        description: "Link where the user sets their own password",
    },
} as const;

/** Documented answers of an admin route: its success shape and the shared error shape. */
const adminResponses = (
    success: Parameters<typeof successSchema>[0],
    ...errorCodes: (400 | 409)[]
): Record<number, object> => ({
    200: successSchema(success),
    401: errorSchema,
    403: errorSchema,
    ...Object.fromEntries(errorCodes.map((code) => [code, errorSchema])),
});

export function buildApp({
    verifyToken,
    userAdmin,
    adminRole,
    passwordReset,
    sessionPolicy,
    allowedOrigins = [],
    logger = true,
}: AppDependencies) {
    const app = Fastify({ logger });

    // Only the listed origins may call the API from a browser. No list: no CORS headers at all.
    if (allowedOrigins.length > 0) {
        app.register(cors, {
            origin: allowedOrigins,
            methods: ["GET", "POST", "OPTIONS"],
            allowedHeaders: ["Content-Type", "Authorization"],
            exposedHeaders: ["Retry-After"],
            maxAge: 600,
        });
    }
    // Token and role first, then (when session end is on) the session limits.
    const adminOnly = sessionPolicy
        ? [requireRole(verifyToken, adminRole), requireSession(sessionPolicy)]
        : requireRole(verifyToken, adminRole);

    // Every answer, errors included, uses the Search Hub envelope (see http/envelope.ts).
    app.setErrorHandler((error: FastifyError, request, reply) => {
        const status = error.statusCode ?? 500;
        if (status >= 500) {
            request.log.error(error);
            return reply
                .code(500)
                .send(fail(MessageCode.internalError, "Something went wrong. Try again later."));
        }
        return reply.code(status).send(fail(MessageCode.invalidRequest, error.message));
    });
    app.setNotFoundHandler((_request, reply) =>
        reply.code(404).send(fail(MessageCode.notFound, "Route not found")),
    );

    // API docs. Page: /docs · OpenAPI JSON: /docs/json
    app.register(swagger, {
        openapi: {
            info: {
                title: "Dolphin auth backend (R&D)",
                description:
                    "Admin routes for the authentication user stories. Send an Auth0 access token of a user with the admin role as `Authorization: Bearer <token>`. Every answer uses the Search Hub format: `{ resultCode, messageList, processDatetime, data }`.",
                version: "0.1.0",
            },
            components: {
                securitySchemes: {
                    bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
                },
            },
        },
    });
    // persistAuthorization keeps the pasted token in the browser across page reloads (R&D convenience).
    app.register(swaggerUi, {
        routePrefix: "/docs",
        uiConfig: { persistAuthorization: true },
    });

    // Routes are registered inside a plugin so the docs plugin sees all of them.
    app.register(async (routes) => {
        routes.get(
            "/health",
            { schema: { tags: ["system"], summary: "Liveness check" } },
            async () => ({ status: "ok" }),
        );

        if (sessionPolicy) {
            // Any signed-in user, no role. The session guard counts the call as activity, so the
            // app calls this when the user acts or chooses "Stay signed in".
            routes.post(
                "/session/extend",
                {
                    preHandler: [requireUser(verifyToken), requireSession(sessionPolicy)],
                    schema: {
                        tags: ["session"],
                        summary: "Count this call as activity and return the session's expiry times",
                        security: adminSecurity,
                        response: {
                            200: successSchema({
                                server_time: {
                                    type: "string",
                                    description: "Server clock, ISO 8601 UTC. The app measures against this, not its own clock",
                                },
                                idle_expires_at: {
                                    type: "string",
                                    description: "Idle limit, ISO 8601 UTC. Moves with every request",
                                },
                                absolute_expires_at: {
                                    type: "string",
                                    description: "12-hour limit, ISO 8601 UTC. Never moves",
                                },
                            }),
                            401: errorSchema,
                        },
                    },
                },
                async (request) => {
                    // The guard has set the times; a session that reaches here has them.
                    const times = request.sessionTimes!;
                    return ok({
                        server_time: times.serverTime.toISOString(),
                        idle_expires_at: times.idleExpiresAt.toISOString(),
                        absolute_expires_at: times.absoluteExpiresAt.toISOString(),
                    });
                },
            );
        }

        if (passwordReset) {
            // Public: the user is not signed in when they forget the password.
            routes.post(
                "/password-reset-requests",
                {
                    attachValidation: true,
                    schema: {
                        tags: ["password"],
                        summary: "Forgot password: start a reset by email or User ID",
                        body: {
                            type: "object",
                            required: ["identifier"],
                            properties: {
                                identifier: {
                                    type: "string",
                                    description: "Email address or User ID of the account",
                                    examples: ["USR000001"],
                                },
                            },
                        },
                        response: {
                            200: successSchema({
                                outcome: {
                                    type: "string",
                                    description:
                                        "ACCEPTED for every identifier, known or not (no email address is returned)",
                                },
                            }),
                            400: errorSchema,
                            429: errorSchema,
                        },
                    },
                },
                async (request, reply) => {
                    const body = resetBody.safeParse(request.body);
                    if (!body.success) {
                        return reply
                            .code(400)
                            .send(
                                fail(
                                    MessageCode.invalidRequest,
                                    "An email address or User ID is required",
                                    ["identifier"],
                                ),
                            );
                    }
                    const result = await passwordReset.request(body.data.identifier);
                    if (result.status === "rate-limited") {
                        const seconds = result.retryAfterSeconds;
                        return reply
                            .code(429)
                            .header("retry-after", String(seconds))
                            .send(
                                fail(
                                    MessageCode.rateLimited,
                                    `Too many requests. Try again in ${seconds} seconds.`,
                                    ["identifier"],
                                    { retry_after_seconds: seconds },
                                ),
                            );
                    }
                    // The email is requested after the answer, so its time cannot give the account away.
                    result.done.catch((error: unknown) =>
                        request.log.error({ err: error }, "password reset request failed"),
                    );
                    return ok({ outcome: "ACCEPTED" });
                },
            );
        }

        routes.post<{ Params: { userId: string } }>(
            "/admin/users/:userId/block",
            {
                preHandler: adminOnly,
                schema: {
                    tags: ["admin"],
                    summary: "Block the account, end its sessions, revoke its refresh tokens",
                    security: adminSecurity,
                    response: adminResponses(userIdData),
                },
            },
            async (request) => {
                await userAdmin.block(request.params.userId);
                return ok({ user_id: request.params.userId });
            },
        );

        routes.post<{ Params: { userId: string } }>(
            "/admin/users/:userId/unblock",
            {
                preHandler: adminOnly,
                schema: {
                    tags: ["admin"],
                    summary: "Remove the block from the account",
                    security: adminSecurity,
                    response: adminResponses(userIdData),
                },
            },
            async (request) => {
                await userAdmin.unblock(request.params.userId);
                return ok({ user_id: request.params.userId });
            },
        );

        routes.delete<{ Params: { userId: string } }>(
            "/admin/users/:userId/sessions",
            {
                preHandler: adminOnly,
                schema: {
                    tags: ["admin"],
                    summary: "End all sessions and revoke refresh tokens",
                    security: adminSecurity,
                    response: adminResponses(userIdData),
                },
            },
            async (request) => {
                await userAdmin.endAllSessions(request.params.userId);
                return ok({ user_id: request.params.userId });
            },
        );

        routes.post(
            "/admin/invitations",
            {
                preHandler: adminOnly,
                // The body schema is for the API docs (it gives Swagger an input box).
                // Our own check below keeps its message, so a schema error is only attached.
                attachValidation: true,
                schema: {
                    tags: ["admin"],
                    summary: "Create an account and return the invitation link",
                    security: adminSecurity,
                    body: {
                        type: "object",
                        required: ["email"],
                        properties: {
                            email: {
                                type: "string",
                                description: "Email address of the person to invite",
                                examples: ["new.user@example.com"],
                            },
                        },
                    },
                    response: adminResponses(invitationData, 400, 409),
                },
            },
            async (request, reply) => {
                const body = inviteBody.safeParse(request.body);
                if (!body.success) {
                    return reply
                        .code(400)
                        .send(
                            fail(MessageCode.invalidRequest, "A valid email is required", ["email"]),
                        );
                }
                try {
                    const invited = await userAdmin.invite(body.data.email);
                    return ok({
                        user_id: invited.userId,
                        invitation_url: invited.invitationUrl,
                    });
                } catch (error) {
                    if (error instanceof EmailAlreadyUsedError) {
                        return reply
                            .code(409)
                            .send(fail(MessageCode.emailAlreadyUsed, error.message, ["email"]));
                    }
                    throw error;
                }
            },
        );

        routes.post<{ Params: { userId: string } }>(
            "/admin/users/:userId/invitations",
            {
                preHandler: adminOnly,
                schema: {
                    tags: ["admin"],
                    summary: "Return a new invitation link for a user who has not set a password",
                    security: adminSecurity,
                    response: adminResponses(invitationData),
                },
            },
            async (request) => {
                const { invitationUrl } = await userAdmin.reinvite(request.params.userId);
                return ok({ user_id: request.params.userId, invitation_url: invitationUrl });
            },
        );
    });

    return app;
}
