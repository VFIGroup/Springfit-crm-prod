# Sign-in and activity logs

How people sign in (password or a code sent by email), and **Admin → Activity logs**: who did what,
when and from where, for everyone or one person, plus every device that is signed in right now.

## Who uses it

- **Everyone** signs in on `/login` with their password, or with a 6-digit code sent to their email.
- **Admins** (`audit.view`: Super Admin and Admin / CRM Manager by default) read Activity logs.
- **Signing someone out** also needs `user.manage`, and the same rule as editing a user: not
  yourself, and not someone with more access than you.
- **The Developer** switches "Sign in with an email code" on or off in Developer → Integrations →
  Email (Integrations is Developer only).

## Sign in with an email code

1. On the login screen, **Sign in with an email code** asks for the email.
2. `POST /auth/login/code` answers the same way straight away whether or not the email has an
   account, and sends the code in the background. Only active accounts with an address that can
   receive mail get one (placeholder domains such as `.test` and `.local` never do).
3. `POST /auth/login/code/verify` with `{ email, code, remember }` signs in.
   - A code works **once**, for **10 minutes**. A new code replaces the old one, and asking again
     within 30 seconds sends nothing new.
   - **Five wrong tries** and the code is gone.
   - A wrong code, an expired code and an unknown email all get the same message
     (`INVALID_LOGIN_CODE`), so the screen can't be used to find out who has an account.
   - A deactivated account gets `ACCOUNT_DISABLED`, but only after a correct code.
4. The 6 digits are only stored as a hash, in `onetimetokens` (`type: login_code`), like the
   password-change code.

**Where the switch lives.** `SecuritySettings.emailSignIn` (default on) holds the switch. It is
offered only while email works, which outside production means always: there, emails are printed to
the server log.

**Temporary passwords.** Someone on a temporary password who signs in with a code has already proved
who they are, and may not know the temporary password. The "Set your password" page then skips the
current password. The server allows this only for that session (`Session.method: email_code`) and
only while `mustChangePassword` is set.

**How the device signed in.** Sessions remember it (`method: password | email_code`). The session
payload returns it as `signedInWith`, and Activity logs show it.

**Rate limits.**
- Asking for a code: 5 per 15 minutes per email address, because the office shares one IP, and 60
  an hour per IP.
- Checking a code: shares the failed-login limit (10 failures per 5 minutes per email address, and
  500 per 15 minutes per IP).

The old "Sign in with mobile OTP (Coming soon)" button is gone.

## Forgot password with an emailed code

