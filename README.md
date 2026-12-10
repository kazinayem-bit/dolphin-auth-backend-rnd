# dolphin-auth-backend-rnd

R&D backend for the Dolphin authentication user stories, built on Auth0.
It covers the behaviour that Auth0's screens cannot control (lockout, sessions,
access checks). The gaps are listed in `docs/auth0/auth0-vs-authentication-user-stories.md`
in dolphin-frontend. When the R&D is done, the code is handed to the backend
team, who decide whether to use it or build it themselves.

Repository: https://github.com/kazinayem-bit/dolphin-auth-backend-rnd (integration branch `dev`).

Status: the invitation, admin block/unblock, forgot-password (with limits) and CORS pieces are built (2026-12-07). The lockout counter is next.

Earlier status: first slice. The tenant objects exist in the Dev tenant (since 2026-12-04) and the invitation route has been tried against it. Block, unblock and end-sessions are covered by tests only and have not been tried against the tenant. An invited user who is not an Organization member signed in successfully (plan doc, section 6, question 3).

## Quick start

```sh
npm install
cp .env.example .env     # then fill in the values, never commit .env
npm run dev              # http://localhost:3001
npm test
npm run typecheck
```

## What exists

| Route                                  | Who        | What it does                                                                                  | Gap        |
| -------------------------------------- | ---------- | --------------------------------------------------------------------------------------------- | ---------- |
| `GET /health`                          | anyone     | Liveness check                                                                                |            |
| `POST /admin/users/:userId/block`      | admin role | Blocks the account (Auth0 administrator block), ends its sessions, revokes its refresh tokens | G-02, G-07 |
| `POST /admin/users/:userId/unblock`    | admin role | Removes the block                                                                             | G-02       |
| `DELETE /admin/users/:userId/sessions` | admin role | Ends all sessions and revokes refresh tokens                                                  | G-07       |
| `POST /admin/invitations`              | admin role | Body `{ email }`. Creates the account and emails the user a link where they set their own password (valid 24 hours). The link is never returned to the admin. 409 if the email exists | G-16 |
| `POST /admin/users/:userId/invitations` | admin role | Emails a new link to a user who has not set a password yet (resend). Earlier links stop working (only the newest ticket is valid) | G-03 |
| `POST /session/extend` | any signed-in user | Counts the call as activity and returns `data.server_time`, `data.idle_expires_at`, `data.absolute_expires_at` (ISO 8601 UTC). 401 `SESSION_EXPIRED` (`data.reason` `idle` or `absolute`) once the session is at or past a limit. Every `/admin` route applies the same check. See "Session end" | G-10 |
| `POST /password-reset-requests` | anyone (no token) | Forgot password. Body `{ identifier }`: an email or a User ID. Always answers 200 `ACCEPTED` for a valid request, known account or not. Limits: 60 seconds between requests, 5 per hour per account (429 `RATE_LIMITED`, `data.retry_after_seconds`). Dolphin emails a 30-minute link. Only available when `AUTH0_FRONTEND_CLIENT_ID` is set | G-35, G-12 |

Every `/admin` route checks the access token (signature, issuer, audience,
expiry) and the admin role from the roles claim (gap G-26).

## Response format

Every answer, errors included, has the same shape as the Search Hub customer-search API
(`src/shared/utils/react-query/api/customer-360/search.types.ts` in dolphin-frontend), so the
frontend parses all endpoints the same way. Keys inside `data` are snake_case.

```json
{
    "resultCode": "0",
    "messageList": [],
    "processDatetime": "20261204155034",
    "data": { "user_id": "auth0|abc" }
}
```

| Field | Meaning |
| --- | --- |
| `resultCode` | `"0"` success, `"1"` error. The real error codes are not agreed yet |
| `messageList` | Empty on success. On error: `{ messageCode, fieldID[], message }` per problem |
| `processDatetime` | `yyyyMMddHHmmss`, Japan time |
| `data` | The result. `{}` on error |

The HTTP status stays meaningful as well: 200 success, 400 invalid input, 401 no or bad token,
403 not an admin, 404 unknown route, 409 email already used, 500 unexpected (details are only
in the server log). Message codes: `UNAUTHORIZED`, `FORBIDDEN`, `INVALID_REQUEST`,
`EMAIL_ALREADY_USED`, `NOT_FOUND`, `INTERNAL_ERROR`. Block, unblock and end-sessions answer 200
with `data.user_id` (they used to answer 204 without a body). `GET /health` is the only route
outside the envelope.

