# WhatsApp → Campaigns

Broadcasts of an approved WhatsApp template to many customers at once, from each brand's **own**
WhatsApp number, with approval, scheduling, a budget, live delivery tracking and a report.

It lives inside the WhatsApp section (sidebar: WhatsApp → Campaigns, `/whatsapp/campaigns`). It does
not own templates or audiences: it reads them from the Templates module and the Audience & Segments
module through two small interfaces (below), with stand-ins until those are merged.

**Status:** built on branch `feature/whatsapp-campaigns`, not merged or deployed. Sending is
**off** by default (`WHATSAPP_CAMPAIGNS_MODE=off`).

## Who uses it

Five permissions, in the WhatsApp group of Roles. Super Admin and Developer get them on start; every
other role only when an admin grants them.

| Permission         | Lets someone                                                                   |
| ------------------ | ------------------------------------------------------------------------------ |
| `campaign.view`    | see campaigns and their results, download the report                           |
| `campaign.create`  | build, edit, duplicate and discard drafts, count audiences, send for approval |
| `campaign.approve` | approve a campaign or ask for changes                                          |
| `campaign.launch`  | launch (now or scheduled), pause, resume, unschedule                           |
| `campaign.cancel`  | cancel a scheduled, running or paused campaign                                 |

- **Brands:** someone sees and builds campaigns only for the brands in their lead scope (all → every
  brand; region → its teams' brands; team or own → their team's brand).
- **Leads:** audiences are resolved from the leads the builder can see in Leads. The recipient list
  shows a lead's name only to viewers who can open that lead; everyone else sees a masked number.
- **Four eyes:** by default the person who built or last changed a campaign can't approve it
  (Rates and limits → "Someone else approves").
- `whatsapp.manage` opens **Rates and limits** (cost per message, throughput, retries, size limit).

## The flow

1. **Details:** name, brand, purpose (Marketing or Utility), notes for the approver.
2. **Template:** approved templates of that brand and category. Photo, video and document headers
   need an https link (one file for everyone). Location headers aren't supported yet.
3. **Audience:** any mix of leads that match filters (city, status, source, sales executive, enquiry
   dates; state comes with the Audience module), leads picked one by one, saved segments and uploaded
   CSV lists (with a consent confirmation). "Count recipients" shows who gets it, who is left out and
   why, and the estimated cost.
4. **Personalise:** each blank comes from customer name, first name, product, city, sales executive,
   fixed text or a column of the uploaded file, with a fallback. Anyone still without a value is left
   out ("Personalisation value missing"), so nobody gets a message with a gap. Previews show the
   message for real recipients.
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
- **Stand-in data never sends for real.** Live mode refuses while templates or audiences still come
  from the stand-ins (below). The exception is `WHATSAPP_CAMPAIGNS_ALLOW_MOCK_SOURCES=true`, which is
  ignored in production.
- **Billing:** only brands on their own **independent** Messaging account can send campaigns. A brand
  on legacy (partner or Kaleyra) billing is refused. Nothing ever falls back to the legacy profile.
