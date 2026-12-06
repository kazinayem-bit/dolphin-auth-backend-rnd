import { buildApp } from "@/app";
import { createManagementAdapter } from "@/auth0/managementAdapter";
import { createPasswordResetAdapter } from "@/auth0/passwordResetAdapter";
import { createTokenVerifier } from "@/auth/tokenVerifier";
import { loadEnv } from "@/config/env";
import { PasswordResetService } from "@/passwordReset/passwordResetService";
import { RequestRateLimiter } from "@/passwordReset/requestRateLimiter";
import { UserAdminService } from "@/users/userAdminService";

const env = loadEnv();

// Forgot password: 60 seconds between requests and 5 per hour per account (stories, G-12).
const passwordReset = env.AUTH0_FRONTEND_CLIENT_ID
    ? new PasswordResetService(
          createPasswordResetAdapter({
              domain: env.AUTH0_DOMAIN,
              clientId: env.AUTH0_M2M_CLIENT_ID,
              clientSecret: env.AUTH0_M2M_CLIENT_SECRET,
              connection: env.AUTH0_DB_CONNECTION,
              resetClientId: env.AUTH0_FRONTEND_CLIENT_ID,
          }),
          new RequestRateLimiter({ minIntervalSeconds: 60, maxPerWindow: 5, windowSeconds: 3600 }),
      )
    : undefined;

const app = buildApp({
    passwordReset,
    allowedOrigins: env.CORS_ALLOWED_ORIGINS,
    verifyToken: createTokenVerifier({
        domain: env.AUTH0_DOMAIN,
        audience: env.AUTH0_API_IDENTIFIER,
        rolesClaim: env.ROLES_CLAIM,
    }),
    userAdmin: new UserAdminService(
        createManagementAdapter({
            domain: env.AUTH0_DOMAIN,
            clientId: env.AUTH0_M2M_CLIENT_ID,
            clientSecret: env.AUTH0_M2M_CLIENT_SECRET,
        }),
        {
            connection: env.AUTH0_DB_CONNECTION,
            resultUrl: env.INVITATION_RESULT_URL,
            ttlSeconds: env.INVITATION_TTL_SECONDS,
        },
    ),
    adminRole: env.ADMIN_ROLE,
});

await app.listen({ port: env.PORT, host: "0.0.0.0" });
