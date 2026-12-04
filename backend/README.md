# VFI CRM – Backend API

Node.js 22 · Express 5 · MongoDB (Mongoose 9) · Zod · JWT

## Getting started

```bash
cd backend
npm install
cp .env.example .env      # then set MONGODB_URI and JWT_ACCESS_SECRET
npm run create-super-admin -- --name "Your Name" --email you@company.com
npm run dev               # http://localhost:5050, restarts on file changes
```

`create-super-admin` prints a temporary password. Sign in with it in the frontend; you'll be asked
to choose your own password straight away. The Super Admin then creates every other account.

The API runs on port **5050** (macOS uses 5000 for AirPlay). The frontend dev server runs on
**5180** and forwards `/api` here.

Generate a JWT secret with:

```bash
node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
```

| Script                       | What it does                                                       |
| ---------------------------- | ------------------------------------------------------------------ |
| `npm run dev`                | Start with auto-restart                                            |
| `npm start`                  | Start for production                                               |
| `npm run create-super-admin` | Create a Super Admin and print a temporary password                |
| `npm run reset-password`     | Emergency reset for any account (e.g. a locked-out Super Admin)    |
| `npm test`                   | Integration tests (in-memory MongoDB, never touches your database) |
| `npm run lint`               | ESLint                                                             |
| `npm run format`             | Prettier                                                           |

## How accounts work

- **No self-signup.** An admin creates each account (name, email, role, team/region) with a
  **temporary password** and hands the email + password to the person.
- On first sign-in the user must **choose their own password**. Until they do, the API refuses
  everything except changing it (`PASSWORD_CHANGE_REQUIRED`).
- **Forgot password:** an admin sets a new temporary password from the Users screen
  (`POST /users/:id/reset-password`). The email-based reset endpoints also exist and start working
  once SMTP is configured.
- **Mobile OTP sign-in** is planned; the button is shown disabled in the frontend.

## Project structure

```
src/
├── config/          env validation, MongoDB connection, logger
├── constants/       permissions catalog, data scopes, API prefix
├── middlewares/     authenticate, requirePermission, validate, rate limits, errors, logging
├── modules/         one folder per feature
│   ├── auth/        login, sessions, password change/reset
│   ├── user/        user model, profile, user management
│   ├── role/        roles (DB-stored permission bundles), default roles, role cache
│   ├── org/         regions and teams
│   └── audit/       append-only audit log
├── services/email/  SMTP sending + email templates
├── utils/           access-control (scope + masking), ApiError, jwt, crypto, password, pagination…
├── routes.js        mounts every module under /api/v1
├── app.js           Express app setup
└── server.js        startup + graceful shutdown
scripts/             command-line tools (create-super-admin, reset-password)
tests/               integration tests + access-control unit tests
```

Each module follows the same layers:

| File              | Responsibility                                             |
| ----------------- | ---------------------------------------------------------- |
| `*.routes.js`     | URL → middlewares → controller                             |
| `*.validation.js` | Zod schemas for body / query / params                      |
| `*.controller.js` | HTTP only: read `req`, call the service, send the response |
| `*.service.js`    | Business logic and database access. No `req`/`res`.        |
| `*.model.js`      | Mongoose schema and indexes                                |

**Adding a new feature** (e.g. leads): create `src/modules/lead/` with these files, then add
`router.use('/leads', leadRoutes)` in `src/routes.js`.

Imports use Node subpath aliases (`#config/…`, `#modules/…`, `#utils/…`) defined in `package.json`,
so there are no `../../../` paths.

## Roles, permissions and data scope

Access is **permissions + scope**, not hard-coded roles.

- **Permissions** are a fixed list in code: [src/constants/permissions.js](src/constants/permissions.js).
  Code only ever checks permissions, never role names:
  `router.post('/export', requirePermission(PERMISSIONS.LEAD_EXPORT), …)`.
- **Roles** are database records: a name, a list of permissions, and one **scope**. Admins create
  and edit them through the API, so a new role needs no code change.
