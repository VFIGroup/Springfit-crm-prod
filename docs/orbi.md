# Orbi, the CRM helper

The round button at the bottom right of every page. It opens a window where anyone signed in can ask, by typing or by voice:

- **Data questions:** "how many leads came in today?", "Amore leads this week by day", "list my follow-ups". Orbi answers in a sentence or two and shows the number, a chart or a list, with an **Open in Leads** button that opens the same list on the Leads page.
- **People:** "who is in the Amore team?"
- **Messages:** "tell Neha the meeting moved to 4". Orbi shows an editable draft, which is sent only when the person presses **Send**.
- **How to use the CRM:** "how do I transfer a lead?", answered from a staff guide.
- **My day:** overdue and today's call-backs, fresh leads waiting, today's arrivals.

Read this before changing the module, and update it (including "Changes") in the same commit.

## Who uses it

Everyone who is signed in, unless the Developer switched Orbi off for their role (WhatsApp → AI assistant → Settings → "Who can use Orbi", stored as `orbiOffRoles`; new roles get Orbi). Then the button is hidden and `/orbi/ask` answers 403 `ORBI_ROLE_OFF`. The Help page's help bot (below) stays on for everyone. Each tool checks the person's own permissions and scope:

- **Lead tools** need `lead.view`, and go through `buildLeadFilter` (which starts with `leadScopeFilter`). A sales exec gets their own leads, a team lead their team's, and so on. People without lead access get no lead tools, and Orbi is told so.
- **People** (`find_people`, and recipients in `draft_message`) are the same colleagues Messages already lists to everyone: active users with name, team, role and job title. No phone numbers or emails.
- **Help topics** (`crm_help`, `help_faq`) are filtered by permission: each section of `orbi-help.md` and each question in `help/help-faq.md` names the permissions it needs, and an exec never gets the Users, Activity logs, AI settings or Fresh start sections ("That's for your admin").
- **Pages:** the trailing note lists only the pages this person can open (`backend/src/constants/pages.js`, a copy of the sidebar's permissions kept in step by `tests/orbi-privacy.test.js`).
- **Admin role names** (Super Admin, Admin, Developer) show as "Management" in `find_people` to people without `user.view`.
- **Settings** (Developer, `ai.manage`): WhatsApp → AI assistant → Settings → "Orbi, the CRM helper": a switch for everyone, and questions per person per day (default 200).

## Safety rules

- **Tools only preview changes.** Confirm assignment submits the displayed snapshot to the Leads API. A message is a `draft` block: the browser sends it with the normal Messages API (`POST /chat/conversations/direct`, then `/messages` with a `clientId`, so a retry never sends it twice), and only when the person clicks Send.
- **No contact details reach the AI or the screen.** Lead rows carry name, brand, status, owner and times only.
- **No conversation text is stored on the server.** The browser keeps the conversation in `localStorage` (`vfi.orbi.<userId>`, the last 30 messages; signing out removes every `vfi.orbi.*` key). The server records one `WhatsAppAiRun` per question with `kind: 'orbi'`: person, model, tokens, cost, tools used and errors. It does not record the question or the answer.
- **Numbers come from the database, not the AI.** Tools return `{ forModel, blocks }`. The blocks (stat, stats, chart, leads, people, draft, reassignment, link) go to the browser as they are, and the AI only writes a short sentence. The rules say "never invent numbers; use the tools".
- Text in tool results and earlier messages is treated as data (prompt-injection rule in the instructions).
- **Privacy rules in the instructions:** never talk about other staff members' work, numbers or accounts beyond what the tools returned; never about AI costs and credit, Activity logs, sign-ins and devices, passwords, roles and permissions or settings unless the note says the person has that permission; otherwise "That's for your admin."

## Cost (Claude Haiku 5.5)

- **Always `claude-haiku-5-5`** (`ORBI` in `constants/ai.js`), at `effort: 'low'`, with at most 1,000 output tokens and 4 tool rounds.
- **The instructions and tools are the same for everyone,** so they can be cached. Who is asking, their scope, the India date and time, and the page they are on go in a trailing `system` note.
- **Only the last 6 messages are sent** (`trimHistory`: starts with the user, roles alternate). Lists send at most 20 rows. The help guide is a tool, read only when needed.
- **Limits:** the daily limit counts that person's `orbi` runs since India midnight. There are also 12 questions a minute per person (in memory).
- A question costs about $0.0005 (₹0.04). Runs show on **Usage and credit** as "Orbi (CRM helper)" (brand "No brand (Orbi)") and count toward the estimated credit. The WhatsApp model comparison (`aiStats`) leaves them out.

## Tools (`backend/src/modules/orbi/orbi.tools.js`)

| Tool | What it does |
|---|---|
| `lead_report` | Counts leads for filters, optionally grouped by time (hours for one day, days up to 92, then months, all India time), source, brand, status, owner or team (top 12 + Others). Returns a stat, a chart and a link. |
| `list_leads` | Up to 20 leads (name, brand, status, owner, received, call-back) and a "See all N in Leads" link. |
| `my_day` | Overdue and later-today call-backs for the person's own leads, the "waiting" number from `getSummary`, today's arrivals in scope, and the next 8 call-backs. |
| `find_people` | Active colleagues by name, team name, or brand (that brand's teams), up to 30. |
| `draft_reassignment` | Requires lead.view and lead.assign. Preview up to 100 open, active leads received today in India and still owned by the named person in scope. The browser posts the IDs, expected owner, recipient and day to /leads/assign after a click. Changed leads are skipped individually. |
| `draft_message` | Finds one recipient (an exact name wins; if several match, a list to choose from and the AI asks). Returns a draft. Never sends. |
| `crm_help` | One or two sections of `orbi-help.md` that the person may see. |
| `help_faq` | Up to 4 matching questions and answers from the Help page's FAQs (database, edited in Developer → Help content), filtered by permission. |
| `this_lead` | Only when a lead is open on screen (`?lead=` or `?chat=`, sent as `leadId`) and the person can see it: status, owner, enquiry and the last 8 activities, with emails and phone numbers removed. For "summarise this lead" or "what should I say on the call". |

**Lead filters** are shared by the lead tools: `range` (today, yesterday, 7d, 30d, 90d, this_month, last_month, all), or `from`/`to` days; `brand`, `source`, `status` (lists); `view` (mine, unassigned, fresh, followups, future, reenquired); `owner` (a name or "me"); `team` (a name). A name that matches several people or teams comes back as a question.

**The "Open in Leads" link** uses the Leads page's own URL filters (`view`, `brand`, `source`, `status`, `owner`, `team`, `range`). Preset ranges keep their names. Other periods are sent as `fromISO~toISO`, so the page shows exactly the leads that were counted. Like the Leads page, everything except the History view leaves History leads out.

## The help guide (`backend/src/modules/orbi/orbi-help.md`)

Written for staff, not developers. Each section starts with `## key | Title | words people use | permissions` (comma-separated; empty means everyone, one match is enough), and the keys the person may see become the `crm_help` tool's topics. Use the button names exactly as they appear on screen. **When a screen changes, update its section here.**

## Voice (browser only, free)

`frontend/src/components/orbi/useSpeech.js` uses the Web Speech API:

- **Speaking a question** uses `SpeechRecognition` / `webkitSpeechRecognition`, in English or Hindi (`en-IN` / `hi-IN`, chosen under the box). It works in Chrome, Edge, Safari and Android Chrome. Firefox has no speech recognition, so the mic is hidden there. The question is sent when the person stops talking.
  - In Chrome the audio goes to Google's speech service to become text. No audio reaches the CRM.
- **Hearing answers** uses `speechSynthesis`. It is off by default; the speaker button in the header turns it on. The choice is remembered in `vfi.orbiPrefs`.
- **Hey Orbi is for Developers only for now** (2026-12-22, `canUseHeyOrbi` in `wakeStore.js`): the switch is hidden for everyone else, and the launcher never listens for them, even if they had switched it on before.
- **Hey Orbi** is off by default. Each person switches it on in their **Account** window (Orbi section, `OrbiWakeSetting.jsx`), which first explains it and asks for the microphone. It stays on in that browser (`vfi.orbi.wake.<userId>` in localStorage, `wakeStore.js`) until switched off or the person signs out. While on, a visible CRM tab keeps listening, also with the panel closed; the browser may send ambient audio to its speech service.
  - A final phrase starting with the wake words opens the panel and asks the rest as a question, or opens the mic if said alone. Because the speech service rarely writes "Orbi" itself, `wakeCommand` also accepts "Orbit", "Orby", "Orbie", "Arby" and similar, after "hey", "hi", "hello" or "ok" (and Hindi forms), with at most one filler word ("uh", "so") before. Mid-sentence mentions don't count.
  - Silence and network blips restart listening (a short wait that grows with repeated errors, up to 10 s). Only a blocked or missing microphone before it ever worked switches it off with a message; after that, errors only make it wait and try again. A 10-second check (and coming back to the tab or window) restarts it if it stopped, and it starts again 2.5 s after each wake phrase.
  - Spoken answers: Chrome sometimes never reports that speech ended, so `useSpeechOutput` also checks `speechSynthesis.speaking` every half second; Hey Orbi used to wait for ever after the first spoken reply.
  - While on, the Orbi button has a small green dot (no label in the Orbi window; the switch is only in Account).
  - Listening pauses while Orbi is listening, speaking, answering or being typed in, and while the tab is hidden.
- **Spoken replies** favor natural or enhanced voices where installed. Voice requests carry a boolean flag so Orbi uses short conversational sentences. Test English and Hindi on the intended devices, including permission refusal, switching tabs, speaker feedback and a noisy office.
- **Upgrade path** if Hinglish recognition is weak: a paid speech-to-text service behind the same hook.

## Screen (`frontend/src/components/orbi/`)

- **Look:** frosted glass. The window, answer cards and chips use the theme's surface colour with transparency and backdrop blur, so they are white glass on light themes and dark glass on dark ones. Soft colour glows drift slowly behind the window; they stop when the person has reduced motion on.
  - **The logo** (`OrbiSparkles` and `OrbiMark` in `OrbiIcons.jsx`) is three four-point sparkles: one large, one medium and one tiny. They use a coral → pink → violet gradient (`--color-orbi-1/2/3` in `index.css`). These colours are fixed like a logo, so they look the same in every theme. The small sparkles twinkle.
- **`OrbiLauncher.jsx`** is mounted once in `AppLayout`, outside `<main>`.
  - It shows only when `/orbi/status` says Orbi is on and the AI key is set.
  - Ctrl/⌘+J opens and closes it, except while a modal dialog is open.
  - A one-time pulse marks the first visit (`vfi.orbiSeen`).
  - **Raised on pages with something at the bottom edge** (`RAISED`): the message boxes in Messages and the WhatsApp inbox, and the sticky Save or Submit bars on AI settings, beat plans, travel plans and customer import, plus the ticket pages' bottom bar on phones. A new page with a bottom bar needs an entry here.
- **`OrbiPanel.jsx`** is a non-modal window (`role="dialog"`, `aria-modal="false"`): 26rem wide at the bottom right, or the whole screen on phones.
  - It contains the greeting, suggestion chips (the lead ones only for people with lead access), the conversation, the input with mic and Send, the voice language, and "New chat".
  - Escape closes it. On phones, following a link closes it too.
  - It stays mounted while closed, so an answer that arrives after closing is not lost.
- **`OrbiBlocks.jsx`** draws the blocks:
  - The charts use Recharts with the dashboard's `chartTheme` colours and motion, and each has a hidden table for screen readers.
  - Lead rows open `/leads?lead=<id>`.
  - The draft card has Send and Cancel; once sent it shows "Sent" with "Open chat".

## API

| Method | Path | Notes |
|---|---|---|
| GET | `/orbi/status` | `{ enabled, available, reason: null \| 'off' \| 'not_set_up', dailyLimit, left, leads }` |
| POST | `/orbi/ask` | `{ messages: [{ role: user\|assistant, text }] (1–40; last 6 used), page?, leadId?, mode?: 'orbi' \| 'help' }` → `{ text, blocks, usage: { tokensIn, tokensOut, costInr }, needPerson? }`. Help mode (the Help page's bot) has only `crm_help` and `help_faq`, its own short instructions, works even when Orbi is off, and sets `needPerson` when the bot can't help (`[[NEED_PERSON]]`, removed from the text). Errors: 403 `ORBI_OFF` / `ORBI_ROLE_OFF`, 429 `ORBI_DAILY_LIMIT` / `ORBI_RATE_LIMIT`, 503 `AI_NOT_SET_UP` / provider problems. |

`/orbi/status` also returns `reason: 'role_off'` and `helpBot` (the AI key is set). Settings go through the existing `PATCH /whatsapp/ai/settings` (`orbiEnabled`, `orbiDailyLimit`, `orbiOffRoles`).

## Code

- `backend/src/modules/orbi/orbi.routes.js`, `orbi.service.js` (instructions, history, limits, recording), `orbi.tools.js`, `orbi-help.md`.
- `backend/src/modules/whatsapp/ai/ai.providers.js`: `run()` takes optional `maxTokens` and `effort`. The WhatsApp defaults (4,000 tokens, low effort) are unchanged.
- `ai.model.js`: `kind: 'orbi'` (no brand), `orbiEnabled`, `orbiDailyLimit`. `ai.service.js`: `orbiSettings()`. `ai.usage.js`: the Orbi purpose.
- `frontend/src/api/orbi.js`, `frontend/src/components/orbi/*`, the settings card in `pages/whatsapp/WhatsAppAiPage.jsx`, and `forgetOrbiChats()` in `auth/AuthProvider.jsx`.

## Tests

`backend/tests/orbi.test.js` uses a fake AI that calls tools. It covers:

- The model, effort, output cap and the trailing note.
- Counts within scope (exec, team lead, admin), with charts and links that match the Leads filters.
- Owner and status filters, and an ambiguous name.
- Lists without phone numbers or emails.
- My day.
- People by brand.
- A draft that sends nothing, and the "who did you mean" list.
- The help guide.
- `tests/orbi-privacy.test.js`: an exec gets only their help topics, pages and leads (grouped by owner too); "Management" for admin roles; `this_lead` scope and scrubbing; FAQ filtering; the per-role switch and help mode; the page list matches the sidebar.
- No lead tools for field staff.
- Usage recorded without text, and shown on Usage and credit.
- The daily limit, the off switch, and that only Developers change them.
- Bad input.
- `trimHistory` and the India-time periods.

## Automation roadmap

| Priority | Example | How it would work |
|---|---|---|
| 1. Absence coverage | “Have Puja cover Neha until 6 pm.” | Ask whether to cover new arrivals, today's callbacks, or both. Show the end time in IST, availability, workload and affected count. Require manager approval. |
| 2. Daily briefing | “Every weekday at 9, show me overdue calls and fresh leads.” | Schedule a private in-app digest using my_day. Check permissions at delivery and suppress duplicate runs. |
| 3. Lead response alerts | “Flag fresh leads untouched for 15 minutes.” | Run during office hours. Recheck activity and owner before notifying. Escalate once to the team lead if still untouched. |
| 4. Call follow-up | “They want a quote. Remind me Friday at 3.” | Preview the lead, note and exact local time. Confirm before saving. Offer a WhatsApp draft for separate review. |
| 5. Workload balancing | “Spread unassigned leads across available staff.” | Simulate the split using team, brand and capacity rules. Show skipped people and reasons. Require approval for the batch. |

For temporary coverage, store a time-limited delegation separately from permanent ownership. Check it when routing each new enquiry. Reject overlapping rules and loops. If Puja becomes unavailable, queue the lead and alert the manager. At expiry, resume normal routing and return untouched delegated tasks. Show worked leads and future promises for explicit handover. Cancelling early follows the same process.

Pilot with one team in preview mode. Test absence across midnight, duplicate events, permission changes, reassignment during review and interrupted jobs. Record who approved each rule, its expiry and each outcome. Track missed callbacks, time to first contact, duplicate notifications and incorrect transfers before expanding.

## Changes

- 2026-12-19: Orbi added: floating button and window, lead counts and charts, lists, my day, people, message drafts (sent only by the person), CRM help, voice in and out, Developer switch and daily limit, cost on Usage and credit.
- 2026-12-19: New look: a sparkle logo in coral, pink and violet; a frosted-glass window, button and cards with soft drifting colour glows.
- 2026-12-21: Help-mode runs record `helpBot` (`needPerson`, 👍 / 👎) and `/orbi/ask` returns `runId` in help mode (see `docs/help.md`). `help_faq` reads the FAQs from the database.
- 2026-12-21: Orbi per role ("Who can use Orbi"); privacy rules; help topics, FAQs and pages filtered by permission; "Management" for admin role names; `this_lead` for the lead on screen; `help_faq`; help mode for the Help page's bot.
- 2026-12-22: Hey Orbi is Developers-only for now: the Account switch is hidden for everyone else and it never listens for them (even if switched on earlier). Typing to Orbi and the mic button in the Orbi window are unchanged.
- 2026-12-21: Added opt-in Hey Orbi, conversational voice responses, and confirmed reassignment of today’s open arrivals. Remaining automation ideas are in the roadmap above.
- 2026-12-21: Hey Orbi moves to the Account window and stays on after a reload; it understands the usual mishearings of "Orbi" ("Orbit", "Orby"…) and keeps listening after network blips instead of switching off.
- 2026-12-21: Hey Orbi keeps listening after a spoken reply (it could stop after the first answer); the "Hey Orbi on" label left the Orbi window (a dot on the button instead). Help topics for sales details and My customers, and for Developer → Emails.
