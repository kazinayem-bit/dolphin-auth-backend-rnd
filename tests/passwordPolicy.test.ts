import { describe, expect, it } from "vitest";

import { applyPasswordPolicy, hasPasswordPolicy } from "@/auth0/passwordPolicy";

const DEFAULT_PASSWORD_POLICY = { minLength: 12, historySize: 1 };

describe("applyPasswordPolicy", () => {
    const before = {
        mfa: { active: true },
        disable_signup: true,
        password_options: {
            complexity: {
                min_length: 15,
                character_types: [],
                identical_characters: "allow",
            },
            history: { active: false, size: 3 },
            dictionary: { active: false },
        },
    };

    it("sets length, character types and history", () => {
        const after = applyPasswordPolicy(before, {
            minLength: 12,
            historySize: 2,
        }) as typeof before;
        expect(after.password_options.complexity).toMatchObject({
            min_length: 12,
            character_types: ["uppercase", "number", "special"],
            character_type_rule: "all",
        });
        expect(after.password_options.history).toEqual({
            active: true,
            size: 2,
        });
    });

    it("keeps every other option, because Auth0 replaces the whole options object", () => {
        const after = applyPasswordPolicy(
            before,
            DEFAULT_PASSWORD_POLICY,
        ) as typeof before;
        expect(after.mfa).toEqual({ active: true });
        expect(after.disable_signup).toBe(true);
        expect(after.password_options.dictionary).toEqual({ active: false });
        expect(after.password_options.complexity.identical_characters).toBe(
            "allow",
        );
    });

    it("does not change its input", () => {
        applyPasswordPolicy(before, DEFAULT_PASSWORD_POLICY);
        expect(before.password_options.history).toEqual({
            active: false,
            size: 3,
        });
    });
});

describe("hasPasswordPolicy", () => {
    it("is false before and true after applying", () => {
        const options = {
            password_options: {
                complexity: { min_length: 15 },
                history: { active: false, size: 3 },
            },
        };
        expect(hasPasswordPolicy(options, DEFAULT_PASSWORD_POLICY)).toBe(false);
        const applied = applyPasswordPolicy(options, DEFAULT_PASSWORD_POLICY);
        expect(hasPasswordPolicy(applied, DEFAULT_PASSWORD_POLICY)).toBe(true);
        expect(
            hasPasswordPolicy(applied, { minLength: 12, historySize: 2 }),
        ).toBe(false);
    });
});