- **Scope** decides which records a role's permissions apply to:

  | Scope    | Sees                                   |
  | -------- | -------------------------------------- |
  | `own`    | Only records assigned to them          |
  | `team`   | Their team's records                   |
  | `region` | Their region's records (all its teams) |
  | `all`    | Everything                             |

### Default roles

Created on first start. Admins can edit them, except Super Admin, which is locked and always has
every permission (including permissions added in future versions).

| Role                    | Scope  | Can do                                                     | Phone numbers     |
| ----------------------- | ------ | ---------------------------------------------------------- | ----------------- |
| Super Admin             | all    | Everything: integrations, settings, roles                  | Full              |
| Admin / CRM Manager     | all    | Users, teams, lead sources/statuses/routing, export, audit | Full              |
| Sales Manager           | region | View, assign and reassign leads, reports, see their users  | Reveal one-by-one |
| Team Lead               | team   | Assign within team, monitor follow-ups, reports            | Reveal one-by-one |
| Sales Exec / Telecaller | own    | Update status, notes, follow-ups on their leads            | Reveal one-by-one |
| Marketing               | all    | Campaign/source reports, read-only leads                   | Masked            |
| Management              | all    | Dashboards (read-only)                                     | Masked            |

### Safety rules (enforced in the services, covered by tests)

- **No escalation:** you can only assign roles, and create or edit roles, whose permissions you
  already hold and whose scope is no wider than yours. You can't manage a user with more access than you.
- **Not yourself:** nobody can change their own role, team or status, reset their own password from
  the admin screen, or edit their own role.
- **Super Admin role** can't be edited or deleted. A role still assigned to users can't be deleted.
- **Scope on everything:** listing or opening users is limited to your scope. Out-of-scope records
  return 404, exactly like missing ones.
- **Instant effect:** deactivating a user or resetting their password signs them out everywhere
  immediately. Role edits apply without re-login (immediately on the same server, within 60 seconds
  on others; see `role.cache.js`).
- **Audit log:** user, role, team and region changes, admin password resets, password changes and
  "log out everywhere" are recorded with who, when and what changed.

### Protecting lead data (for the Lead module)

The building blocks are in [src/utils/access-control.js](src/utils/access-control.js):

- `scopeFilter(req.user, { ownerField: 'assignedTo' })`: add to **every** lead query with `$and`.
  Leads must store `assignedTo`, `team` and `region` so each scope is one indexed filter.
- `phoneForViewer(req.user, phone)`: full number only with `lead.phone.view`, otherwise masked
  (`98XXXXXX10`). Masking happens on the server; the full number never reaches the browser.
- `lead.phone.reveal`: reveal one number at a time. Must write a `lead.phone_reveal` audit entry and
  have a daily limit.
- `lead.export`: Super Admin and Admin only by default. Exports must use the scope filter, cap rows,
  and write a `lead.export` audit entry.

## API

Base URL: `/api/v1`. "Bearer" means `Authorization: Bearer <accessToken>`.

### Auth

| Method | Endpoint                | Auth   | Body                                     |
| ------ | ----------------------- | ------ | ---------------------------------------- |
| POST   | `/auth/login`           | –      | `email, password, remember?`             |
| POST   | `/auth/refresh`         | cookie | –                                        |
| POST   | `/auth/logout`          | cookie | –                                        |
| POST   | `/auth/logout-all`      | Bearer | –                                        |
| PATCH  | `/auth/change-password` | Bearer | `currentPassword, newPassword`           |
| POST   | `/auth/forgot-password` | –      | `email` (needs SMTP)                     |
| POST   | `/auth/reset-password`  | –      | `token, password` (link from that email) |

Login, refresh and change-password return `{ user, permissions, accessToken }`. Check
`user.mustChangePassword` to send the user to "set your password". Use `permissions` to show or
hide UI; the server enforces them regardless.

### Users

