import { z } from "zod";

const envSchema = z.object({
    PORT: z.coerce.number().int().positive().default(3001),
    AUTH0_DOMAIN: z.string().min(1),
    // Domain in the "iss" of the access tokens. Set it to the custom domain (for example
    // auth.dev.dolphin.looop.co.jp) once the app signs in through it; blank means AUTH0_DOMAIN.
    // The Management API calls always use AUTH0_DOMAIN (the tenant domain). Links in the emails
    // Dolphin sends are put on this domain, because the custom screens only work on it.
    AUTH0_CUSTOM_DOMAIN: z.preprocess(
        (value) => (value === "" ? undefined : value),
        z.string().min(1).optional(),
    ),
    AUTH0_API_IDENTIFIER: z.string().min(1),
    AUTH0_CLIENT_ID: z.string().min(1),
    AUTH0_CLIENT_SECRET: z.string().min(1),
    ROLES_CLAIM: z.string().min(1),
    ADMIN_ROLE: z.string().min(1).default("admin"),
    AUTH0_DB_CONNECTION: z.string().min(1).default("Username-Password-Authentication"),
    // Where invited users land after setting their password (dolphin-frontend)
    INVITATION_RESULT_URL: z.string().url(),
    // 24 hours, as in the stories (US-01, US-03)
    INVITATION_TTL_SECONDS: z.coerce.number().int().positive().default(86400),
    // Reset link and unlock link lifetime in seconds (US-06: 30 minutes)
    PASSWORD_RESET_TTL_SECONDS: z.coerce.number().int().positive().default(1800),
    // Language of the emails Dolphin sends (invitation, reset, unlock). Until the user's own
    // language is known (open point), one language is used for all.
    MAIL_LANGUAGE: z.enum(["en", "ja"]).default("en"),
    // "fake" writes the emails to the server log. "smtp" sends them over SMTP: any provider (Infra's
    // choice, open), or a local catcher with a web page such as MailDev (host 127.0.0.1, port 1025).
    MAIL_TRANSPORT: z.enum(["fake", "smtp"]).default("fake"),
    SMTP_HOST: z.preprocess((value) => (value === "" ? undefined : value), z.string().min(1).optional()),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
    SMTP_USER: z.preprocess((value) => (value === "" ? undefined : value), z.string().min(1).optional()),
    SMTP_PASSWORD: z.string().optional(),
    MAIL_FROM: z.string().min(1).default("Dolphin <no-reply@dolphin.looop.co.jp>"),
    // Public client ID of the application the password reset email is sent for (for example
    // Dolphin React). The forgot-password route is only available when this is set.
    // A blank value counts as not set.
    AUTH0_FRONTEND_CLIENT_ID: z.preprocess(
        (value) => (value === "" ? undefined : value),
        z.string().min(1).optional(),
    ),
    // Wrong passwords in a row that lock an account (US-08: 5)
    LOCKOUT_THRESHOLD: z.coerce.number().int().min(1).max(100).default(5),
    // How often the backend reads the Auth0 logs for failed logins. The logs show an event
    // 1 to 3 seconds late (plan doc, 5.1), so a shorter interval gains little.
    LOCKOUT_POLL_INTERVAL_SECONDS: z.coerce.number().int().min(1).default(5),
    // Session end (US-10, US-11): idle limit and absolute limit, in minutes
    SESSION_IDLE_MINUTES: z.coerce.number().int().min(1).default(30),
    SESSION_ABSOLUTE_MINUTES: z.coerce.number().int().min(1).default(720),
    // Claim of the access token with the session start (seconds since 1970). Keep it equal to
    // the Auth0 Action that sets it.
    SESSION_STARTED_CLAIM: z.string().min(1).default("https://dolphin.looop.co.jp/session_started_at"),
    // Password rules set by `npm run password:policy` (US-01, US-06, G-18). Minimum length: 12.
    // History size: how many passwords Auth0 remembers, the current one included. 1 blocks the
    // password being replaced, 2 also the one before it (open question, gap document 7).
    PASSWORD_MIN_LENGTH: z.coerce.number().int().min(1).max(128).default(12),
    PASSWORD_HISTORY_SIZE: z.coerce.number().int().min(1).max(24).default(1),
    // Browser origins allowed to call the API, comma separated, for example
    // "https://login.dolphin.looop.co.jp,http://127.0.0.1:5173". Blank: no CORS.
    CORS_ALLOWED_ORIGINS: z
        .string()
        .default("")
        .transform((value) =>
            value
                .split(",")
                .map((origin) => origin.trim())
                .filter((origin) => origin !== ""),
        ),
}).superRefine((env, context) => {
    if (env.MAIL_TRANSPORT === "smtp" && !env.SMTP_HOST) {
        context.addIssue({ code: "custom", path: ["SMTP_HOST"], message: "SMTP_HOST is needed for MAIL_TRANSPORT=smtp" });
    }
});

export type Env = z.infer<typeof envSchema>;

/** Reads and checks the settings. Fails at start-up if one is missing. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
    const result = envSchema.safeParse(source);
    if (!result.success) {
        const names = result.error.issues
            .map((issue) => issue.path.join("."))
            .join(", ");
        throw new Error(`Missing or invalid settings: ${names}`);
    }
    return result.data;
}