On `/forgot-password` (the login screen's "Forgot password?"):

1. The person enters their work email. `POST /auth/forgot-password/code` answers the same way
   straight away whether or not the email has an account, and sends a 6-digit code in the background
   (active accounts with an address that can receive mail only).
2. They enter the **code and a new password** on the same page. `POST /auth/reset-password/code` with
   `{ email, code, password }` saves it.
   - A code works **once**, for **10 minutes**. A new code replaces the old one, and asking again
     within 30 seconds sends nothing new.
   - **Five wrong tries** and the code is gone.
   - A wrong code, an expired code, someone else's code, an unknown email and a deactivated account
     all get the same message (`INVALID_RESET_CODE`).
   - The new password is checked **before** the code is used, so a weak one doesn't waste the code.
3. On success the password is saved, **every device is signed out**, any other reset link or code
   still waiting stops working, the person gets a "password changed" email, and the activity log
   records `auth.password_reset` with `{ via: 'code' }`.

The code is stored only as a hash in `onetimetokens` (`type: password_reset_code`). It is offered only
while email works (`GET /auth/options` → `passwordResetByEmail`; outside production emails are printed
to the server log). When email is off, the page tells people to ask an admin, as before.

**Rate limits.** Asking for a code: 5 per 15 minutes per email address and 60 an hour per IP.
Using a code: 20 attempts per 15 minutes per email address.

**Reset links still work.** `POST /auth/forgot-password` and `POST /auth/reset-password` (the emailed
link) remain: the welcome email's "Set your password" link uses them. The login screen no longer
offers the link by email.

## What gets recorded

The audit log (`auditlogs`) gains these actions:

| Action | When | Actor | Changes |
| --- | --- | --- | --- |
| `auth.login` | Signed in | The person | `{ method, remember }` |
| `auth.login_failed` | Wrong password or code, unknown email, deactivated account | none | `{ method, reason, email? }` |
| `auth.login_code_sent` | A sign-in code was emailed | none | |
| `auth.password_reset_code_sent` | A "forgot password" code was emailed | none | |
| `auth.password_reset` | A password was reset by email | The person | `{ via: 'code' }` for the code flow |
| `auth.logout` | Signed out on a device | The person | |
| `auth.session_revoke` | An admin signed someone out | The admin | `{ all, device?, ip?, devices? }` |
| `audit.export` | Activity logs downloaded | The admin | `{ rowCount, truncated, filters }` |

**Failed sign-ins.** `reason` is one of:
- `wrong_password`
- `unknown_email`
- `wrong_code`
- `expired_code`
- `account_disabled`

The typed email is stored only when it matches nobody, and then masked (`so•••@example.com`).

**Never stored:** passwords and codes are never written to the log.

## Activity logs (Admin → Activity logs)

One feed, newest first, built from four records:

| Record | What it adds |
| --- | --- |
| Audit log | Sign-ins, passwords, users, roles, teams, exports, contact reveals, settings, integrations |
| Lead timelines (`leadactivities`) | Calls, notes, status changes, assignments, transfers |
| Service timeline (`serviceevents`) | Customers, warranties, tickets, inspection visits |
| Field visits (`visits`) | Check-in and check-out at a shop or a customer's home (with map link) |

**Page parts**

- **Filters** are kept in the URL, so a link can be shared:
  - person;
  - kind of activity (Sign-ins and passwords, Users, roles and teams, Data access and exports,
    Leads, Customer service, Field visits, Integrations and settings);
  - action;
  - period (Today, Yesterday, 7, 30 or 90 days, all time, or chosen dates);
  - IP address.
- **Tiles:** all activity, people active, sign-ins, failed sign-ins, exports and reveals, and visit
  check-ins. Clicking a tile filters the feed to it.
- **Side panel:**
  - the most active people;
  - failed sign-ins by IP (click one to see them);
  - activity by kind.
- **Person view** (pick a person, or click a name in the feed):
  - account, last sign-in (method, device and IP);
  - failed sign-ins in the last 7 days;
  - every device they're signed in on, with **Sign out** for each device and **Sign out
    everywhere**.
- **Entry details:** click an entry to see what changed (from → to), the full device, the IP, the
  action key and a link to the record.
- **Signed-in devices** tab:
  - every live session, grouped by person, with search;
  - "online now" (used in the last 30 minutes) and the sign-in method;
  - sign-out buttons.
- **Download CSV:** the filtered feed, up to 5,000 rows. The download itself is logged.
- The Users drawer links to a person's full activity.

**Signing someone out** deletes the session and raises the person's `tokenVersion`, so that device
loses access straight away. Their other devices quietly get a new access token on their next request.
It doesn't change the password; to lock someone out, deactivate them in Users.

**Paging.** The feed pages with a cursor (`<ms>_<id>` of the last entry), because entries come from
several collections. Each collection is read up to the cursor, merged by time, then cut to one page.
`total` is counted only for the first page.

**Indexes added:**
- `auditlogs { ip, createdAt }`;
- `leadactivities { createdAt }`;
- `serviceevents { at }` and `{ actor, at }`;
- `visits { checkIn.at }` and `{ assignedTo, checkIn.at }`;
- `sessions { lastUsedAt }`.

## API

| Method | Path | Who | What |
| --- | --- | --- | --- |
| POST | `/auth/login/code` | Public | Email a sign-in code `{ email }` |
| POST | `/auth/login/code/verify` | Public | Sign in `{ email, code, remember }` |
| POST | `/auth/forgot-password/code` | Public | Email a password reset code `{ email }` |
| POST | `/auth/reset-password/code` | Public | Choose a new password `{ email, code, password }` |
| GET | `/auth/options` | Public | Adds `emailSignIn` |
| PATCH | `/integrations/email/security` | Developer | `{ emailSignIn?, passwordChangeCode? }` |
| GET | `/activity/catalog` | audit.view | Kinds and actions for the filters |
| GET | `/activity` | audit.view | Feed: `userId, category, action, ip, from, to, limit, cursor` |
| GET | `/activity/summary` | audit.view | Tiles and side panel: `userId, from, to` |
| GET | `/activity/people` | audit.view | Everyone, for the person picker |
| GET | `/activity/people/:userId` | audit.view | One person: account, devices, last sign-in |
| GET | `/activity/sessions` | audit.view | Every signed-in device |
| DELETE | `/activity/sessions/:sessionId` | audit.view + user.manage | Sign one device out |
| POST | `/activity/people/:userId/sign-out` | audit.view + user.manage | Sign out everywhere |
| POST | `/activity/export` | audit.view | CSV of the filtered feed (5 an hour) |

## Code

- **Backend sign-in:** `backend/src/modules/auth/` (`auth.service.js`: `requestLoginCode`,
  `loginWithCode`, `requestPasswordResetCode`, `resetPasswordWithCode`; sessions remember `method`).
- **Backend activity:** `backend/src/modules/audit/activity.*` (catalog, service, routes);
  `backend/src/utils/user-agent.js` turns user-agents into "Chrome on Windows".
- **Frontend sign-in:** `frontend/src/pages/LoginPage.jsx`; "Forgot password" is
  `frontend/src/pages/ForgotPasswordPage.jsx` (email, then code and new password).
- **Frontend activity:** `frontend/src/pages/admin/activity/` (page, feed, summary, person panel,
  sessions) and `frontend/src/api/activity.js`.

## Tests

`backend/tests/activity.test.js`:

- **Code sign-in:**
  - works once and keeps the method after refresh;
  - unknown and deactivated emails get the same answer and no email;
  - five wrong tries end the code;
  - a temporary password can be replaced without knowing it;
  - the switch turns it off;
  - sign-ins, failures and sign-outs are logged without passwords.
- **Activity logs:**
  - need `audit.view`;
  - one person's log merges all four records in order, and the cursor pages without gaps;
  - kind and action filters work;
  - summary counts are right;
  - device naming is right;
  - signing one device or all devices out works and is logged;
  - you can't sign out yourself or someone with more access;
  - the CSV download works and is logged.

## Who manages users

- **Admin** has Users (`user.view`, `user.manage`) since 2026-12-21 (one-time grant
  `grant-2026-12-admin-users`): add staff, edit them, reset passwords, deactivate. Not roles
  (`role.manage`) or teams and regions (`org.manage`).
- Nobody can give a role with more access than their own (`canGrantRole`), or manage someone who has
  one.
- **The Developer role is the Developer's alone:** only a Developer can give it, take it away, or
  manage (edit, deactivate, reset) someone who has it. This holds even for someone with every
  permission (`canGrantRole` in `utils/access-control.js`; the screens hide it via `canGrant` in
  `AuthProvider.jsx`).

## Changes

- **2026-12-27**: A restart waits for account emails being sent, and closes live streams cleanly;
  see "What happens during a restart" in `deploy/README.md` (`fix/graceful-shutdown`, not deployed).
- **2026-12-26**: Several tabs.
  - Tabs take turns refreshing the sign-in (`navigator.locks` in `frontend/src/lib/api.js`). Before,
    tabs that reloaded together sent the same refresh token, which the server takes for theft, and
    everyone was signed out. The server's check is unchanged.
  - Live updates close when a page is left and reopen on Back (`useEventStream.js`). Before, pages the
    browser kept in memory held their connections, and the next page could hang.
- **2026-12-22**: Failed sign-ins are counted per email address (10 per 5 minutes), not per IP:
  the whole office shares one public IP, so 10 wrong passwords from anyone locked everyone out for
  15 minutes on the launch day. A roomy cap of 500 failed sign-ins per 15 minutes per IP stays.
  Reset and change password count per email or per signed-in person too.
- **2026-12-18**: "Forgot password" now emails a 6-digit code (then the code and a new password on
  the same page), instead of a link. Tests: `backend/tests/auth.test.js` → "Forgot password with an
  emailed code". Any successful email reset also cancels other reset links and codes still waiting.
- **2026-12-16**:
  - Sign in with an email code (replaces the "mobile OTP" placeholder).
  - Sign-ins, failed sign-ins and sign-outs are logged.
  - New Admin → Activity logs with a person view, signed-in devices, sign-out and CSV download.
- **2026-12-16**:
  - Activity logs has its own item under Admin in the sidebar.
  - On desktop the page fits the screen: only the activity list, the side panel and the devices
    list scroll.
  - The picked person shows at the top of the side panel.
  - Refresh and Download CSV sit next to the view switch.
- **2026-12-21**: The email switches moved with Integrations to Developer → Integrations →
  Email (Developer only).
- **2026-12-21**: Admin gets Users (add, edit, deactivate staff). Only a Developer can give or take
  the Developer role, or manage a Developer.
