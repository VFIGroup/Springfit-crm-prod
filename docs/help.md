# Help: FAQs, What's new, help bot, tour, feedback and the welcome email

How staff get help in the CRM, and how the Developer hears from them.

- **Help** (sidebar → Support → Help, `/help`): for everyone who is signed in.
- **Developer → Feedback** and **Developer → Help content** (`feedback.manage`), and **Developer →
  Welcome email** (`welcome.send`): both are `DEVELOPER_PERMISSIONS`, so only the Developer role has
  them.

Read this before changing the module, and update it (including "Changes") in the same commit.

## The Help page (`frontend/src/pages/help/HelpPage.jsx`)

- **Questions and answers.** Searchable and grouped (Leads, WhatsApp, Phone calls, Field visits,
  Tickets and customers, Your account, Orbi and Messages, Getting help). Each person only sees the
  questions for the parts of the CRM they can use.
- **What's new.** The latest notes this person may see (3, then "Show all"). Notes newer than their
  last visit (or than their account) have a "New" tag, and Help in the sidebar shows "N new"
  (`whatsNew` in the nav counts). Opening Help clears the count (`whatsNewSeenAt`).
- **Ask the help bot.** Orbi in help mode (`POST /orbi/ask` with `mode: 'help'`): it can only read the
  FAQs and the help guide, never lead data. It stays on for everyone, even for roles where Orbi is
  switched off. Each answer has "Did this help? 👍 👎", saved on the run (`helpBot.rating`). When the
  bot can't help (`needPerson`) or the person presses 👎, a **Message {name} (developer)** button
  and **Send this question to the developer** show. Question text is kept only when they press that
  (`HelpQuestion`, at most 20 a day); otherwise only counts are stored.
- **Take the tour** opens the first-login tour again.
- **Message the developer.** Always on the page (header and the "Still stuck?" card). It opens the
  person's direct chat with the help contact in Messages (`/messages/:id`).
- **Send feedback.** Type (Suggestion, Improvement, Problem, Other), a short title, details, the page
  it's about, and an optional screenshot (PNG, JPEG or WebP, up to 5 MB; choose a file or paste one).
  At most 20 a day per person. `/help?tab=feedback&from=<page>` jumps to the form with the page
  filled in.
- **My feedback.** What the person sent, with its status and the developer's reply.

## FAQs and What's new: the database, with the files as the starting set

- Both live in the database (`HelpFaq`, `WhatsNew` in `help-content.model.js`) and the Developer edits
  them in **Developer → Help content**.
- **The files** `backend/src/modules/help/help-faq.md` and `whats-new.md` are the starting set. When the
  server first reads the FAQs (`help-content.js`), anything in a file that the database doesn't have
  yet (by key) is added. Existing items are never changed from the file, and items are never deleted
  (only hidden), so nothing comes back.
  - FAQ key: `<group>:<question slug>`. Note key: `<date>:<title slug>`. Items added in the app get
    `app:<uuid>`.
  - So: **a new question or note in a file reaches the live CRM with the next deploy**; changing one
    that is already there means editing it in the app (or adding the corrected text as a new item).
- `help-faq.md`: `# key | Title` starts a group (the groups are fixed by the file); `## Question |
  permissions` starts a question. Permissions are optional and comma-separated; one match is enough.
- `whats-new.md`: `## YYYY-MM-DD | Title | permissions`, newest first. It shows at noon India time that
  day. **For each release staff will notice, add a short note here** (plain words, button names as on
  screen) so it shows on Help after the deploy.
- Use button names exactly as they appear on screen, and keep the matching section of
  `backend/src/modules/orbi/orbi-help.md` in step.
