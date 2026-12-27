# WhatsApp → Campaigns

Broadcasts of an approved WhatsApp template to many customers at once, from each brand's **own**
WhatsApp number, with approval, scheduling, a budget, live delivery tracking and a report.

It lives inside the WhatsApp section (sidebar: WhatsApp → Campaigns, `/whatsapp/campaigns`). It does
not own templates or audiences: it reads them from the Templates and Audience & Segments modules
through two small files (below). Roles, going live and rollback for all three are in
[whatsapp-marketing.md](whatsapp-marketing.md).

**Status:** on branch `feature/whatsapp-marketing-integration`, not merged or deployed. Sending is
**off** by default (`WHATSAPP_CAMPAIGNS_MODE=off`).

## Who uses it

Five permissions, in the WhatsApp group of Roles. Super Admin and Developer get them on start, and
Admin gets view, approve and cancel on a new database; every other role only when an admin grants them.

| Permission         | Lets someone                                                                   |
| ------------------ | ------------------------------------------------------------------------------ |
| `campaign.view`    | see campaigns and their results, download the report                           |
| `campaign.create`  | build, edit, duplicate and discard drafts, count audiences, send for approval |
| `campaign.approve` | approve a campaign or ask for changes                                          |
| `campaign.launch`  | launch (now or scheduled), pause, resume, unschedule                           |
| `campaign.cancel`  | cancel a scheduled, running or paused campaign                                 |

- **Brands:** someone sees and builds campaigns only for the brands in their lead scope (all → every
  brand; region → its teams' brands; team or own → their team's brand).
- **People:** audiences only hold people the builder can see (the lead scope). Files imported by
  someone else can be used only with an all-brands scope. The recipient list shows a lead's name only
  to viewers who can open that lead; everyone else sees a masked number.
- **Four eyes:** by default the person who built or last changed a campaign can't approve it
  (Rates and limits → "Someone else approves").
- `whatsapp.manage` opens **Rates and limits** (cost per message, throughput, retries, size limit).

## The flow

1. **Details:** name, brand, purpose (Marketing or Utility), notes for the approver.
2. **Template:** approved templates of that brand and category, from the brand's own account. Ones the
   CRM can't send are shown with the reason. Photo, video and PDF headers need a file: one of the
   brand's files (shared with WhatsApp → Templates) or a new upload. Everyone gets the same file.
3. **Audience:** any mix of segments, leads that match filters (city, state, status, source, sales
   executive, enquiry dates; no filter = every lead of the brand), leads picked one by one, and imported files; and segments to **leave
   out**. A CSV or Excel file can be imported right there (needs `audience.view` and
   `audience.import`). Only people who **opted in** to WhatsApp from this brand get it, for marketing
   and utility alike: an enquiry, a chat or a file is not consent. "Count recipients" shows who gets
   it, who is left out and why, and the estimated cost.
4. **Personalise:** each blank comes from customer name, first name, product, city, state, sales
   executive, fixed text or a column kept from an imported file, with a fallback. Anyone still without
   a value is left out ("Personalisation value missing"), so nobody gets a message with a gap.
   Previews show the message for real recipients.
5. **Review:** summary, cost estimate, schedule (Asia/Kolkata) and optional budget, then **Send for
   approval**. This builds the send list (the frozen recipients).

Then an approver approves (or asks for changes, with a note), and someone with launch rights opens
**Launch**. It shows the final count, cost and rate, asks for the time and budget again, and needs a
ticked confirmation. The server checks the count again (`expectedRecipients`), so a list that changed
in between is never sent.

**Any change after approval needs a new approval.** The only exceptions are the schedule and the
budget, which are confirmed again at launch anyway.

## Safety

- **Modes** (`WHATSAPP_CAMPAIGNS_MODE`):
  - `off` (the default) builds and approves, but never sends;
  - `dry_run` runs every step and records results, but nothing reaches Meta;
  - `live` sends.
- **Billing:** only brands on their own **independent** Messaging account can send campaigns. A brand
  on legacy (partner or Kaleyra) billing is refused. Nothing ever falls back to the legacy profile.
