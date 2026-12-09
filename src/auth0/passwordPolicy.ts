/**
 * Password rules of the Auth0 database connection (US-01, US-06, G-18): at least 12 characters,
 * an uppercase letter, a number, a special character, and no reuse of the previous password.
 *
 * The two numbers (minimum length, history size) are settings: PASSWORD_MIN_LENGTH and
 * PASSWORD_HISTORY_SIZE in src/config/env.ts. History size 1 blocks the password the user is
 * replacing; 2 also blocks the one before. Which one is meant is an open question
 * (gap document, section 7, question 1).
 */

export interface PasswordPolicySettings {
    /** Minimum number of characters. */
    minLength: number;
    /** How many passwords Auth0 remembers, the current one included. */
    historySize: number;
}

type Options = Record<string, unknown>;

/**
 * Returns the connection's `options` with only the password rules changed. Auth0's PATCH replaces
 * the whole `options` object, so everything else (MFA, signup, passkeys, ...) is carried over.
 * Settings the stories do not ask for (dictionary, profile data, identical and sequential
 * characters) are left as they are.
 */
export function applyPasswordPolicy(
    options: Options,
    settings: PasswordPolicySettings,
): Options {
    const passwordOptions = (options.password_options ?? {}) as Options;
    const complexity = (passwordOptions.complexity ?? {}) as Options;
    return {
        ...options,
        password_options: {
            ...passwordOptions,
            complexity: {
                ...complexity,
                min_length: settings.minLength,
                character_types: ["uppercase", "number", "special"],
                character_type_rule: "all",
            },
            history: { active: true, size: settings.historySize },
        },
    };
}

/** True when the connection already has these rules. */
export function hasPasswordPolicy(
    options: Options,
    settings: PasswordPolicySettings,
): boolean {
    const passwordOptions = (options.password_options ?? {}) as Options;
    const complexity = (passwordOptions.complexity ?? {}) as {
        min_length?: number;
        character_types?: string[];
        character_type_rule?: string;
    };
    const history = (passwordOptions.history ?? {}) as {
        active?: boolean;
        size?: number;
    };
    return (
        complexity.min_length === settings.minLength &&
        complexity.character_type_rule === "all" &&
        [...(complexity.character_types ?? [])].sort().join(",") ===
            "number,special,uppercase" &&
        history.active === true &&
        history.size === settings.historySize
    );
}
