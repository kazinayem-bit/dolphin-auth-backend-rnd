import { describe, expect, it } from "vitest";

import { buildPostLoginActionCode, postLoginActionNeedsUpdate } from "@/auth0/postLoginAction";

const claims = {
    rolesClaim: "https://example/roles",
    sessionStartedClaim: "https://example/session_started_at",
};

describe("buildPostLoginActionCode", () => {
    it("puts the roles and the session start into the access token under the given claim names", () => {
        const code = buildPostLoginActionCode(claims);
        expect(code).toContain('"https://example/roles"');
        expect(code).toContain('"https://example/session_started_at"');
        expect(code).toContain("event.session.created_at");
        expect(code).toContain("Math.floor(startedAt / 1000)");
    });

    it("is valid JavaScript", () => {
        expect(() => new Function("exports", buildPostLoginActionCode(claims))).not.toThrow();
    });
});

describe("postLoginActionNeedsUpdate", () => {
    const wanted = buildPostLoginActionCode(claims);

    it("says no when the tenant has the same code, even with other line endings or trailing spaces", () => {
        expect(postLoginActionNeedsUpdate(wanted, wanted)).toBe(false);
        expect(postLoginActionNeedsUpdate(wanted.replace(/\n/g, "\r\n"), wanted)).toBe(false);
        expect(postLoginActionNeedsUpdate(wanted.replace(/;\n/g, ";  \n"), wanted)).toBe(false);
    });

    it("says yes for an older Action without the session start", () => {
        const older = `exports.onExecutePostLogin = async (event, api) => {
    api.accessToken.setCustomClaim("https://example/roles", []);
};
`;
        expect(postLoginActionNeedsUpdate(older, wanted)).toBe(true);
    });

    it("says yes when a claim name differs or the code is missing", () => {
        const other = buildPostLoginActionCode({ ...claims, sessionStartedClaim: "https://example/other" });
        expect(postLoginActionNeedsUpdate(other, wanted)).toBe(true);
        expect(postLoginActionNeedsUpdate(undefined, wanted)).toBe(true);
    });
});