## API docs (Swagger)

Start the server and open `http://localhost:3001/docs`. The OpenAPI JSON is at `/docs/json`.
Click **Authorize** and paste an access token of a user with the admin role to try the routes.

The Auth0 Management API that this backend calls is documented at
`https://auth0.com/docs/api/management/v2`. The SDK reference is `node_modules/auth0/reference.md`.

## Auth0 setup it needs

Each change must be logged in `docs/auth0/auth0-configuration-and-plan.md`
(dolphin-frontend), section 4. The same steps are in section 5.2 of that file as the
runbook for staging and production.

What the tenant needs:

- An **API** whose identifier is `AUTH0_API_IDENTIFIER`. The identifier is only a unique name
  that looks like a URL. Nothing is fetched from it and it does not have to exist as a
  website. The default `https://api.dolphin.looop.co.jp` is our own choice, not an Auth0 value.
- A **role** `admin` (`ADMIN_ROLE`) with the API permission `admin:users`.
- A post-login **Action** that puts the user's roles in the access token under `ROLES_CLAIM`, and
  the session start (seconds since 1970) under `SESSION_STARTED_CLAIM`. The code is in
  `scripts/setup-tenant.ts` (`actionCode`). An Action that is already deployed must be edited by
  hand and deployed again, see "Session end".
- A **machine-to-machine (M2M) app**: an Auth0 app without users or a login screen. The
  backend uses it to call the Auth0 Management API. It is authorised only for
  `read:users`, `update:users`, `delete:sessions`, `delete:refresh_tokens`, `create:users`, `create:user_tickets` (plus `read:logs` for the lockout research).

### Step by step (Dev tenant)

1. **Management token for the setup script.** Dashboard > Applications > APIs > Auth0
   Management API > API Explorer. If it says "create a test application", click
   **Create & Authorize Test Application** once, then copy the token. It is valid for a short
   time (about 24 hours). Put it in `.env` as `AUTH0_MANAGEMENT_TOKEN`.
2. **Dry run:** `npm run tenant:setup`. It lists what it would create and changes nothing.
   The script runs with plain Node (version 22.18 or newer, no `tsx`). If `npm run dev` fails
   with `spawn EPERM`, Windows security (antivirus or an application control policy) blocks the
   `esbuild` helper that `tsx` starts: allow `node_modules\@esbuild` or run the command from another terminal.
3. **Apply:** `npm run tenant:setup -- --apply`. It creates the API, the `admin` role, the
   Action (deployed and bound to the login flow) and the M2M app with its Management API grant.
   It then sets the repeatable tenant settings (session lifetimes, login profile, attack protection
   emails off, Application Login URI, Error Page, database connection rules). Each step runs on its own:
   a setting that is not configured (`APP_URL` or `AUTH0_FRONTEND_CLIENT_ID`
   empty) shows `[SKIPPED]` with what to set, and a failed one shows `[FAILED]` with the reason (expired
   token, missing scope, object not found); the command then exits with code 1. Run it again after fixing
   the reason. The list at the end names what is still done by hand.
4. **Get the M2M app's client id and secret.** The script prints the client id but never
   the secret. Dashboard > Applications > Applications > **Dolphin Auth Backend R&D (M2M)** >
   Settings: copy **Client ID** and **Client Secret** into `.env` as `AUTH0_CLIENT_ID`
   and `AUTH0_CLIENT_SECRET`. Set `AUTH0_API_IDENTIFIER` to the same API identifier.
