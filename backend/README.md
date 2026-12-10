# VFI CRM – Backend API

Node.js 22 · Express 5 · MongoDB (Mongoose 9) · Zod · JWT

## Getting started

```bash
cd backend
npm install
cp .env.example .env      # then set MONGODB_URI, JWT_ACCESS_SECRET and LEAD_DATA_KEY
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

| Script                        | What it does                                                              |
| ----------------------------- | ------------------------------------------------------------------------- |
| `npm run dev`                 | Start with auto-restart                                                   |
| `npm start`                   | Start for production                                                      |
| `npm run create-super-admin`  | Create a Super Admin and print a temporary password                       |
| `npm run reset-password`      | Emergency reset for any account (e.g. a locked-out Super Admin)           |
| `npm run seed-leads`          | Development only: add sample leads (`-- --count 500`)                     |
| `npm run meta -- <command>`   | Meta lead ads: `check`, `subscribe`, `status`, `retry`, `sync`, `history` |
| `npm run google -- <command>` | Google Ads lead forms: `connect`, `check`, `sync`, `status`, `retry`      |
| `npm test`                    | Integration tests (in-memory MongoDB, never touches your database)        |
| `npm run lint`                | ESLint                                                                    |
| `npm run format`              | Prettier                                                                  |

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
│   ├── lead/        leads: intake pipeline, list/views, assignment, reveal, export
│   ├── integration/ lead sources: webhooks, inbound lead queue + worker, meta/, google/
│   └── audit/       append-only audit log
├── services/email/  SMTP sending + email templates
├── utils/           access-control (scope + masking), ApiError, jwt, crypto, password, pagination…
├── routes.js        mounts every module under /api/v1
├── app.js           Express app setup
└── server.js        startup + graceful shutdown
scripts/             command-line tools (create-super-admin, reset-password, seed-leads, meta, google)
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

### Leads: how lead data is protected

- **Encrypted at rest.** Lead phone numbers and emails are stored AES-256-GCM encrypted
  (`src/utils/field-encryption.js`, key `LEAD_DATA_KEY`). A keyed hash (blind index) next to each
  allows exact search and duplicate detection without decrypting. Searching by part of a phone
  number is therefore not possible; search by name or the full number.
- **Scope on every query.** All lead queries go through `leadScopeFilter()` in
  `src/modules/lead/lead.access.js`. Out-of-scope leads return 404, exactly like missing ones.
- **One way out.** Leads are only sent through `toLeadDTO()` (`lead.serializer.js`): a whitelist of
  fields, full phone/email only with `lead.phone.view`, masked (`+91 98XXXXXX10`) otherwise.
- **Reveal** (`lead.phone.reveal`): one number at a time, audited (`lead.phone_reveal`), at most
  `PHONE_REVEAL_DAILY_LIMIT` different leads per person per 24 hours.
- **Export** (`lead.export`): needs a reason, uses the same scope and masking, is capped at
  `LEAD_EXPORT_MAX_ROWS`, limited to 5 per hour per person, escaped against spreadsheet formulas,
  and audited (`lead.export`, with filters and row count) before any data is sent.
- **Never logged.** `/leads` responses are `Cache-Control: no-store`, and `search` values are redacted
  from request logs. If a reverse proxy writes access logs, drop query strings for `/api/v1/leads`.

### Leads: how leads come in

Every lead, whatever its source, is created by `ingestLead()` in `src/modules/lead/lead-intake.service.js`.
Integrations (Meta, Google Ads, IVR, website) only map their payload to its input and call it.

1. The phone number is normalized to E.164 (`098765 43210` and `+91-98765-43210` are the same person).
2. **Already received** (same source + source id, e.g. a webhook delivered twice): ignored.
3. **Same person, same brand, lead still open:** merged. The enquiry is added to the timeline,
   `enquiryCount` goes up, the owner is kept. A unique index guarantees one open lead per phone + brand,
   even when two enquiries arrive at the same moment.
4. **Otherwise** a new lead is created (linked to the person's previous closed lead, if any) in the
   central **Unassigned** queue. Admins assign it to a team or person; Team Leads assign within their team.
   Leads added by hand land where their creator can see them (own scope → assigned to themselves).

Lead statuses in `src/constants/leads.js` are **provisional** until the lead flow is defined; there is
no status-change endpoint yet.

### Lead sources: Meta lead ads

Facebook and Instagram lead forms arrive through a webhook:

1. Someone submits a lead form. Meta calls `POST /api/v1/webhooks/meta` with only ids
   (`leadgen_id`, page, form, ad). The body is checked against `X-Hub-Signature-256` (HMAC with
   `META_APP_SECRET`), each lead is stored in the **inbound lead queue** (`InboundLead`), and Meta gets
   its answer straight away.
2. The **inbound lead worker** (runs inside the API, every 30 s and right after each webhook) reads the
   answers from the Graph API with a Page token and calls `ingestLead()`. Contact details are encrypted;
   other answers become form answers (anything that looks like a phone, email or government id is dropped,
   because form answers are stored in plain text). Campaign, ad set, ad and form names are kept.
3. If it can't finish (Meta down, token expired, page without a brand), it retries with back-off
   (1 min … daily, 10 attempts) and the lead waits in the queue. Nothing is lost; `npm run meta -- status`
   says what is stuck and why, `npm run meta -- retry` tries again once it's fixed.

Leads from Meta's **Lead Ads Testing Tool** (placeholder data) and the dashboard's **Test** button are
recognised and not added to the CRM; they show as "ignored: the connection works".

**Setup** (once):

1. **Meta app**: at developers.facebook.com create an app (type Business) in your Business portfolio.
   App settings → Basic → copy the **App secret** into `META_APP_SECRET`. Put a long random string in
   `META_VERIFY_TOKEN`.
2. **Token**: Business Settings → Users → **System users** → add one (Admin) → **Assign assets**: your
   Facebook page(s) (full control) and the app → **Generate token** for the app, expiry **Never**, with
   `leads_retrieval`, `pages_manage_metadata`, `pages_show_list`, `pages_read_engagement` (and `ads_read` to
   get campaign/ad names) → `META_ACCESS_TOKEN`.
3. **Leads access**: Business Settings → Integrations → **Leads Access** → for each page, make sure the
   system user / app is allowed (only matters if access is restricted).
4. **Brands**: `META_PAGE_BRANDS=<page id>=springfit,<page id>=serta`. A form that belongs to another
   brand than its page goes in `META_FORM_BRANDS`. Restart the API, then run `npm run meta -- check`.
5. **Webhook**: the API needs a public HTTPS address (in development: `ngrok http 5050` or
   `cloudflared tunnel --url http://localhost:5050`). Meta app dashboard → **Webhooks** → object **Page** →
   Callback URL `https://<address>/api/v1/webhooks/meta`, Verify token = `META_VERIFY_TOKEN` → Verify and
   save → subscribe to the **leadgen** field.