- Reads are cached for 30 seconds (`resetHelpContentCache()` after an edit): `faqFor(actor)` for the
  page, `searchFaq(actor, query)` for the bots (Orbi's `help_faq` tool), `whatsNewFor(actor, …)`.

## Developer → Help content (`HelpContentPage.jsx`)

- **Questions and answers:** search, **Add a question**, Edit (group, question, answer, who sees it),
  Hide / Show, and move up or down within the group. "Who sees it" offers ready-made groups (Everyone,
  People who work leads, Field staff, Service team, Admins…); an item with another set of permissions
  shows as "Custom" and keeps it. Unknown permissions are refused.
- **What's new:** **Post a note** (goes out now), Edit, Hide / Show.
- **Help bot:** counts for 7, 30 or 90 days from the help-bot runs (questions asked, couldn't help,
  👍, 👎, sent to you), and the questions people sent, with who asked, why (couldn't help / not
  helpful) and the bot's answer. **Add to FAQ** opens the question form filled in and marks it "Added
  to FAQ" once saved; **Dismiss** / **Back to new**. The sidebar shows how many are New
  (`helpQuestionsNew`).

## First-login tour (`frontend/src/components/tour/`)

- Four tips, shown once after someone's first sign-in, until they finish or skip it (`tourDoneAt` on
  the user, `POST /help/tour/done`), so it doesn't come back on another device. Help → **Take the
  tour** opens it again.
- The tips (`tourSteps.js`): two for their work (Leads, WhatsApp, IVR desk, My day, Visits, Tickets,
  by permission), then Orbi when it's on for them, then more of their work or Messages, and last
  "Help is always here". Each has a link to its page. **Update the text when a screen changes.**
- Everyone who already has an account sees it once after this ships.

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

## Developer → Emails (`EmailsPage.jsx`, `/developer/emails`)

Two tabs, both `welcome.send` (Developer only). The old `/developer/welcome-email` address redirects
to the Welcome email tab.

### Announcements (`AnnouncementsPanel.jsx`, `announcement.service.js`)

- An email about an important update or a rollout: subject, message (a blank line starts a
  paragraph, lines starting "- " become a list, `**bold**`; everything is escaped), an optional
  button (a CRM page like `/leads`, or an `https://` address; anything else is `BAD_LINK`).
- **Who gets it:** everyone, or chosen roles. Only active users with a real address
  (`canReceiveEmail`). The preview (`announcementTemplate`) shows the email and how many get it.
- **Send me a test** goes to the person writing it. **Send** runs in the background, about 5 a
  second (`announcementTiming.gapMs`), one announcement at a time (`ANNOUNCEMENT_RUNNING`); each is
  saved (`Announcement` model) with its audience and sent / failed counts, listed under **Sent**. A
  send cut short by a restart shows as Stopped.
- **"Also put it on What's new"** creates a What's new note for everyone (only when sending to
  everyone, `WHATS_NEW_EVERYONE`).

### Welcome email (`WelcomeEmailPage.jsx`)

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
| GET | `/help/whats-new` | everyone | `{ items: [{ id, title, body, publishedAt, isNew }], unseen }` |
| POST | `/help/whats-new/seen` | everyone | Clears the "new" count. |
| POST | `/help/tour/done` | everyone | The tour won't open by itself again. |
| POST | `/help/bot/rating` | everyone | `{ runId, value: 'up' \| 'down' \| null }`, own answers from the last day. |
| POST | `/help/bot/questions` | everyone | `{ runId?, question, answer? }`, 20 a day. |
| GET | `/help/manage/faq` | `feedback.manage` | Every FAQ (hidden ones too) and the groups. |
| POST | `/help/manage/faq` | `feedback.manage` | `{ group, question, answer, permissions }` |
| PATCH | `/help/manage/faq/:id` | `feedback.manage` | `{ group?, question?, answer?, permissions?, hidden? }` |
| POST | `/help/manage/faq/:id/move` | `feedback.manage` | `{ direction: 'up' \| 'down' }` |
| GET / POST | `/help/manage/whats-new` | `feedback.manage` | List; post `{ title, body, permissions }`. |
| PATCH | `/help/manage/whats-new/:id` | `feedback.manage` | `{ title?, body?, permissions?, hidden? }` |
| GET | `/help/manage/bot` | `feedback.manage` | `?days` → `{ asked, couldntHelp, up, down, shared, waiting, costUsd }` |
| GET | `/help/manage/questions` | `feedback.manage` | `?status&page&limit`, with counts by status. |
| GET | `/help/manage/questions/count` | `feedback.manage` | New questions. |
| PATCH | `/help/manage/questions/:id` | `feedback.manage` | `{ status: new \| added \| dismissed }` |
| GET | `/help/welcome` | `welcome.send` | Counts, job progress and roles. |
| GET | `/help/welcome/preview` | `welcome.send` | `?roleId` → `{ subject, html, sections }` |
| POST | `/help/welcome/test` | `welcome.send` | Sends the guide to the person asking. |
| POST | `/help/welcome/send` | `welcome.send` | `{ again? }`; starts the background send. |
| GET | `/help/announcements` | `welcome.send` | Sent announcements (last 50), roles, `emailOn`, `sending`. |
| POST | `/help/announcements/preview` | `welcome.send` | `{ subject, body, buttonLabel?, buttonUrl?, roleIds? }` → `{ subject, html, recipients }` |
| POST | `/help/announcements/test` | `welcome.send` | Same body; sends it to the person asking. |
| POST | `/help/announcements` | `welcome.send` | Same body plus `whatsNew?`; starts the background send (201). |