- **Snapshot at launch:** the number, Messaging account, template account and profile fingerprint
  are saved at launch. If any of them changes later, the campaign pauses ("The brand's sending
  settings changed") until someone resumes it after the same checks.
- **Before every batch:**
  - the mode;
  - the brand's profile;
  - the number's sending status (`send-status.js`: payment, account, quality);
  - the template: still approved, unchanged since the approval, and on the brand's own account.
- **Before every message**, after waiting for its turn: consent, opt-out and do-not-contact are read
  again. Then one atomic update checks that the campaign is still running, that this worker still
  holds it, and that the budget has room, and reserves the message's cost.
- **Never twice:** one recipient per number per campaign (unique index). Each batch is claimed with
  its own attempt id, and results only count for that attempt.
- **Ambiguous sends:** a timeout or a bare 5xx means Meta may have sent the message. That person
  becomes **Unconfirmed**, is never resent, and is settled by the delivery webhook via
  `biz_opaque_callback_data` (`vfi-campaign:<campaignId>:<recipientId>`).
- **Retries** only for refusals Meta marks as temporary: rate limits (the codes `send-status.js`
  lists as rate limits, for example 4, 130429, 131056 and 80001–80014) and codes 2 and 131016. Each
  retry waits longer than the last (exponential backoff), up to "Tries for a temporary refusal".
- **Stops on its own:**
  - authorization, account or payment refusals pause the campaign ("WhatsApp refused to send from
    this number (Meta error …)");
  - a template refusal pauses it;
  - "Failures in a row" pauses it;
  - a template that is gone or moved to another account fails it.
- **Restart-safe:** campaigns are leased (60 s) by one worker, renewed before every message. After a
  crash, people whose message had not begun go back in the queue; those whose call to Meta had begun
  become Unconfirmed (never resent).
- **Several processes:** the rate limit is a slot per sending number in the database, shared by every
  campaign and process.
- **Chats aren't flooded:** a campaign message shows in the person's chat (with its campaign id), but
  doesn't move the chat to the top or count as unread. A reply works like any other chat: it becomes
  a lead if the person had none.
- **Audited:** create, edit, discard, approval, launch, pause, resume, unschedule, cancel, export and
  settings changes all go to Admin → Activity logs.

## Cost

Rates, countries and the kinds of amount: [whatsapp-pricing.md](whatsapp-pricing.md).

- Rates come from **Rates and limits** if an admin set one (India), else from Meta's rate card. Each
  person is priced by the country of their number.
- With anyone whose rate isn't known, the estimate is **unknown**. A budget can't be set, and launching
  asks for an explicit "send without an estimate".
- **Estimated** = each country's recipients × its rate (the rates are frozen at launch).
- **Spent** = the frozen rates of messages Meta accepted, with Unconfirmed counted as spent. The budget
  cap counts this, in rupees.
- **Calculated from delivery reports** (`recorded` in the API) = delivered messages Meta calls
  chargeable × the rate they were sent at. Messages charged as another category than the template's are
  counted at that category's rate and shown.
- A budget pauses the campaign when it's used up, or when the next person's rate isn't known
  (`cost_unknown`).
- Meta's invoice is the final word: the screens say so.

## Results

- **Campaigns:**
  - totals for campaigns, recipients, sent, delivered, read, failed, estimated and recorded cost;
  - search, status, brand, purpose and date filters;
  - a table on desktop and cards on phones;
  - refreshes every 5 s while anything runs.
- **One campaign:**
  - progress and live counts;
  - delivered and read as a share of sent;
  - a funnel, and an hourly chart (IST) with a table view;
  - failures grouped by code, and reasons people weren't sent;
  - every recipient with status, time and reason, filterable and searchable by last digits;
  - cost estimated against recorded.
- **Report (CSV):** masked numbers, lead names only where the viewer may see them, IST times, error
  codes, billable flags. Cells starting with `= + - @` are escaped. Each download is audited.

## Delivery tracking

The existing WhatsApp webhook (`integration/whatsapp/whatsapp.webhook.js`) passes status updates to
`applyCampaignStatuses()` after its own handling, so normal chats and leads work exactly as before.

- A status is matched by message id, or by the callback data when the send timed out.
- It counts only when it comes from the campaign's own number (brand isolation).
- Statuses only move forward (sent → delivered → read).
- Failures keep Meta's code and title. 131050 ("stopped marketing") is recorded as an opt-out in the
  Audience module; 131026 (undeliverable) is not.

## Templates

`providers/templates.js` reads the Templates library (`WhatsAppTemplate`), refreshing it when needed.
A template is offered when it belongs to the brand **and** to the account the brand sends from, is
approved, is in the campaign's category, and the CRM can send it (`template-compat.js`). The campaign
keeps a copy; if the template changes at WhatsApp afterwards, the campaign stops (`template_changed`).
Header files are the Templates module's (`template-media.js`), uploaded to WhatsApp for the sending
number and reused.

## Audience

`providers/audience.js` translates between a campaign and `audience/campaign-audience.service.js`:

- `resolve(actor, { brand, purpose, selection, limit })`: counts, exclusion reasons and eligible people,
  each number once, in the actor's scope. On **Send for approval** it also stores an audience snapshot,
  which can't be changed.
- `checkEligibility(...)`: the last check, right before each message.
- `recordSignal(...)`: "stopped marketing" from Meta becomes an opt-out.
- Selection: `{ leadFilters: { city, state, status[], source[], assignedTo[], from, to } | null, leadIds[],
  segmentIds[], excludeSegmentIds[], importIds[] }`.

Campaigns keep only the frozen send list (number hash, encrypted number and values).

## Setup

```
WHATSAPP_CAMPAIGNS_MODE=off          # off | dry_run | live
```

The steps to go live are in [whatsapp-marketing.md](whatsapp-marketing.md#going-live).

Brands need an independent profile (`WHATSAPP_SENDING_MODES`, `WHATSAPP_MESSAGING_ACCOUNTS`,
`WHATSAPP_OUTBOUND_NUMBERS`, see `docs/whatsapp.md` → "Sending profiles").

## API

Mounted at `/api/v1/whatsapp/campaigns`, every response `Cache-Control: no-store`.

| Method and path                                  | Permission          | What                                            |
| ------------------------------------------------ | ------------------- | ----------------------------------------------- |
| `GET /meta`                                      | view or create      | brands, mode, labels, header file rules, rates  |
| `GET /settings`, `PATCH /settings`               | view / manage       | rates and limits (`whatsapp.manage` to change)  |
| `GET /templates?brand&purpose`                   | create              | approved templates                              |
| `GET /media?brand&kind`, `POST /media?brand`     | create              | the brand's header files; add one (raw bytes)   |
| `GET /media/:mediaId/link?brand`                 | view                | a short-lived link to show the file             |
| `GET /`, `POST /`                                | view / create       | list with totals; new draft                     |
| `GET /:id`, `PATCH /:id`, `DELETE /:id`          | view / create       | detail; edit a draft; discard a draft           |
| `POST /:id/duplicate`                            | create              | copy to a new draft                             |
| `GET /:id/audience/segments`, `/audience/leads`  | create              | segments; lead search                           |
| `GET /:id/audience/imports`                      | create              | files imported for the brand, with kept columns |
| `POST /:id/audience/preview`                     | create              | counts, exclusions, samples, cost               |
| `POST /:id/submit`                               | create              | build the send list, ask for approval           |
| `POST /:id/approval`                             | approve             | `{ decision: approve or reject, note }`         |
| `POST /:id/launch`                               | launch              | `{ confirm, expectedRecipients, schedule, budgetCap, acknowledgeUnknownCost }` |
| `POST /:id/pause`, `/resume`, `/unschedule`      | launch              | controls (`resume` takes `budgetCap`)           |
| `POST /:id/cancel`                               | cancel              | nobody waiting gets it                          |
| `GET /:id/recipients`                            | view                | `status`, `q` (last digits), pages              |
| `POST /:id/export`                               | view                | the CSV report                                  |

## Code

- **Backend** (`backend/src/modules/whatsapp/campaign/`):
  - `campaign.model.js`: campaigns, recipients, settings;
  - `campaign.service.js`: drafts, audience, approval, launch, controls, reading;
  - `campaign.engine.js`: the background sender (leases, batches, rate limit, budget, recovery);
  - `campaign.sender.js`: one message, and how its result is classified;
  - `campaign.tracking.js`: webhook statuses;
  - `campaign.variables.js`: personalisation and Meta components;
  - `campaign.settings.js`;
  - `campaign.routes.js`;
  - `providers/`.
- **Frontend** (`frontend/src/pages/whatsapp/campaigns/`):
  - `CampaignsPage`;
  - `CampaignWizardPage` (with `AudienceStep` and `VariablesStep`);
  - `CampaignDetailPage`;
  - `CampaignDialogs` (approve, launch, resume);
  - `CampaignSettingsDialog`;
  - `CampaignBits` (status pills, KPI tile, WhatsApp-style preview, step footer);
  - `campaignFormat`.

  The API hooks are in `frontend/src/api/campaigns.js`.

## Sandbox

See [whatsapp-marketing.md](whatsapp-marketing.md#sandbox).

## Tests

`backend/tests/whatsapp-campaigns.test.js` (23 tests on the real Templates and Audience modules, Meta faked, no
network; `whatsapp-marketing.test.js` covers the modules together). They cover:

- permissions per step, and brand and lead isolation;
- the whole flow with exclusions, approval, send, ticks and export;
- counting before personalisation;
- re-approval after edits;
- the legacy-billing and off guards, and dry run;
- once-only sending under concurrency;
- timeout → Unconfirmed → reconciled;
- rate-limit retry, and permanent against authorization failures;
- template pause;
- restart recovery, and another worker's lease;
- pause, resume and cancel;
- IST scheduling;
- the budget cap;
- consent rechecked at send time;
- read-only chats, and ticks from another number;
- a reply to a broadcast becoming a lead;
- 10,000 recipients (about 7 s to import and freeze, 35 s to send in the test).

## Limitations

- Location headers aren't supported. A media header uses one file for everyone.
- Sales executive filters use the Leads → Assign list, so builders without `lead.assign` don't see
  that filter.
- Columns kept from an imported file are deleted after 30 days; a campaign keeps the values it froze.
- The calculated cost depends on Meta's `pricing` block in webhooks. Meta's invoice is the final word.

## Changes

- **2026-12-27**: final validation (`feature/marketing-final-validation`, not deployed). Fix: "Use leads that
  match" with no filter was dropped when the draft was saved, so counting said "Choose who gets this
  campaign first", or, next to a segment, only the segment got it. It now means every lead of the brand
  (consent still decides). Tests in `whatsapp-validation.test.js`.
- **2026-12-27**: costs from the shared pricing service: rates per country, Meta's rate card when none is
  set, budgets reserved in rupees, no budget with an unknown rate, `cost_unknown` pause
  (`fix/whatsapp-pricing`, not deployed).
- **2026-12-26**: Joined with the real Templates and Audience modules (branch
  `feature/whatsapp-marketing-integration`).
  - Stand-ins, their setting and the campaign's own CSV upload are gone; header files replace links.
  - Consent before every message; `template_changed`; segments to leave out; state filter; imports
    inside the wizard.
  - Rate limit, budget reservation and leases in the database; safer crash recovery.
  - The list says "Waiting for approval", "Approved" or "Changes asked" instead of "Draft"; the header
    picture shows on the campaign; an open import hides the step's own buttons.
- **2026-12-26**: First version on branch `feature/whatsapp-campaigns` (not merged, not deployed).
  - Campaigns page, five-step wizard, approval, launch, pause, resume, cancel, results and report.
  - Background engine with leases, batches, rate limit, budget cap, safe retries and restart recovery.
  - Delivery tracking from the existing webhook, with brand isolation.
  - Templates and audiences through provider interfaces, with stand-ins.
  - Sending off by default; live refused with stand-in data and for legacy-billed brands.
  - Browser-tested in the sandbox. Fixes from that:
    - counting an audience no longer leaves everyone out before personalisation is set;
    - a broken image link shows a placeholder;
    - the lead search box on the Audience step has the right height;
    - a new step starts at the top;
    - results keep refreshing for an hour after a campaign finishes (late read receipts);
    - failures are grouped by code.