6. **Connect the pages**: `npm run meta -- subscribe`. Then `npm run meta -- check` should be all ✔.
7. **Test**: developers.facebook.com/tools/lead-ads-testing → pick the page and form → Create lead →
   `npm run meta -- status` shows it as ignored ("the connection works"). Real leads appear under
   Leads → Unassigned within seconds.
8. **Earlier leads** (Meta keeps 90 days): `npm run meta -- sync --since 2026-11-01`.

If Meta only delivers leads from people who have a role on the app, switch the app to **Live**; Meta may
ask for business verification and Advanced Access for `leads_retrieval`.

**Older leads as History**: `npm run meta -- history --until <day the CRM went live>` imports every lead
Meta still has (90 days) from before that day as **History** leads: shown only in the Leads page's History
tab, kept out of the queues, counts and waiting alerts. A History lead becomes active when the person
enquires again (treated as just received) or it is given to a person. Safe to run twice.

#### Pages connected with Facebook Login (Admin → Integrations)

For a page that can't be given to the System User, because it belongs to a business portfolio we
can't access (e.g. Serta India). Someone with a role on the page signs in with Facebook once. The CRM
keeps that page's access token, encrypted with `LEAD_DATA_KEY`. It is never logged or sent to the
browser.

Setup:

1. `.env`: set `META_APP_ID` (Meta app → App settings → Basic). `META_APP_SECRET` is already set.
   - A **Facebook Login for Business** app: also set `META_LOGIN_CONFIG_ID`.
   - Otherwise the CRM asks for `META_LOGIN_SCOPES`.
2. Meta app:
   - Add the **Facebook Login** (or Facebook Login for Business) product.
   - Add `<CLIENT_URL>/admin/integrations/meta/callback` to **Valid OAuth Redirect URIs**.
   - Give the person who'll sign in a **Tester**/**Developer** role. Otherwise Meta needs App Review
     for `leads_retrieval`.
3. A Super Admin opens **Admin → Integrations → Connect a page**, signs in, ticks the page and picks its
   brand. The CRM then subscribes the page to `leadgen`, checks it can read the forms and a lead, and
   starts receiving its leads through the same webhook and queue as the other pages.
4. **Import older leads** on that screen adds Meta's 90 days, before the connect date, as History. The
   same import from the terminal: `npm run meta -- history --until <connect day> --page <id>`.

Pages in `META_PAGE_BRANDS` always use the System User and can't be connected this way.

When Meta refuses a connected page, the page is flagged, admins see a banner, and its leads wait in the
queue with their `leadgen_id`:

