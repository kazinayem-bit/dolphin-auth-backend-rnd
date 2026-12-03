# dolphin-auth-backend-rnd

R&D backend for the Dolphin authentication user stories, built on Auth0.
It covers the behaviour that Auth0's screens cannot control (lockout, sessions,
access checks). The gaps are listed in `docs/auth0/auth0-vs-authentication-user-stories.md`
in dolphin-frontend. When the R&D is done, the code is handed to the backend
team, who decide whether to use it or build it themselves.

Status: first slice only. Nothing here has run against the real tenant yet.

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
| `POST /admin/invitations`              | admin role | Body `{ email }`. Creates the account and returns `invitationUrl`, where the user sets their own password (valid 7 days). 409 if the email exists | G-16 |
| `POST /admin/users/:userId/invitations` | admin role | Returns a new `invitationUrl` for a user who has not set a password yet (resend). Earlier links keep working until they expire | G-03 |

Every `/admin` route checks the access token (signature, issuer, audience,
expiry) and the admin role from the roles claim (gap G-26).

## Auth0 setup it needs

Not done yet. Each change must be logged in
`docs/auth0/auth0-configuration-and-plan.md` (dolphin-frontend), section 4.

- An API in the tenant whose identifier is `AUTH0_AUDIENCE`.
- A machine-to-machine app authorised for the Management API with only
  `read:users`, `update:users`, `delete:sessions`, `delete:refresh_tokens`, `create:users`, `create:user_tickets`.
  Keep its secret in `.env` (or the pipeline's secret store), never in the repo.
- An Action that puts the user's roles in the access token under `ROLES_CLAIM`.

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
- `src/users` the admin actions
- `src/app.ts` routes · `src/server.ts` start-up
- `tests/` unit tests with a fake Auth0 port

Conventions: 4-space indent, alias imports (`@/…`), no secrets in code.

## Invitations

The backend does not send the email yet: it returns the link. Sending needs an email provider on the tenant (gap G-15) or the backend team's own mail service. The new account gets a random password nobody knows; opening the link lets the user choose one and marks the email as verified. Set `INVITATION_RESULT_URL` to the app address the user lands on afterwards.