5. **Remove `AUTH0_MANAGEMENT_TOKEN` from `.env`** (the server does not use it). Delete the
   test application created in step 1 (Applications > Applications > "API Explorer
   Application"), because it can use every Management API scope.
6. **Give yourself the admin role.** Dashboard > User Management > Roles shows `admin`.
   Open it > Users tab > **Add Users** > pick your user. (Or: Users > the user > Roles tab >
   Assign Roles.) **If your sign-in goes through an Organization** (the token has an `org_id`), also assign
   `admin` inside it: Organizations > the organization > Members > the user > Roles > Assign Roles.
   A sign-in through an Organization only carries the roles held inside it.
7. **Try it.** Start the server (`npm run dev`), get an access token (next section), open
   `/docs`, click Authorize, paste the token and call a route.
8. **Log it.** Add one row per created object to section 4 of the plan document.

### Getting an access token to test by hand

**Why:** every `/admin` route accepts only an Auth0 access token that was issued for this API
(`AUTH0_API_IDENTIFIER`) to a user who holds the `admin` role. The frontend will request such a
token itself later. Until then we do what it will do: send the browser to Auth0, sign in, get a
token back. The token proves who the caller is and carries the roles the backend checks. The
Test tab of the API in the dashboard is not enough: it gives a machine token without a user
and without roles, so the admin routes answer 403.

1. Open this address in the browser (values are for the Dev tenant):

   ```text
   https://looop-dev.jp.auth0.com/authorize?response_type=token&client_id=a8JsXOcSp5QydId5fwOEIW7D6MD417Q5&redirect_uri=http://127.0.0.1:5173/&audience=https://api.dolphin.looop.co.jp&scope=openid
   ```

2. Sign in as a user with the `admin` role and complete MFA.
3. Auth0 redirects to `http://127.0.0.1:5173/#access_token=…`. The page may show an error or
   nothing because the app is not running. Ignore that: the token is in the address bar.
4. Copy the text after `access_token=` up to the next `&`.
5. In `http://localhost:3001/docs` click **Authorize**, paste it, Authorize, Close. Swagger keeps
   it across page reloads.

| Part of the address | Meaning |
| --- | --- |
| `response_type=token` | Return an access token directly (implicit flow, enabled on Dolphin React). A Dev shortcut: the real frontend uses Authorization Code with PKCE |
| `client_id` | The Dolphin React application (public identifier) |
| `redirect_uri` | Must be in the application's Allowed Callback URLs |
| `audience` | The API the token is for. Without it the backend rejects the token |
| `scope=openid` | Sign-in only. The roles come from the Action, not from a scope |

If it fails: *application is not authorized for the API* means authorizing Dolphin React under
the API > Application Access tab. A 401 means the token expired (24 hours now) or was cut short
when copying. A 403 means the token has no `admin` role: decode the middle part (Base64) and
check the roles claim. If it has an `org_id`, the role must be assigned inside the Organization.
The Dev token lifetime is raised to 24 hours (plan doc, change-log row 12); keep it short elsewhere.
Never paste a token into chats, tickets or code.

### Environment variables

| Variable | Where the value comes from |
| --- | --- |
| `AUTH0_DOMAIN` | Tenant domain, for example `looop-dev.jp.auth0.com`. Used for all Management API calls |
| `AUTH0_CUSTOM_DOMAIN` | Optional. Custom domain (Dev: `auth.dev.dolphin.looop.co.jp`) that appears as issuer in the access tokens; set it once the app signs in through the custom domain. Blank: `AUTH0_DOMAIN` |
| `AUTH0_API_IDENTIFIER` | The API identifier you chose (step 3) |
| `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET` | M2M app settings in the dashboard (step 4) |
| `ROLES_CLAIM`, `ADMIN_ROLE` | Our choices. Keep them equal to the Action and the role name |
| `SESSION_IDLE_MINUTES`, `SESSION_ABSOLUTE_MINUTES`, `SESSION_STARTED_CLAIM` | Optional. Idle limit (default 30), absolute limit (default 720 = 12 hours) and the token claim with the session start (default `https://dolphin.looop.co.jp/session_started_at`, keep it equal to the Action) |
| `LOCKOUT_THRESHOLD`, `LOCKOUT_POLL_INTERVAL_SECONDS` | Optional. Wrong passwords in a row that lock an account (default 5) and how often the Auth0 logs are read for failed logins (default 5 seconds) |
| `PASSWORD_MIN_LENGTH`, `PASSWORD_HISTORY_SIZE` | Optional. Password rules that `npm run password:policy` puts on the database connection `AUTH0_DB_CONNECTION` (dry run by default, `-- --apply` changes the tenant; needs `AUTH0_MANAGEMENT_TOKEN` with `read:connections` and `update:connections`). Minimum length (default 12) and history size (default 1: blocks the password being replaced; 2 also blocks the one before). Log every apply in the plan doc, section 4 |
| `CORS_ALLOWED_ORIGINS` | Optional. Browser origins allowed to call the API, comma separated (the custom login screens, the app). Blank: no CORS headers |
| `PASSWORD_RESET_TTL_SECONDS` | Optional, default 1800 (30 minutes, US-06). How long the reset link and the link in the unlock email work |
| `MAIL_TRANSPORT`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` | Optional. `fake` (default, writes emails to the log) or `smtp`; see "Emails" below. `SMTP_HOST` is needed for `smtp` |
| `MAIL_LANGUAGE` | Optional, `en` (default) or `ja`. Language of the emails Dolphin sends |
| `AUTH0_FRONTEND_CLIENT_ID` | Optional. Public client ID of the app our users sign in to (Dolphin React, see the plan doc, section 3.1). Used by every user-facing flow, today the reset email. Without it the forgot-password route is off |
| `APP_URL` | Setup script only. Per environment: the HTTPS address of the Dolphin app, for example `https://dev.dolphin.looop.co.jp`. The script sets it as the Application Login URI (an old or expired sign-in link then leads back to a new sign-in) and sets the tenant Error Page to `<APP_URL>/auth-error`. Empty = both steps are skipped with a reason. Run the setup after the app version with the `/auth-error` page is deployed there |
| `AUTH0_MANAGEMENT_TOKEN` | Setup script only (step 1). Remove it afterwards |

The secret and the token stay in `.env` (or the pipeline's secret store), never in the repo.

## Measuring failed logins (research for the lockout)

The lockout stories (G-01, G-02, G-04, G-05, G-34) need the backend to see every wrong
password quickly and to know which account it belongs to. Auth0 only tells us through its
logs. `npm run measure:logs` shows how fast they appear and what they contain.

Before the first run:

1. Add the scope `read:logs` to the M2M app: Applications > APIs > Auth0 Management API >
   Application Access > `Dolphin Auth Backend R&D (M2M)` (expand it) > tick `read:logs` > Update. Do not use the Permissions tab of our own API: `read:logs` belongs to the Management API.
   (`npm run tenant:setup` adds it as well when run with a management token.) Log it in the plan doc, section 4.
2. Create a **test user** only for this (User Management > Users > Create User, for example
   `lockout.test@looop.co.jp`). Never use a real account: Auth0 blocks the account after too many
   wrong passwords. The script needs no password.

Run:

```sh
npm run measure:logs -- 240      # watch the tenant logs for 240 seconds
```

While it runs, make wrong-password attempts for the test user (sign-in page of Dolphin React,
or the headless browser), plus a few with an unknown email. The report lists each event with
the seconds between Auth0's event time and the first time it showed up, for two ways of
reading the logs (checkpoint polling and search), and the median and maximum per event type
(`fp` wrong password, `fu` unknown user, `limit_wc` blocked by Auth0's brute-force protection,
`s` success). `npm run inspect:logs -- 30 fp,fu` lists the fields of those events. `npm run set-blocked -- <userId> true|false` sets or removes the administrator block on a TEST user for manual tests. Repeated failed attempts from one computer can make the login page show a bot check ("Verifying…") that the headless browser cannot pass: leave some time between test rounds. A log stream (webhook) is not measured because it needs a public HTTPS address.
The lag includes any difference between this computer's clock and Auth0's.

## Experiment: sign in with a User ID

`npm run userid:experiment -- setup` builds an isolated test setup (a database connection with email and
username as identifiers, a test application that can use only that connection, two test users
`USR000001` and `USR000002`) and prints the sign-in address and a throwaway password. `... -- cleanup`
deletes everything again. It needs a short-lived Management API token in `AUTH0_MANAGEMENT_TOKEN` (the API
Explorer token, see "Step by step") and the token must come from an application that you delete afterwards.
Results: gap analysis section 5.2 in dolphin-frontend. `npm run inspect:logs -- 25 fp,fu list` prints one
line per log event (time, type, account, typed name) to see which account an attempt belongs to.
`npm run ticket -- <userId> <resultUrl|-> [clientId]` creates a password link for a TEST user, to try what the
user sees after setting a password (gap analysis section 5.3). The link is a secret: do not paste it anywhere.

## Forgot password

`POST /password-reset-requests` (story: forgot password with an email or a User ID, gaps G-35 and G-12).

- **Same answer for every identifier.** The account is looked up for every request, so a known and an unknown identifier cost the same. The answer is 200 `ACCEPTED` for both and never contains an email address. The link is made and the email sent after the answer, in the background, so its time is not visible either.
- **Email or User ID.** An identifier with `@` is looked up by email, anything else as a username (the User ID). The reset email always goes to the account's own address. The real database connection has no username attribute yet (gap G-33), so a User ID is not found there until it has one.
- **No email for blocked accounts.** A locked or deactivated account gets the same answer but no email, because an Auth0 password reset removes the administrator block (G-13). The same goes for an account whose email is not verified.
- **Limits.** 60 seconds between two requests and 5 per hour, per account: an email and a User ID of the same account share them, and an unknown identifier is limited by what was typed (case ignored). The answer is 429 `RATE_LIMITED` with `data.retry_after_seconds` and a `Retry-After` header, for known and unknown identifiers alike.
- **Switching it on.** Set `AUTH0_FRONTEND_CLIENT_ID` in `.env` to the public client ID of Dolphin React. The email is Dolphin's own (see "Emails" below).

Limits of this R&D version:

- The request history is kept in memory: it is lost on restart and not shared between servers. The real backend needs a shared store.
- The reset link lifetime is now `PASSWORD_RESET_TTL_SECONDS` (default 30 minutes, tested 2026-12-10), no longer a tenant email template setting.
- CORS is off until `CORS_ALLOWED_ORIGINS` lists the origins (the custom login screens on the custom domain, the app). Only listed origins are allowed, for GET and POST, and the browser can read `Retry-After`. Tried from a real browser page (the app address) on 2026-12-06: works.
- The username search can lag a few seconds behind a brand new account (Auth0 search index). The lookup by email does not.

## Lockout (US-08, gaps G-01, G-02, G-04, G-05, G-34)

Built and unit-tested, not yet tried against the tenant. The login happens on Auth0's own page, so our API is never called by a wrong password. The backend therefore asks the Auth0 login log every `LOCKOUT_POLL_INTERVAL_SECONDS` (5) what happened, counts the wrong passwords per account and blocks the account at the 5th in a row. It starts with the backend. Check the reading without changing anything: `npm run lockout:smoke`.

- `src/lockout/lockoutCounter.ts`: one counter per account (`user_id`, so email and User ID share it), reset by a successful login or an admin unblock. Unknown identifiers get the same countdown by typed name and are never blocked.
- `src/lockout/lockoutMonitor.ts`: the 5-second reader. Counts each log entry once, ignores accounts that are already blocked, treats a not-yet-activated account like an unknown identifier (US-08 AC9), retries a failed block.
- `src/auth0/lockoutAdapters.ts`: the two Auth0 reads (log and account status). Needs the scopes `read:logs` and `read:users`.
- The admin unblock route resets the counter (the log has no unblock entry).

**Accepted gap:** the log shows an event 1 to 3 seconds late, so a very fast sixth attempt can pass.

**Not tested or not possible yet, and what each one waits for**

| Item | Waits for |
| --- | --- |
| Live run: 5 wrong passwords block the test user | A manual run by the developer with the backend running |
| The successful-login event after MFA resets the count | The same live run |
| Exact, live count (no lag) | A backend that Auth0 can call (custom database connection, code parked in a git stash) |
| Counts survive a restart or work on several servers | A database for the counter (real backend) |
| Show "4, 3, 2, 1 attempts left", "Contact support", fake countdown for unknown names | Custom login screen (custom domain) |
| How long and how many fake countdowns to keep (US-08 Dependencies) | Security and Development decision |
| Old reset links stop working once locked | Not possible with Auth0 tickets (G-16) |
## Session end (US-10, US-11, gap G-10)

Auth0's own session limits (30 minutes idle, 12 hours maximum, set in the Dev tenant) end the
sign-in at Auth0, but our API and the app keep working on an access token until it expires.
The stories want the **server** to refuse at the limit with no grace period, so the backend
checks it too. Built and unit-tested, not yet tried against the tenant.

- `src/session/sessionPolicy.ts`: the two rules. 12 hours from the session start, never
  extended. 30 minutes since the last request, extended by every request. A request at or after
  either time is refused.
- `src/auth/requireSession.ts`: the guard. It runs after the token check on every `/admin` route
  and on `POST /session/extend`. A refused request answers 401 `SESSION_EXPIRED` with
  `data.reason` `idle` or `absolute`, and the action does not run.
- The session start comes from the token, so the 12-hour rule needs no storage. The first
  request of a session counts from the token's issue time (`iat`).

**Auth0 step (log it in the plan doc):** the Action `Add roles to tokens` must also set the session
start. `npm run tenant:setup -- --apply` does it in every environment: it creates the Action, or updates and
deploys it when its code differs (the code is in `src/auth0/postLoginAction.ts`, the claim names come from
`ROLES_CLAIM` and `SESSION_STARTED_CLAIM`). Dev was updated by hand on 2026-12-10 with the same code. Then sign in again. Tokens issued before have no
session start and are refused (401 `UNAUTHORIZED`), which is intended. Add to the end of
`onExecutePostLogin`:

```js
const startedAt = event.session && event.session.created_at
    ? Date.parse(event.session.created_at)
    : NaN;
if (!Number.isNaN(startedAt)) {
    api.accessToken.setCustomClaim("https://dolphin.looop.co.jp/session_started_at", Math.floor(startedAt / 1000));
}
```

Check a new access token (jwt.io) for the claim after signing in.

**Not tested or not possible yet, and what each one waits for**

| Item | Waits for |
| --- | --- |
| The Action sets the claim, and a live sign-in passes the guard | Editing the Action in the Dev tenant, then a manual run |
| The idle time survives a restart or works on several servers | A shared store (Redis or a database) in the real backend |
| The access token's own lifetime | Security and Development decision (a short token logs users out while the app has no refresh tokens) |
| The app shows the countdown from these times | The app calling this API (today it uses a mock timer), and a decision which backend it calls |
| Whether the session survives closing the browser | Security decision (the story is silent, Auth0 default policy is Persistent) |

## Known limits

- Access tokens already issued stay valid at Auth0 until they expire, but this backend refuses a
  session past its idle or 12-hour limit (see "Session end"). The token lifetime itself is open
  (gap G-10).
- Whether the backend can see every failed login in time for a lockout is not
  proven (gaps G-01, G-02, G-04). Planned: measure a log stream against polling
  the logs API in the dev tenant.

## Structure

- `src/config` settings, checked at start-up
- `src/auth` token check, role guard and session guard
- `src/session` the idle and 12-hour limits
- `src/auth0` the Management API calls
- `src/http` the Search Hub response format (envelope)
- `scripts/` `setup-tenant.ts`, creates the tenant objects (`npm run tenant:setup`)
- `src/users` the admin actions
- `src/app.ts` routes · `src/server.ts` start-up
- `tests/` unit tests with a fake Auth0 port

Conventions: 4-space indent, alias imports (`@/…`), no secrets in code.

## Invitations

The backend emails the link (see "Emails" below) and does not return it. The new account gets a random password nobody knows; opening the link lets the user choose one and marks the email as verified. Set `INVITATION_RESULT_URL` to the app address the user lands on afterwards.

## Emails

Dolphin sends every authentication email itself, with its own templates; Auth0 sends none (no `/dbconnections/change_password`, no Auth0 email templates). The backend asks Auth0 only for a one-time link (a password change ticket, which sends nothing) and mails it.

| Email | When | Link lifetime |
| --- | --- | --- |
| Invitation | `POST /admin/invitations`, `POST /admin/users/:userId/invitations` | `INVITATION_TTL_SECONDS` (24 hours) |
| Password reset | `POST /password-reset-requests`, only for an existing, unblocked account with a verified email | `PASSWORD_RESET_TTL_SECONDS` (30 minutes) |
| Unlock | `POST /admin/users/:userId/unblock`: one email that says the account is unlocked and carries the reset link (US-09, G-13) | `PASSWORD_RESET_TTL_SECONDS` |

- **Links are on the custom domain.** Auth0 builds ticket links on the tenant domain, but the custom screens (advanced rendering) only work on the custom domain: on the tenant domain Auth0 shows "Custom domain required". The backend replaces the host with `AUTH0_CUSTOM_DOMAIN`; the path and ticket are unchanged (tested 2026-12-10). Without `AUTH0_CUSTOM_DOMAIN` the link stays on the tenant domain.
- **Transports.** The real mail service is not chosen yet (question for Infra). `MAIL_TRANSPORT=fake` (default) writes each email to the server log. `MAIL_TRANSPORT=smtp` sends over SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`), so any provider that offers SMTP works. For development with a web inbox run `npx maildev` and set `SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025`; the emails then show at http://127.0.0.1:1080. The `Mailer` interface is in `src/mail/mailer.ts`, the SMTP one in `src/mail/smtpMailer.ts` (nodemailer, MIT-0).
- **Templates** are in `src/mail/templates.ts`, English and Japanese (`MAIL_LANGUAGE`, one language for all until the user's own language is known).
- **Failures.** Forgot password answers 200 whatever happens and logs a failed send. For invitation and unlock the route answers 500 if the email cannot be made or sent; the account change (created, unblocked) has already happened, so repeat the request.
