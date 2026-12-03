import { createRemoteJWKSet, jwtVerify } from "jose";

export interface AuthenticatedUser {
    /** Auth0 user ID, for example "auth0|abc123". */
    userId: string;
    roles: string[];
}

export type TokenVerifier = (token: string) => Promise<AuthenticatedUser>;

interface TokenVerifierOptions {
    domain: string;
    audience: string;
    rolesClaim: string;
}

/**
 * Checks an Auth0 access token (signature, issuer, audience, expiry) and
 * returns who it belongs to. Keys are fetched from the tenant's JWKS URL.
 */
export function createTokenVerifier({
    domain,
    audience,
    rolesClaim,
}: TokenVerifierOptions): TokenVerifier {
    const issuer = `https://${domain}/`;
    const keys = createRemoteJWKSet(new URL(`${issuer}.well-known/jwks.json`));

    return async (token) => {
        const { payload } = await jwtVerify(token, keys, { issuer, audience });
        if (!payload.sub) {
            throw new Error("Token has no subject");
        }
        const claim = payload[rolesClaim];
        const roles = Array.isArray(claim)
            ? claim.filter((role): role is string => typeof role === "string")
            : [];
        return { userId: payload.sub, roles };
    };
}