| Method | Endpoint                    | Permission    | Body / query                                                            |
| ------ | --------------------------- | ------------- | ----------------------------------------------------------------------- |
| GET    | `/users/me`                 | –             | Returns `{ user, permissions }`                                         |
| PATCH  | `/users/me`                 | –             | `name?, phone?`                                                         |
| GET    | `/users`                    | `user.view`   | `page, limit, roleId, teamId, regionId, status, search`                 |
| GET    | `/users/:id`                | `user.view`   | –                                                                       |
| POST   | `/users`                    | `user.manage` | `name, email, password (temporary), phone?, roleId, teamId?, regionId?` |
| PATCH  | `/users/:id`                | `user.manage` | `name?, email?, phone?, roleId?, teamId?, regionId?, isActive?`         |
| POST   | `/users/:id/reset-password` | `user.manage` | `password` (new temporary password)                                     |

A user's `status` is `active` or `deactivated`. Choosing a team sets the region automatically.

### Roles, org, audit

| Method | Endpoint             | Permission                                                               |
| ------ | -------------------- | ------------------------------------------------------------------------ |
| GET    | `/roles/permissions` | `role.manage`, `user.manage` or `user.view` (what each permission means) |
| GET    | `/roles`             | `role.manage`, `user.manage` or `user.view`                              |
| GET    | `/roles/:id`         | `role.manage`                                                            |
| POST   | `/roles`             | `role.manage`: `name, description?, permissions[], scope`                |
| PATCH  | `/roles/:id`         | `role.manage`                                                            |
| DELETE | `/roles/:id`         | `role.manage`                                                            |
| GET    | `/org/regions`       | any logged-in user (with `teamCount`, `userCount`)                       |
| POST   | `/org/regions`       | `org.manage`: `name`                                                     |
| PATCH  | `/org/regions/:id`   | `org.manage`: `name?, isActive?`                                         |
| GET    | `/org/teams`         | any logged-in user (`?regionId=`; with `userCount`)                      |
| POST   | `/org/teams`         | `org.manage`: `name, regionId`                                           |
| PATCH  | `/org/teams/:id`     | `org.manage`: `name?, isActive?`                                         |
| GET    | `/audit-logs`        | `audit.view`: `page, limit, action, actorId, targetId, from, to`         |
| GET    | `/health`            | – (outside `/api/v1`)                                                    |

Passwords: at least 8 characters, with at least one letter and one number.

## Conventions

- **Responses:** `{ success: true, message, data }`, or on error `{ success: false, message, code?, details? }`.
  `code` is a stable string (e.g. `TOKEN_EXPIRED`, `ROLE_NOT_ASSIGNABLE`) the frontend can branch on.
- **Errors:** `throw ApiError.notFound('Lead not found')` anywhere. Express 5 forwards async errors to
  the error handler; no try/catch or asyncHandler needed.
- **Validation:** every route that reads input uses `validate({ body, query, params })`. Unknown fields
  are stripped, so clients can't set things like `role`.
- **Config:** read from `config` (`#config/env.js`), never from `process.env` directly.
- **Logging:** use `req.log` inside requests (it carries the request id), `logger` elsewhere.

## How sessions work

- **Access token** (JWT, 15 min): returned in the response body; the frontend keeps it in memory.
  It only identifies the user; permissions are looked up on every request so changes apply immediately.
- **Refresh token:** `httpOnly` cookie limited to `/api/v1/auth`. JavaScript can't read it.
  Each use of `/auth/refresh` replaces it. If an old one is reused (a sign of theft), that session is revoked.
- **Keep me signed in:** with `remember: true` the cookie lasts `REFRESH_TOKEN_TTL_DAYS` (7 days).
  Without it, the cookie ends when the browser closes and the session expires after `SESSION_TTL_HOURS` (12).
- **Password change / admin reset / logout-all / deactivation** sign the user out of every other device immediately.

## Production checklist

- `NODE_ENV=production`, a strong `JWT_ACCESS_SECRET`, and SMTP settings (the app refuses to start without them).
- Serve over HTTPS. Set `TRUST_PROXY` to the number of proxies in front of the app (usually `1`).
- Frontend and API on different domains? Set `COOKIE_SAME_SITE=none`.
- Running more than one instance? Move rate limiting to a shared store (Redis); see
  `src/middlewares/rate-limiter.js`. Role edits reach other instances within 60 seconds.
