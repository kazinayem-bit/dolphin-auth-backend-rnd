# dolphin-auth-backend-rnd

R&D backend for the Dolphin authentication user stories, built on Auth0.
It covers the behaviour that Auth0's screens cannot control (lockout, sessions,
access checks). The gaps are listed in `docs/auth0/auth0-vs-authentication-user-stories.md`
in dolphin-frontend. When the R&D is done, the code is handed to the backend
team, who decide whether to use it or build it themselves.

Status: first slice. The tenant objects exist in the Dev tenant (since 2026-12-04) and the invitation route has been tried against it. Block, unblock and end-sessions are covered by tests only and have not been tried against the tenant. Whether invited users can sign in through the Organization is not confirmed (see the plan doc, section 6).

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
| `POST /admin/invitations`              | admin role | Body `{ email }`. Creates the account and returns `data.invitation_url`, where the user sets their own password (valid 7 days). 409 if the email exists | G-16 |
| `POST /admin/users/:userId/invitations` | admin role | Returns a new `data.invitation_url` for a user who has not set a password yet (resend). Earlier links keep working until they expire | G-03 |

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
    "data": { "user_id": "auth0|abc", "invitation_url": "https://..." }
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
- A post-login **Action** that puts the user's roles in the access token under `ROLES_CLAIM`.
- A **machine-to-machine (M2M) app**: an Auth0 app without users or a login screen. The
  backend uses it to call the Auth0 Management API. It is authorised only for
  `read:users`, `update:users`, `delete:sessions`, `delete:refresh_tokens`, `create:users`, `create:user_tickets`.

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
4. **Get the M2M app's client id and secret.** The script prints the client id but never
   the secret. Dashboard > Applications > Applications > **Dolphin Auth Backend R&D (M2M)** >
   Settings: copy **Client ID** and **Client Secret** into `.env` as `AUTH0_M2M_CLIENT_ID`
   and `AUTH0_M2M_CLIENT_SECRET`. Set `AUTH0_API_IDENTIFIER` to the same API identifier.
5. **Remove `AUTH0_MANAGEMENT_TOKEN` from `.env`** (the server does not use it). Delete the
   test application created in step 1 (Applications > Applications > "API Explorer
   Application"), because it can use every Management API scope.
6. **Give yourself the admin role.** Dashboard > User Management > Roles shows `admin`.
   Open it > Users tab > **Add Users** > pick your user. (Or: Users > the user > Roles tab >
   Assign Roles.) **If your sign-in goes through an Organization** (the token has an `org_id`), also assign
   `admin` inside it: Organizations > the organization > Members > the user > Roles > Assign Roles.
   A sign-in through an Organization only carries the roles held inside it.
7. **Try it.** Start the server (`npm run dev`), then get an access token **of a user with the
   admin role**. The Test tab of the API gives a machine token without a user and without roles,
   so the admin routes answer 403 for it. For a user token (Dev only, the token is short-lived),
   open this address in the browser, sign in, and copy `access_token` from the address bar after
   the redirect (the page itself may show an error, the token is in the part after `#`):
   `https://<AUTH0_DOMAIN>/authorize?response_type=token&client_id=<Dolphin React client id>&redirect_uri=http://127.0.0.1:5173/&audience=<AUTH0_API_IDENTIFIER>&scope=openid`
   If Auth0 says the application is not authorized for the API, open the API > Application Access
   tab and authorize Dolphin React for user access. Then open `/docs`, click Authorize and paste the token.
8. **Log it.** Add one row per created object to section 4 of the plan document.

### Environment variables

| Variable | Where the value comes from |
| --- | --- |
| `AUTH0_DOMAIN` | Tenant domain, for example `looop-dev.jp.auth0.com` (later the custom domain) |
| `AUTH0_API_IDENTIFIER` | The API identifier you chose (step 3) |
| `AUTH0_M2M_CLIENT_ID`, `AUTH0_M2M_CLIENT_SECRET` | M2M app settings in the dashboard (step 4) |
| `ROLES_CLAIM`, `ADMIN_ROLE` | Our choices. Keep them equal to the Action and the role name |
| `AUTH0_MANAGEMENT_TOKEN` | Setup script only (step 1). Remove it afterwards |

The secret and the token stay in `.env` (or the pipeline's secret store), never in the repo.

## Known limits

- Access tokens already issued stay valid until they expire. Keep their
  lifetime short (gaps G-07, G-10).
- Whether the backend can see every failed login in time for a lockout is not
  proven (gaps G-01, G-02, G-04). Planned: measure a log stream against polling
  the logs API in the dev tenant.

## Structure

- `src/config` settings, checked at start-up
- `src/auth` token check and role guard
- `src/auth0` the Management API calls
- `src/http` the Search Hub response format (envelope)
- `scripts/` `setup-tenant.ts`, creates the tenant objects (`npm run tenant:setup`)
- `src/users` the admin actions
- `src/app.ts` routes · `src/server.ts` start-up
- `tests/` unit tests with a fake Auth0 port

Conventions: 4-space indent, alias imports (`@/…`), no secrets in code.

## Invitations

The backend does not send the email yet: it returns the link. Sending needs an email provider on the tenant (gap G-15) or the backend team's own mail service. The new account gets a random password nobody knows; opening the link lets the user choose one and marks the email as verified. Set `INVITATION_RESULT_URL` to the app address the user lands on afterwards.
