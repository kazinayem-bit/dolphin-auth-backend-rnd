import { buildApp } from "@/app";
import { createManagementAdapter } from "@/auth0/managementAdapter";
import { createAccountStatusAdapter, createLoginLogAdapter } from "@/auth0/lockoutAdapters";
import { createPasswordResetAdapter } from "@/auth0/passwordResetAdapter";
import { createTokenVerifier } from "@/auth/tokenVerifier";
import { FakeMailer, type Mailer } from "@/mail/mailer";
import { SmtpMailer } from "@/mail/smtpMailer";
import { loadEnv } from "@/config/env";
import { LockoutCounter } from "@/lockout/lockoutCounter";
import { LockoutMonitor } from "@/lockout/lockoutMonitor";
import { PasswordResetService } from "@/passwordReset/passwordResetService";
import { RequestRateLimiter } from "@/passwordReset/requestRateLimiter";
import { SessionPolicy } from "@/session/sessionPolicy";
import { UserAdminService } from "@/users/userAdminService";

const env = loadEnv();

// Dolphin sends every authentication email itself; Auth0 sends none. The real mail service is not
// chosen yet: "fake" writes the emails to the log, "smtp" sends them to any SMTP server (also a local
// catcher with a web page, MailDev).
const mailer: Mailer =
    env.MAIL_TRANSPORT === "smtp"
        ? SmtpMailer.fromSettings({
              host: env.SMTP_HOST ?? "",
              port: env.SMTP_PORT,
              user: env.SMTP_USER,
              password: env.SMTP_PASSWORD,
              from: env.MAIL_FROM,
          })
        : new FakeMailer();

// Forgot password: 60 seconds between requests and 5 per hour per account (stories, G-12).
const passwordReset = env.AUTH0_FRONTEND_CLIENT_ID
    ? new PasswordResetService(
          createPasswordResetAdapter({
              domain: env.AUTH0_DOMAIN,
              clientId: env.AUTH0_CLIENT_ID,
              clientSecret: env.AUTH0_CLIENT_SECRET,
              connection: env.AUTH0_DB_CONNECTION,
              resetClientId: env.AUTH0_FRONTEND_CLIENT_ID,
          }),
          new RequestRateLimiter({ minIntervalSeconds: 60, maxPerWindow: 5, windowSeconds: 3600 }),
          {
              mailer,
              ttlSeconds: env.PASSWORD_RESET_TTL_SECONDS,
              customDomain: env.AUTH0_CUSTOM_DOMAIN,
              language: env.MAIL_LANGUAGE,
          },
      )
    : undefined;

const managementOptions = {
    domain: env.AUTH0_DOMAIN,
    clientId: env.AUTH0_CLIENT_ID,
    clientSecret: env.AUTH0_CLIENT_SECRET,
};

// Lockout (US-08): wrong passwords are counted from the Auth0 log, the account is blocked at the
// threshold. Starts with the backend. The counter is in memory: lost on restart.
const lockoutCounter = new LockoutCounter(env.LOCKOUT_THRESHOLD);
let lockoutMonitor: LockoutMonitor | undefined;

const userAdmin = new UserAdminService(
    createManagementAdapter(managementOptions),
    {
        connection: env.AUTH0_DB_CONNECTION,
        resultUrl: env.INVITATION_RESULT_URL,
        ttlSeconds: env.INVITATION_TTL_SECONDS,
        mailer,
        unlockTtlSeconds: env.PASSWORD_RESET_TTL_SECONDS,
        customDomain: env.AUTH0_CUSTOM_DOMAIN,
        language: env.MAIL_LANGUAGE,
    },
    undefined,
    {
        // The log has no unblock entry, so the unblock route tells the counter.
        onUnblocked: (userId) => {
            lockoutCounter.reset(userId);
            lockoutMonitor?.forget(userId);
        },
    },
);

const app = buildApp({
    passwordReset,
    allowedOrigins: env.CORS_ALLOWED_ORIGINS,
    verifyToken: createTokenVerifier({
        domain: env.AUTH0_CUSTOM_DOMAIN ?? env.AUTH0_DOMAIN,
        audience: env.AUTH0_API_IDENTIFIER,
        rolesClaim: env.ROLES_CLAIM,
        sessionStartedClaim: env.SESSION_STARTED_CLAIM,
    }),
    // Session end (US-10, US-11): needs the session start claim in the token (README, Session end).
    sessionPolicy: new SessionPolicy({
        idleMinutes: env.SESSION_IDLE_MINUTES,
        absoluteMinutes: env.SESSION_ABSOLUTE_MINUTES,
    }),
    userAdmin,
    adminRole: env.ADMIN_ROLE,
});

await app.listen({ port: env.PORT, host: "0.0.0.0" });

lockoutMonitor = new LockoutMonitor({
    logs: createLoginLogAdapter(managementOptions),
    accounts: createAccountStatusAdapter(managementOptions),
    counter: lockoutCounter,
    block: (userId) => userAdmin.block(userId),
    onError: (message, error) => app.log.error({ err: error }, message),
});
lockoutMonitor.start(env.LOCKOUT_POLL_INTERVAL_SECONDS);
app.log.info(
    `Lockout is on: threshold ${env.LOCKOUT_THRESHOLD}, log read every ${env.LOCKOUT_POLL_INTERVAL_SECONDS} s`,
);
