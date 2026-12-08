import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

export interface AuthenticatedUser {
    /** Auth0 user ID, for example "auth0|abc123". */
    userId: string;
    roles: string[];
    /**
     * When the user's sign-in session started, in milliseconds. Comes from the Action's claim, so
     * it is missing from tokens issued before the Action was updated.
     */
    sessionStartedAt?: number;
    /** When this token was issued, in milliseconds (the `iat` claim). */
    issuedAt?: number;
}

export type TokenVerifier = (token: string) => Promise<AuthenticatedUser>;

interface TokenVerifierOptions {
    domain: string;
    audience: string;
    rolesClaim: string;
    /** Claim with the session start in seconds since 1970 (session end, US-11). */
    sessionStartedClaim: string;
}

/** Turns the checked claims of an access token into the user the routes work with. */
export function userFromClaims(
    payload: JWTPayload,
    rolesClaim: string,
    sessionStartedClaim: string,
): AuthenticatedUser {
    if (!payload.sub) {
        throw new Error("Token has no subject");
    }
    const claim = payload[rolesClaim];
    const roles = Array.isArray(claim)
        ? claim.filter((role): role is string => typeof role === "string")
        : [];
    const startedSeconds = payload[sessionStartedClaim];
    return {
        userId: payload.sub,
        roles,
        sessionStartedAt:
            typeof startedSeconds === "number" && Number.isFinite(startedSeconds)
                ? startedSeconds * 1000
                : undefined,
        issuedAt: typeof payload.iat === "number" ? payload.iat * 1000 : undefined,
    };
}

/**
 * Checks an Auth0 access token (signature, issuer, audience, expiry) and
 * returns who it belongs to. Keys are fetched from the tenant's JWKS URL.
 */
export function createTokenVerifier({
    domain,
    audience,
    rolesClaim,
    sessionStartedClaim,
}: TokenVerifierOptions): TokenVerifier {
    const issuer = `https://${domain}/`;
    const keys = createRemoteJWKSet(new URL(`${issuer}.well-known/jwks.json`));

    return async (token) => {
        const { payload } = await jwtVerify(token, keys, { issuer, audience });
        return userFromClaims(payload, rolesClaim, sessionStartedClaim);
    };
}
