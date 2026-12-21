# Help: FAQs, help bot, feedback and the welcome email

How staff get help in the CRM, and how the Developer hears from them.

- **Help** (sidebar → Support → Help, `/help`): for everyone who is signed in.
- **Developer → Feedback** (`feedback.manage`) and **Developer → Welcome email** (`welcome.send`):
  both are `DEVELOPER_PERMISSIONS`, so only the Developer role has them.

Read this before changing the module, and update it (including "Changes") in the same commit.

## The Help page (`frontend/src/pages/help/HelpPage.jsx`)

- **Questions and answers.** Searchable and grouped (Leads, WhatsApp, Phone calls, Field visits,
  Tickets and customers, Your account, Orbi and Messages, Getting help). Each person only sees the
  questions for the parts of the CRM they can use.
- **Ask the help bot.** Orbi in help mode (`POST /orbi/ask` with `mode: 'help'`): it can only read the
  FAQs and the help guide, never lead data. It stays on for everyone, even for roles where Orbi is
  switched off. Each answer has "Did this help? 👍 👎". When the bot can't help (`needPerson`) or the
  person presses 👎, a **Message {name} (developer)** button shows.
- **Message the developer.** Always on the page (header and the "Still stuck?" card). It opens the
  person's direct chat with the help contact in Messages (`/messages/:id`).
- **Send feedback.** Type (Suggestion, Improvement, Problem, Other), a short title, details, the page
  it's about, and an optional screenshot (PNG, JPEG or WebP, up to 5 MB; choose a file or paste one).
  At most 20 a day per person. `/help?tab=feedback&from=<page>` jumps to the form with the page
  filled in.
- **My feedback.** What the person sent, with its status and the developer's reply.

## The FAQ file (`backend/src/modules/help/help-faq.md`)

- `# key | Title` starts a group; `## Question | permissions` starts a question. Permissions are
  optional and comma-separated; one match is enough. The answer follows in plain words.
- Use button names exactly as they appear on screen. **When a screen changes, update its answer here**
  (and the matching section of `backend/src/modules/orbi/orbi-help.md`).
- `help-content.js` reads it once: `faqFor(actor)` for the page, `searchFaq(actor, query)` for the
  bots (Orbi's `help_faq` tool).

## The help contact

The person "Message the developer" opens a chat with, and who is named in the welcome email. Chosen
at the top of **Developer → Feedback** (`HelpSettings`, key `help`). If nobody is chosen, or the
chosen person is no longer active, it is the first active user whose role has `feedback.manage`.

## Feedback inbox (Developer → Feedback, `FeedbackInboxPage.jsx`)

- Every item, newest first, with status chips (counts) and a type filter.
- Status: **New → Seen → Planned → Done / Not now**, plus a reply the sender sees under My feedback.
- The sidebar shows how many are New (`feedbackNew` in the nav counts).
- **Emails:** every new item notifies everyone with `feedback.manage` except the sender
  (`feedback_new`). That is an in-app notification and an email with the person, role, team, page,
  type, title and details, and an "Open the feedback" button.
- The sender gets an in-app notification (`feedback_updated`, no email) when the reply changes or
  the status moves to Planned, Done or Not now.
- **Screenshots** are checked by their first bytes (not the file name), can be added once by the
  sender within 15 minutes of sending, are stored as `feedback/<year>/<month>/<uuid>.<ext>`, and open
  through a short-lived link for the sender or a feedback manager.

## Welcome email (Developer → Welcome email, `WelcomeEmailPage.jsx`)

- **Made for each person** from their role's permissions (`welcome-content.js`,
  `welcomeGuideTemplate` in `email.templates.js`): hello, their role and team, how to sign in
  (password or email code), "What you can do" with only the sections they can use (Your leads,
  WhatsApp, IVR desk, Your team, Field visits, Visits and dealers, Service tickets, Customers and
  warranties, Users and roles, Messages, Orbi), and "Getting help" (the Help page and the help
  contact). Orbi is left out for roles where it is off.
- **The page:** counts (active staff, already sent, still to send, no usable email), **Send me a
  test**, **Send to N people** (with "Send again to people who already had it"), and a preview as any
  role.
- **Sending** runs in the background on the server, about 5 a second (`welcomeTiming.gapMs`), and
  the page shows progress. Each person gets it once (`welcomeGuideSentAt`) unless "again" is ticked.
  Only active users with a real address get it (`canReceiveEmail` skips `.test`, `.local`,
  `.example` and similar).
- **Fresh start** has "Also send everyone the welcome email" (ticked by default), which starts the
  same send (`docs/leads.md`).
- **New accounts:** the "your account is ready" email also lists "What you can do" for their role.

## API (`/help`, `help.routes.js`)

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/help/faq` | everyone | Groups with the questions this person may see. |
| GET | `/help/contact` | everyone | `{ contact: { id, name } \| null }` |
| PATCH | `/help/contact` | `feedback.manage` | `{ userId }` (an active person) |
| POST | `/help/feedback` | everyone | `{ type, title, details, page? }` |
| POST | `/help/feedback/:id/screenshot` | the sender | Raw image body, 5 MB. |
| GET | `/help/feedback/:id/screenshot` | sender or `feedback.manage` | `{ url, expiresAt }` |
| GET | `/help/feedback/mine` | everyone | The person's own items. |
| GET | `/help/feedback` | `feedback.manage` | `?status&type&page&limit`, with counts by status. |
| GET | `/help/feedback/count` | `feedback.manage` | New items. |
| PATCH | `/help/feedback/:id` | `feedback.manage` | `{ status?, reply? }` |
| GET | `/help/welcome` | `welcome.send` | Counts, job progress and roles. |
| GET | `/help/welcome/preview` | `welcome.send` | `?roleId` → `{ subject, html, sections }` |
| POST | `/help/welcome/test` | `welcome.send` | Sends the guide to the person asking. |
| POST | `/help/welcome/send` | `welcome.send` | `{ again? }`; starts the background send. |

## Code

- `backend/src/modules/help/`: `help.routes.js`, `help.service.js` (FAQ, contact, feedback),
  `help.model.js` (`Feedback`, `HelpSettings`, types, statuses, limits), `help-content.js`,
  `help-faq.md`, `welcome.service.js`, `welcome-content.js`.
- `backend/src/services/email/`: `welcomeGuideTemplate`, `sendWelcomeGuide`; `sendWelcome` takes
  `sections`.
- `notification.model.js` / `notification.email.js`: `feedback_new`, `feedback_updated`;
  `payload.email.lines` for longer email text.
- Frontend: `api/help.js`, `pages/help/*`, `pages/developer/FeedbackInboxPage.jsx`,
  `pages/developer/WelcomeEmailPage.jsx`, the Support section in `constants/navigation.js`.

## Tests

`backend/tests/help.test.js`: FAQs filtered by permission; the help contact; feedback (email to the
Developer, not to the sender; screenshot rules; the inbox; replies and notifications); input checks;
the welcome preview per role and the test email; Fresh start sends to everyone once and skips fake
addresses.

## Changes

- **2026-12-21**: First version. Help page (FAQs, help bot, Message the developer, feedback with
  screenshots, My feedback), Developer → Feedback (inbox, statuses, replies, help contact, an email
  per item), Developer → Welcome email (per-role guide, preview, test, send to everyone, also from
  Fresh start).
