/**
 * Code of the Auth0 Action "Add roles to tokens" (post-login), and the check that tells whether the
 * Action in a tenant already has it. Used by `npm run tenant:setup`, so every environment ends up
 * with the same code and the claim names equal to ROLES_CLAIM and SESSION_STARTED_CLAIM.
 */

export interface PostLoginActionClaims {
    /** Claim with the user's roles. */
    rolesClaim: string;
    /** Claim with the session start, in seconds since 1970. */
    sessionStartedClaim: string;
}

/**
 * The second claim is the session start. The backend counts the 12-hour limit from it (US-11,
 * G-10). It is only set when Auth0 gives the session's creation time, so a missing claim shows up
 * as a refused request instead of a silently restarted limit.
 */
export function buildPostLoginActionCode({ rolesClaim, sessionStartedClaim }: PostLoginActionClaims): string {
    return `exports.onExecutePostLogin = async (event, api) => {
    const claim = ${JSON.stringify(rolesClaim)};
    const roles = (event.authorization && event.authorization.roles) || [];
    api.accessToken.setCustomClaim(claim, roles);
    api.idToken.setCustomClaim(claim, roles);

    // Session start (seconds since 1970) for the backend's idle and 12-hour limits.
    const startedAt = event.session && event.session.created_at
        ? Date.parse(event.session.created_at)
        : NaN;
    if (!Number.isNaN(startedAt)) {
        api.accessToken.setCustomClaim(${JSON.stringify(sessionStartedClaim)}, Math.floor(startedAt / 1000));
    }
};
`;
}

/** Line endings and spaces at line ends do not count: the Dashboard editor may change them. */
const normalize = (code: string) =>
    code
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((line) => line.trimEnd())
        .join("\n")
        .trim();

/** True when the tenant's Action code differs from the wanted code and must be updated. */
export function postLoginActionNeedsUpdate(currentCode: string | undefined, wantedCode: string): boolean {
    return normalize(currentCode ?? "") !== normalize(wantedCode);
}