## Code

- `backend/src/modules/help/`: `help.routes.js`, `help.service.js` (FAQ, What's new, tour, contact,
  feedback, the bot's 👍 / 👎 and shared questions), `help.model.js` (`Feedback`, `HelpSettings`),
  `help-content.model.js` (`HelpFaq`, `WhatsNew`, `HelpQuestion`), `help-content.js` (files →
  database, reading), `help-editor.service.js` (Help content), `help-faq.md`, `whats-new.md`,
  `welcome.service.js`, `welcome-content.js`.
- `WhatsAppAiRun.helpBot` (`{ needPerson, rating }`) on help-mode Orbi runs (`orbi.service.js`).
- `backend/src/services/email/`: `welcomeGuideTemplate`, `sendWelcomeGuide`; `sendWelcome` takes
  `sections`.
- `notification.model.js` / `notification.email.js`: `feedback_new`, `feedback_updated`;
  `payload.email.lines` for longer email text.
- Frontend: `api/help.js`, `pages/help/*`, `pages/developer/FeedbackInboxPage.jsx`,
  `pages/developer/HelpContentPage.jsx`, `pages/developer/WelcomeEmailPage.jsx`,
  `components/tour/*` (mounted in `AppLayout`), the Support section in `constants/navigation.js`.

## Tests

`backend/tests/help.test.js`: FAQs filtered by permission; the help contact; feedback (email to the
Developer, not to the sender; screenshot rules; the inbox; replies and notifications); input checks;
the welcome preview per role and the test email; Fresh start sends to everyone once and skips fake
addresses.

`backend/tests/help-content.test.js`: the files land in the database; only the Developer edits; add,
edit, hide and move FAQs (the page and bot follow, permissions checked, hidden file items don't come
back); What's new counts, "seen", per-permission notes and hiding; the tour flag; the help bot's
counts, 👍 / 👎 on your own answers only, shared questions and their statuses, and no question text on
the runs.

## Changes

- **2026-12-21**: First version. Help page (FAQs, help bot, Message the developer, feedback with
  screenshots, My feedback), Developer → Feedback (inbox, statuses, replies, help contact, an email
  per item), Developer → Welcome email (per-role guide, preview, test, send to everyone, also from
  Fresh start).
- **2026-12-21**: FAQs and What's new move into the database, edited in Developer → Help content
  (the files are the starting set); What's new on Help with a "new" count in the sidebar; the
  first-login tour (Take the tour on Help); help-bot numbers, 👍 / 👎 saved, and "Send this question to
  the developer" with Add to FAQ.
- **2026-12-21**: Developer → Welcome email becomes **Developer → Emails**, with Announcements
  (emails about updates and rollouts to everyone or chosen roles, preview, test, history, optional
  What's new note) next to the welcome email.