| Status | What Meta said | Fix |
|---|---|---|
| `needs_reconnect` | Token rejected (190): password changed, role removed, app removed | **Reconnect** (sign in again) |
| `leads_access_blocked` | Token fine, leads refused (10, 200–299, 100/33) | The page owner allows the VFI CRM app in their **Leads access** settings, then **Check now** |

Either way the waiting leads are fetched automatically once it's fixed.

Throttling (codes 4, 17, 32, 613, 80001–80014) pauses calls for as long as Meta asks. Imports also
slow down when the usage headers pass 75%.

### Lead sources: Google Ads lead forms

The CRM reads lead form submissions itself, through the **Google Ads API**: every form in the accounts
listed in `GOOGLE_ADS_CUSTOMER_IDS` is covered, including forms and campaigns created later, with no setup
in the forms. A form's own lead delivery (e.g. its webhook to Salesforce) keeps working alongside.

1. Every `GOOGLE_ADS_POLL_MINUTES` (default 10) the API asks each account for submissions since its last
   read, with a day of overlap so nothing falls in between (one read lock, so several API instances never
   read twice). Each submission is queued with source `google` and its submission id, so a lead read twice
   is stored once.
2. Ids and names (campaign, ad group, ad, form) go in the queue payload. The answers contain contact
   details, so they are kept **encrypted** (`dataEnc`) and deleted as soon as the lead is in the CRM.
3. The worker decrypts the answers and calls `ingestLead()`, like every other source: duplicates merge
   (a person who filled a Meta form and a Google form for the same brand is one lead), retries with
   back-off on problems. `npm run google -- status` says what came in and what is stuck.

**Brand**, first match wins: the form in `GOOGLE_FORM_BRANDS`, the campaign in `GOOGLE_CAMPAIGN_BRANDS`,
a brand named in the campaign name, then the form name, then the ad group name (whole words:
`SF_Springfit_Search` → springfit), then the account's default in `GOOGLE_ACCOUNT_BRANDS`. A lead with no
brand waits (`BRAND_NOT_MAPPED`, with the campaign and form named); add a rule, restart, then
`npm run google -- retry`.

**Access**: Google Ads API access belongs to a Google Cloud project (developer tokens were retired in
September 2026). The project has the Google Ads API enabled, an OAuth consent screen (Internal) with only
the Google Ads scope, and a "Desktop app" OAuth client; its access level (Explorer: 2,880 operations a day
on real accounts, plenty for one read per account every few minutes) is requested on the project's Google
Ads API page. The CRM signs in once as someone with access to the accounts; the refresh token is stored
**encrypted** in the database (`GoogleAdsConnection`), never in files or logs. Google's only Ads scope
allows changes too; the CRM only ever runs read queries.

**Setup** (once):

1. Set `GOOGLE_ADS_CLIENT_ID`, `GOOGLE_ADS_CLIENT_SECRET` and `GOOGLE_ADS_CUSTOMER_IDS`, restart the API.
2. `npm run google -- connect`: open the printed link, sign in, click **Allow**. On the server (over
   SSH), the browser then shows a `127.0.0.1` page that "can't be reached": copy its full address and
   paste it into the terminal (or run `npm run google -- connect --code "<address>"`).
3. `npm run google -- check`: shows the accounts, and **reads the last 30 days of leads without saving
   anything**: how many per campaign and form, which questions they answer, and the brand each would get.
4. Optional: `npm run google -- sync --since 2026-11-01 --history` brings in older leads as History.

`npm run google -- disconnect` revokes the sign-in. If the sign-in stops working (revoked, password
changed), reads stop and `check` shows why: run `connect` again; nothing is lost (the next read goes back
to where it stopped).

**Webhook (optional)**: a form can also deliver to `POST /api/v1/webhooks/google/<brand>` with the
`GOOGLE_WEBHOOK_KEY` as its **Key** (Google Ads → lead form → Lead delivery options → Webhook integration).
Leads that arrive both ways are stored once only if Google uses the same lead id for both, so pick one way
per form. Test data ("Send test data") is recognised and not added to the CRM.

### Lead sources: website forms (Shopify)

Each brand website loads one script that sends a copy of every enquiry form (any form with a
phone number) to `POST /api/v1/webhooks/website`. The form itself keeps working as before.

1. Set `WEBSITE_ORIGIN_BRANDS` (website address → brand), e.g.
   `springfit.com=springfit,sertaindia.com=serta,springfit-2.myshopify.com=springfit`.
   `www.` is ignored. Calls from any other website are refused (403).
2. In each Shopify store: **Online Store → Themes → … → Edit code → layout/theme.liquid**, add
   just before `</body>`:

   ```html
   <script src="https://crm.vfigroup.org/website/lead-capture.js" defer></script>
   ```

