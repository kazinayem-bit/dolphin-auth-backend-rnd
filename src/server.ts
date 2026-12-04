import { buildApp } from "@/app";
import { createManagementAdapter } from "@/auth0/managementAdapter";
import { createTokenVerifier } from "@/auth/tokenVerifier";
import { loadEnv } from "@/config/env";
import { UserAdminService } from "@/users/userAdminService";

const env = loadEnv();

const app = buildApp({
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