- **Snapshot at launch:** the number, Messaging account, template account and profile fingerprint
  are saved at launch. If any of them changes later, the campaign pauses ("The brand's sending
  settings changed") until someone resumes it after the same checks.
- **Before every batch:**
  - the mode;
  - the brand's profile;
  - the number's sending status (`send-status.js`: payment, account, quality);
  - the template still approved, not paused and on the brand's own template account;
  - the budget.

  Then, for each person, consent and opt-outs again through the Audience provider
  (`checkEligibility`). A STOP after approval means that person is skipped.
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
- **Restart-safe:** campaigns are leased (60 s) by one worker. After a crash, people left "sending"
  become Unconfirmed (never resent) and the rest continue.
- **Chats aren't flooded:** a campaign message shows in the person's chat (with its campaign id), but
  doesn't move the chat to the top or count as unread. A reply works like any other chat: it becomes
  a lead if the person had none.
- **Audited:** create, edit, discard, approval, launch, pause, resume, unschedule, cancel, export and
  settings changes all go to Admin → Activity logs.

## Cost

The CRM never assumes Meta's prices.

- An admin enters the rate per message for each category (₹, before GST) in **Rates and limits**,
  with a note saying where it came from.
- Without a rate, estimates show as **unavailable**. A budget can't be set, and launching asks for an
  explicit "send without an estimate".
- **Estimated** = recipients × rate (the rate is frozen at launch).
- **Spent** = messages Meta accepted × rate; the budget cap counts this, with Unconfirmed counted as
  spent.
- **Recorded** = messages Meta's delivery webhooks marked `billable` × the frozen rate.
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
- Failures keep Meta's code and title. 131050 ("stopped marketing") and 131026 (undeliverable) are
  passed to the Audience provider (`recordSignal`).

## Integration contract: templates

`modules/whatsapp/campaign/providers/templates.js`. The Templates module (branch
`feature/whatsapp-templates`) owns templates; campaigns only read approved ones.

```
TemplateProvider { id, mock, listApproved(brand), getTemplate(brand, id) }
CampaignTemplate { id, provider, brand, accountId, name, language, category, status,
                   parameterFormat, header: { format, text, example } | null, body, footer,
                   buttons: [{ type, text, url, phone, dynamic }],
                   variables: [{ part: 'header'|'body'|'button-<i>', key, example }] }
```

- **The library:** used as soon as `mongoose.models.WhatsAppTemplate` is registered (the Templates
  branch's model). It needs `brand`, `accountId`, `status`, `category`, `header`, `body`, `footer`,
  `buttons[]`, and `variables[]` or text to read them from.
- **Fixtures:** 5 made-up templates per brand (`fx-<brand>-1..5`) outside production while the
  library is missing. They are marked "Sample" in the wizard.
- **Nothing in production** without the library.
- Campaigns check `accountId` against the brand profile's `templateAccountId`. The Templates branch
  must keep that field.

## Integration contract: audience

`modules/whatsapp/campaign/providers/audience.js`. The Audience & Segments module (branch
`feature/whatsapp-audience`) owns contacts, segments, imports, tags, consent and suppression.
Campaigns keep only their own frozen send list (number hash, encrypted number, values). They have no
contact database and no consent records of their own.

```
capabilities()                      -> { sources, leadFilters, imports: { formats, maxRows, maxBytes } }
listSegments(actor, { brand })      -> [{ id, name, description }]
searchLeads(actor, { brand, q, limit }) -> [{ id, name, phoneMasked, city, status }]
importFile(actor, { brand, filename, mimeType, buffer, consentConfirmed })
                                    -> { importId, filename, rows, valid, invalid, duplicates, columns,
                                         consentColumn, expiresAt, problems }
resolve(actor, { brand, purpose, selection, limit })
                                    -> { total, recipients: AudienceRecipient[], excluded: { reason: n }, columns }
checkEligibility({ brand, purpose, recipients })   -> Map<phoneHash, { eligible, reason }>
recordSignal({ brand, phoneHash, signal, source, at })   signal: marketing_stopped | undeliverable

AudienceRecipient { phone (E.164), phoneHash, lead, contactRef, origin, consent,
                    attributes: { name, firstName, city, product, executive }, columns }
Selection { leadFilters: { city, state, status[], source[], assignedTo[], from, to } | null,
            leadIds[], segmentIds[], importIds[] }
```

- **What the provider must do:** respect the actor's lead scope, return only the brand's people, and
  dedupe by `phoneHash`. Exclusion reasons use the keys in `EXCLUSION_REASONS`
  (`campaign.model.js`). Campaigns add `missing_variable` and `wrong_brand`, and never trust the
  provider's brand blindly.
- **The stand-in** (`mockAudienceProvider`):
  - leads only (no state filter);
  - two made-up segments;
  - CSV only, parsed in memory and kept 2 hours;
  - consent means the person chatted with the brand on WhatsApp, or the uploader confirmed the
    file's consent column;
  - suppression is held in memory.

  The UI reads `capabilities()`, so Excel and the state filter appear once the real provider says it
  supports them.
- **To switch:** `setAudienceProvider(provider)` at start-up, or replace `audienceProvider()`.

## Shared files (merge points with the other WhatsApp branches)

Small, additive changes; expect conflicts in the same lists the Templates and Audience branches touch:

- `backend/src/constants/permissions.js`: the five `campaign.*` permissions in the WhatsApp group.
- `backend/src/constants/pages.js`: "WhatsApp campaigns" (Orbi's page list; a test keeps it in step
  with the sidebar).
- `backend/src/modules/audit/audit-log.model.js`: `whatsapp.campaign_*` actions.
- `backend/src/config/env.js`: `WHATSAPP_CAMPAIGNS_MODE`, `WHATSAPP_CAMPAIGNS_ALLOW_MOCK_SOURCES`.
- `backend/src/modules/whatsapp/whatsapp.model.js`: a message's `campaign` id.
- `backend/src/modules/whatsapp/whatsapp.service.js`: `recordCampaignMessage()`, `chatIsReadOnly()`,
  `campaign` in the message DTO.
- `backend/src/modules/integration/whatsapp/whatsapp.webhook.js`: statuses passed to campaigns.
- `backend/src/routes.js`: `/whatsapp/campaigns` mounted before `/whatsapp`.
- `backend/src/server.js`: start and stop the campaign engine.
- `frontend/src/constants/permissions.js`, `frontend/src/constants/navigation.js` (WhatsApp section:
  Campaigns after Chats; the Templates branch adds Templates there too), `frontend/src/App.jsx`
  (four lazy routes).
- Not changed: the Templates module, ConvertWay, sending profiles, payment settings.

## Setup

```
WHATSAPP_CAMPAIGNS_MODE=off          # off | dry_run | live
WHATSAPP_CAMPAIGNS_ALLOW_MOCK_SOURCES=false   # never true in production (ignored there)
```

Before going live:

1. Merge the Templates and Audience modules.
2. Grant the `campaign.*` permissions to the right roles.
3. Enter checked rates in Rates and limits.
4. Run a `dry_run` campaign.
5. Set `live`.

Brands need an independent profile (`WHATSAPP_SENDING_MODES`, `WHATSAPP_MESSAGING_ACCOUNTS`,
`WHATSAPP_OUTBOUND_NUMBERS`, see `docs/whatsapp.md` → "Sending profiles").

## API

Mounted at `/api/v1/whatsapp/campaigns`, every response `Cache-Control: no-store`.

| Method and path                                  | Permission          | What                                            |
| ------------------------------------------------ | ------------------- | ----------------------------------------------- |
| `GET /meta`                                      | view or create      | brands, mode, sources, labels, rates            |
| `GET /settings`, `PATCH /settings`               | view / manage       | rates and limits (`whatsapp.manage` to change)  |
| `GET /templates?brand&purpose`                   | create              | approved templates                              |
| `GET /`, `POST /`                                | view / create       | list with totals; new draft                     |
| `GET /:id`, `PATCH /:id`, `DELETE /:id`          | view / create       | detail; edit a draft; discard a draft           |
| `POST /:id/duplicate`                            | create              | copy to a new draft                             |
| `GET /:id/audience/segments`, `/audience/leads`  | create              | segments; lead search                           |
| `POST /:id/audience/imports`                     | create              | raw file, `X-Filename`, `X-Consent-Confirmed`   |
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

## Sandbox (local browser testing)

`node backend/scripts/campaign-sandbox.js` starts:

- an in-memory MongoDB;
- made-up staff, about 580 leads and 7 campaigns in every state;
- a fake Meta that answers sends and posts delivery webhooks back to the sandbox.

Any request to a host other than this computer is refused, and the script won't start next to a
`backend/.env`. To get the frontend, run in `frontend/`:

```
API_PROXY_TARGET=http://localhost:5291 npx vite --port 5290 --strictPort
```

Sign in with the password the script prints:

- `admin@demo.test`
- `maya@demo.test` (builds)
- `arjun@demo.test` (approves)
- `neha@demo.test` (launches)
- `ravi@demo.test` (Serta only)

The rates there are made up.

## Tests

`backend/tests/whatsapp-campaigns.test.js` (23 tests, Meta faked, no network). They cover:

- permissions per step, and brand and lead isolation;
- the whole flow with exclusions, approval, send, ticks and export;
- counting before personalisation;
- re-approval after edits;
- the legacy-billing, stand-in-data and off guards, and dry run;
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
- 10,000 recipients (about 3 s to build the list, about 60 s to send in the test).

## Limitations

- The stand-in audience has no state filter and no Excel, and keeps imports and suppressions in
  memory (gone on restart). The Audience module replaces it.
- The rate limit is per server process. With more than one server, set messages per second for all
  of them together.
- Location headers aren't supported. A media header uses one link for everyone (no per-person
  files).
- Sales executive filters use the Leads → Assign list, so builders without `lead.assign` don't see
  that filter.
- The recorded cost depends on Meta's `pricing` block in webhooks. Meta's invoice is the final word.

## Changes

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