The script lives in `frontend/public/website/lead-capture.js`. It skips search, cart, account,
review, dealer/partner and spin-the-wheel forms, keeps the first ad tags (utm_*, gclid, fbclid)
for 30 days, and sends with `navigator.sendBeacon`. The API checks the website (Origin/Referer),
rate-limits per address, requires a phone number, and queues the answers encrypted; the worker
adds the lead (source **Website**), merging duplicates as usual. Nothing in the call is secret,
since it comes from visitors' browsers.

### Lead sources: phone calls (MyOperator)

Every **incoming** call to a brand's MyOperator number becomes a lead (source **IVR**): answered,
missed or voicemail. A repeat call from the same number is merged into that caller's open lead.
Outgoing calls, automated campaigns (OBD) and OTP calls are ignored.

1. For each MyOperator account, make a random key and add it to `MYOPERATOR_WEBHOOK_KEYS`
   (`brand=key`, comma-separated; two accounts may share a brand):
   `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`
2. In that account: **APIs & Webhook → Webhooks v2 → Create webhook**
   - URL: `https://crm.vfigroup.org/api/v1/webhooks/myoperator`
   - Event: **Call Summary** only (it has the agent and department)
   - Authentication: **API Key**, in **Header**, name `x-crm-key`, value: the account's key

3. **Recordings (optional):** in the same account, **APIs & Webhook → Developer API → Calling
   APIs → Manage → Generate credentials**, and add its Calling API token to
   `MYOPERATOR_API_TOKENS` (`brand=token`, comma-separated; list a brand twice for two accounts).

The lead shows the call status, time, talk time, who answered, the department, the number
called, the caller's location and any call notes. With a token set, answered calls and voicemail
get a play button (IVR desk and the lead's call history). The audio stays at MyOperator: the CRM
asks for a short-lived link when someone presses play and streams it, so the token and the link
never reach the browser, and only people who can open the lead can listen. MyOperator retries failed deliveries for 24
hours; a redelivered call is stored once (by call id).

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

### Leads

Every `/leads` route needs `lead.view`; results are limited to the caller's scope.

| Method | Endpoint                  | Extra permission                         | Body / query                                                                          |
| ------ | ------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------- |
| GET    | `/leads/config`           | –                                        | Sources, brands, statuses, views, limits                                              |
| GET    | `/leads`                  | –                                        | `page, limit, view, search, source, brand, status, ownerId, teamId, from, to, sort`   |
| GET    | `/leads/summary`          | –                                        | Count per view, waiting count and oldest waiting                                      |
| GET    | `/leads/updates`          | –                                        | `since` (the `serverTime` from the last list): leads that arrived since then          |
| GET    | `/leads/:id`              | –                                        | Details (form answers, campaign)                                                      |
| GET    | `/leads/:id/activity`     | –                                        | Timeline: `page, limit`                                                               |
| POST   | `/leads`                  | `lead.create`                            | `name, phone, brand, email?, interest?, city?, pincode?, note?` → `{ outcome, lead }` |
| POST   | `/leads/:id/notes`        | `lead.update`                            | `text`                                                                                |
| GET    | `/leads/assignees`        | `lead.assign`                            | `search?, teamId?`: people (with open-lead counts) and teams you can assign to        |
| POST   | `/leads/assign`           | `lead.assign`                            | `leadIds[≤100]` and one of `assigneeId`, `teamId`, `distributeTo[]`                   |
| POST   | `/leads/:id/reveal-phone` | `lead.phone.reveal` or `lead.phone.view` | Returns `{ phone, dial, remaining }`; 429 `REVEAL_LIMIT_REACHED` past the daily limit |
| POST   | `/leads/export`           | `lead.export`                            | `reason, filters` (same as the list, plus `leadIds`) → CSV download                   |

`view` is one of `all`, `mine`, `unassigned`, `new`, `reenquired` (active leads only) or `history`; a
search in `all` also finds History leads. Counts above 10,000 come back as 10,000 with `totalIsCapped: true`.

Lead source webhooks (no login; each checks its own signature or key): `GET|POST /webhooks/meta`,
`POST /webhooks/google/<brand>`.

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

- `NODE_ENV=production`, a strong `JWT_ACCESS_SECRET` and `LEAD_DATA_KEY` (the app refuses to start without
  them). Keep `LEAD_DATA_KEY` in a secrets manager with a backup: without it, stored lead phone
  numbers and emails can't be read. SMTP is optional; without it the "forgot password" email is
  skipped. See `deploy/README.md`.
- Serve over HTTPS. Set `TRUST_PROXY` to the number of proxies in front of the app (usually `1`).
- Frontend and API on different domains? Set `COOKIE_SAME_SITE=none`.
- Running more than one instance? Move rate limiting to a shared store (Redis); see
  `src/middlewares/rate-limiter.js`. Role edits reach other instances within 60 seconds.
