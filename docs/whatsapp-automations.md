# WhatsApp → Automations

WhatsApp messages the CRM sends by itself when something happens: a Shopify order arrives, ships or
is refunded, a lead comes in or goes quiet, a customer writes a keyword. Built to take over what
ConvertWay's automations do today, from each brand's own number.

Everything starts **off**: the server setting, every brand, every trigger and every automation.
Nothing is sent until all four are on and someone has approved the automation.

## Who uses it

Five permissions (Admin → Roles), so building, approving and switching on can be different people:

| Permission | What it allows |
| --- | --- |
| `automation.view` | See WhatsApp → Automations, numbers, journeys, failures and history |
| `automation.create` | Build, edit, duplicate, send for approval, preview with a real lead or order |
| `automation.approve` | Approve or ask for changes |
| `automation.activate` | Switch on (dry run or live) |
| `automation.manage` | Pause, resume, archive, stop a journey, Settings (switches, ConvertWay, limits) |

Only Super Admin and Developer have them by default. People see only their brands' automations
(the same brand rule as Campaigns). Journeys show a lead's name only to people who may see that lead,
and a customer's name only with `customer.view`; everyone else sees the masked number.

With "Someone else approves" on (the default), the person who built, last changed or sent an
automation for approval can't approve it.

## The flow

1. **Build** (Create automation): name, brand, trigger, steps, quiet hours, "don't repeat within".
   Saved as a draft.
2. **Send for approval.** Refused while the trigger is unavailable or a step is incomplete.
3. **Approve** (or ask for changes, with a note).
4. **Switch on** as a **dry run** (runs every step, sends nothing, charges nothing) or **live**. The
   dialog repeats the checks and needs a tick to confirm.
5. **Pause / resume / archive.** Paused: nothing new starts, waiting journeys hold. Resume runs the
   checks again. Archive ends every waiting journey for good.

Changing what it sends or when (trigger, steps, quiet hours, cooldown) needs a pause first, puts it
back to draft with a new version, clears the approval and ends its waiting journeys. A rename
doesn't. Events while an automation is paused or off are **not** picked up later.

Only one active or paused automation per brand and trigger, so nobody gets two messages for one
order.

## Triggers

Checked against the code on 2026-12-27. **Nothing is simulated**: an unavailable trigger can be
drafted (to plan ahead) but never sent for approval, switched on or enrolled, in any mode.

### Shopify orders

The stores send `orders/create` and `orders/updated` webhooks; the catch-up reads orders too. Scopes:
`read_orders`, `read_all_orders`, `read_customers`. An order keeps placed time, payment status,
fulfilment status, cancelled time, total, items and the customer.

| Trigger | Available | How it's seen / what's missing |
| --- | --- | --- |
| Order confirmation | Yes | A new order placed after watching started |
| Payment confirmation | Yes | Payment status becomes Paid |
| Order shipped | Yes | Fulfilment becomes fulfilled or partly fulfilled (no tracking number) |
| Cancellation | Yes | The order gets a cancelled time |
| Refund | Yes | Payment status becomes Refunded or Partly refunded |
| Post-purchase feedback | Yes | N days (default 7) after the order ships |
| Cross-sell / repeat purchase | Yes | N days (default 30) after a paid order; cancelled if they order again |
| COD confirmation | **Needs integration** | The order's payment method isn't kept. Needs `payment_gateway_names` (webhook) / `paymentGatewayNames` (catch-up) stored on the order, and a way to record the buyer's answer |
| Out for delivery | **Needs integration** | No shipment events. Needs the `fulfillment_events/create` webhook (or a courier integration) and storing shipment status |
| Order delivered | **Needs integration** | Same as out for delivery (`delivered` shipment status) |
| Abandoned checkout | **Needs integration** | The app can't read checkouts. Needs the `read_checkouts` scope (store re-approval), `checkouts/create` and `checkouts/update` webhooks, and a checkout model |

### CRM

| Trigger | Available | How it's seen / what's missing |
| --- | --- | --- |
| New lead | Yes | The lead's "received" timeline entry (history imports never count) |
| Lead follow-up | Yes | N minutes (default 60) before the follow-up time set on a status change |
| Lead status change | Yes | A status change, optionally only to chosen statuses |
| Inactive lead re-engagement | Yes | Open lead with no activity for N days (default 14); checked every 10 minutes, at most 200 new journeys each time (the rest in the next checks) |
| Incoming WhatsApp keyword | Yes | A customer's message is or contains a keyword. Stop requests never count |
| Customer birthday | **No data** | No date of birth is stored anywhere. Needs a field and a way to collect it with consent |
| Customer anniversary | **No data** | Same as birthday |

Each trigger lists the template categories it may send: order updates are **utility** only; feedback,
new lead, follow-up, status change and keyword may be utility or marketing; repeat purchase,
inactive leads (and, once available, abandoned checkout, birthday and anniversary) are marketing only.

## Steps

A small tree, top to bottom: **Send a template**, **Wait** (1 minute to 90 days), **If / else**
(Yes and No branches) and **End**. A branch that runs out carries on with the steps under its If /
else. At most 40 steps and 4 levels of If / else. A tree can't loop, so every journey ends.

If / else checks the latest data when the journey reaches it (never the trigger's snapshot): order
total, payment and fulfilment status, cancelled, items, the customer's order count and city, ordered
again since the journey started (cancelled orders don't count); lead status, source, city, type and owner; valid marketing consent;
replied on WhatsApp since the journey started.

**Send** uses a template Meta approved for the brand's own account, of a category the trigger
allows. Each blank gets a CRM or Shopify value (customer name and first name, city, PIN code,
interest, brand, lead owner, this order's number, total, items and date, recorded sale) and an
optional fallback. Without a fallback, a missing value skips the message (never sends a half-empty
one). The builder shows the template with Meta's example values; **Preview** shows it filled for a
real lead or order.

## Sending rules (checked just before every message)

In this order; a failed check skips that message with a reason shown in Failures and skips:

1. **Still applies**: an order cancelled or refunded since, a lead closed or moved on, a follow-up
   moved, ordered again (repeat purchase). The journey ends.
2. **Too late**: due more than "give up after" hours ago (default 24), e.g. after downtime. Never
   sent late.
3. **Quiet hours** (India time, per automation): waits until they end.
4. **Do-not-contact list and not-WhatsApp numbers**: never sent, any category.
5. **Marketing consent** (marketing templates only): the Audience module's consent interface
   (`#modules/audience/marketing-consent.js`, contract in docs/whatsapp-audience.md → "Consent for
   automations"), the same rule as Campaigns. Checked when the step is reached and **again in the
   same job right before the Meta call**. Opted out or on the do-not-contact list ends the rest of
   the journey; no valid consent skips that message. Automations never write consent. Utility order
   updates still reach people who opted out of marketing (not the do-not-contact list).
6. **Frequency**: "don't repeat within" per automation, plus per person per brand caps across every
   automation (default 2 a day, 5 a week). Dry runs count separately. Campaigns have their own caps:
   the two don't count each other's messages.
7. **Chats ConvertWay owns** (standby, read-only) are skipped.
8. **Brand's own account**: only brands sending independently on their own Messaging account; the
   brand's billing lock must match. No legacy, partner or Kaleyra numbers, ever. If the brand's
   sending changes, the automation pauses itself.

## Safety

- `WHATSAPP_AUTOMATIONS_MODE` = `off` (default) / `dry_run` / `live`. Off: nothing is watched,
  nothing starts. Dry run: journeys run and record what they would send. Only `live` can send, and
  only automations switched on as live.
- **No historical enrolment.** The first time the engine runs it notes "from now on"; orders placed
  before that, and leads received before that, never start a journey. An automation only takes
  events after it was switched on, and none older than 48 hours (`freshnessHours`).
  An order placed before watching started is never followed, not even when it ships later.
- **A long gap starts afresh.** If nothing was watched for over 2 hours (switched off, server down),
  watching starts again from now: what happened in between is never sent. A shorter gap (a restart, a
  deployment) is caught up.
- **A ceiling on cost.** At most `maxPerDay` real messages in any 24 hours, all automations and
  brands together (default 500). Further messages wait and are looked at again every 30 minutes; one
  that waits past "give up after" is skipped, never sent late. The journey and the log say so.
- **No duplicates.** Each journey has a unique key (automation + trigger + event), so webhook
  replays, Shopify catch-up re-reading an order and two servers at once can't start it twice. Order
  events come from comparing an order's state with the last state seen (stored per order), not from
  which path delivered it.
- **No double sends.** A message is claimed (unique per journey step) before it goes to Meta. If
  Meta's answer is ambiguous (timeout, network error, bare 5xx) it is marked **unconfirmed** and
  **never retried**; a later delivery receipt can still settle it. Only refusals Meta marks
  temporary (rate limits, 131016, code 2) are tried again, at most 3 times by default.
- **Restart recovery.** Journeys and the watch positions are in MongoDB. After a crash, a journey
  whose lease ran out goes back to waiting; a message left "sending" becomes unconfirmed.
- **ConvertWay overlap.** Live needs a recorded check per brand and trigger (Settings → "ConvertWay
  checked", with how it was checked). Chats ConvertWay owns are always skipped. ConvertWay itself is
  not changed.
- Opt-out replies (STOP) stay with the Audience module. Meta's 131050 ("stopped marketing"), whether
  the send is refused at once or reported later by a status webhook, opts the person out through
  `handleMarketingRefusal` (once per message id) and is never retried.
- Every build, approval, switch, settings change, preview and stopped journey is in Activity logs.

## Numbers and cost

Dashboard (with brand and date filters): automations on, paused and in draft; journeys started;
sent, delivered, read, failed (plus unconfirmed), not sent; dry runs; estimated cost.

- **Estimated cost**: messages sent × the rate of the day for the category and the person's country
  ([whatsapp-pricing.md](whatsapp-pricing.md)). Messages without a known rate are counted next to it. The calculated
  cost covers delivered messages Meta calls chargeable. Neither is Meta's bill.
- **Conversions** are measured only for automations that may send marketing: a lead marked Sale, or a
  new order from the customer, within 7 days after the journey's first real message (dry runs never
  count). Last touch: other channels may share the credit. Order updates aren't measured.

## Setup

1. Make sure the brand sends independently (WhatsApp → AI assistant → sending profiles) and its
   templates are approved.
2. Set `WHATSAPP_AUTOMATIONS_MODE=dry_run` in `backend/.env` and restart.
3. Settings: switch the brand and triggers on; set limits.
4. Build, approve, switch on as a dry run; check Journeys and Failures and skips for a few days.
5. For live: check ConvertWay doesn't send the same message, record it in Settings, set
   `WHATSAPP_AUTOMATIONS_MODE=live`, restart, then switch the automation on as live.

## API

All under `/api/v1/whatsapp/automations`, answers `{ success, data }`, never cached.

| Method and path | Permission |
| --- | --- |
| `GET /meta` (triggers, fields, variables, limits, brands, server mode) | view |
| `GET /summary?brand&from&to` | view |
| `GET /settings`, `PATCH /settings` | view, manage |
| `GET /templates?brand` | create |
| `GET /`, `POST /` | view, create |
| `GET /:id`, `PATCH /:id`, `POST /:id/duplicate` | view, create, create |
| `POST /:id/submit` · `/approval` `{ decision, note }` · `/activate` `{ mode, confirm: true }` | create · approve · activate |
| `POST /:id/pause` · `/resume` · `/archive` | manage |
| `GET /:id/runs`, `GET /runs/:runId`, `POST /runs/:runId/cancel` | view, view, manage |
| `GET /:id/failures`, `GET /:id/samples`, `POST /:id/preview` `{ kind, subjectId }` | view, create, create |

## Code

`backend/src/modules/whatsapp/automation/`:

- `automation.triggers.js`: the trigger catalog, availability and what each needs.
- `automation.steps.js`: the step tree: checks, compile, waits, conditions.
- `automation.model.js`: automations, journeys (runs), messages (sends), order states, watch
  cursors, settings.
- `automation.observers.js`: watches orders (by `updatedAt`), the lead timeline and incoming WhatsApp
  messages (by id), sweeps inactive leads, enrols journeys.
- `automation.runner.js`: claims due journeys, walks steps, the sending rules, quiet hours, rate.
- `automation.sender.js`: prepares a template (values, preview, cost) and sends it on the brand's
  own account through the shared sending gate (`sendingContext`, `graph.sendMessage`).
- `automation.context.js`: lead and order values, consent eligibility, "still applies".
- `automation.tracking.js`: delivery receipts from the existing WhatsApp webhook.
- `automation.engine.js`: the 5-second loop (started in `server.js`).
- `automation.service.js`, `automation.routes.js`, `automation.settings.js`: the API.

Frontend: `frontend/src/pages/whatsapp/automations/` (dashboard, builder with the drawn flow, detail
with journeys, failures, preview and history, settings) and `frontend/src/api/automations.js`.

It sends like Campaigns (directly through the sending gate with a callback id), not through
`sendTemplateToLead`, because order journeys have no lead, must not bump the inbox and need the
callback id for safe tracking. Sent messages are stored in the chat (`recordAutomationMessage`)
marked as automation messages.

## Sandbox

`node backend/scripts/automation-sandbox.js` (dry run) or with `SANDBOX_AUTOMATIONS_MODE=live`
(against a fake Meta). In-memory database, made-up people, leads and orders, automations in every
state, new orders every 20 seconds. It refuses any outgoing request except to this computer and
won't run next to a `backend/.env`. Then, in `frontend/`:
`API_PROXY_TARGET=http://localhost:5293 npx vite --port 5292 --strictPort`. Sign-ins are printed.

## Tests

`backend/tests/whatsapp-automations.test.js` (27 tests): the trigger catalog's honesty, permissions
and brand isolation, approval and switching on, orders through the real Shopify order code, webhook
replay and catch-up, concurrent workers, historical orders, consent and do-not-contact, frequency and
quiet hours, consent rechecked at send time, an opt-out ending the sequence, a late 131050,
cancelling what no longer applies, unconfirmed sends never retried, temporary retries,
restart recovery, billing locks, ConvertWay, lead triggers, keywords, dry runs, previews, delivery
tracking and a 10,000-order run.

`backend/tests/whatsapp-validation.test.js` (11 tests) covers replacing ConvertWay's sequences: cross-sell and
win-back in one automation through signed Shopify webhooks (bought again, cancelled, refunded, STOP,
an opt-in that comes later), two brands apart, chats ConvertWay owns, more quiet leads than one sweep
takes, a lead deleted while its journey waits; a campaign whose header file WhatsApp refuses; and
opt-out and opt-in files for all five brands.

`backend/tests/whatsapp-release.test.js` (4 tests) runs the whole WhatsApp section together: one
customer from order to opt-in, campaign, waiting automation, STOP and a new order; the same person at
two brands; every consent state against campaigns, automations and staff templates for all five
brands; and everything off, with orders, leads, chats and replies going on.

The real server process was also killed (SIGKILL) while sending 150 messages to a fake Meta, and
restarted with the journey leases moved past their end: 150 people, 150 messages, nobody twice; the
message in flight became unconfirmed and was not repeated.

Browser-tested with headless Chrome against the sandbox (30 checks): dashboard, trigger catalog,
journeys and journey detail, failures, settings, building a branched draft, approval by someone else,
switching on as a dry run, pausing, preview, read-only viewers, no access for sales staff, mobile,
and the dark, midnight and paper themes.

**Performance** (in-memory MongoDB on a laptop): 10,000 new orders observed and enrolled in 11.3 s;
their 10,000 dry-run journeys ran in 94 s (about 9 ms each, every rule checked). Live sending is held
to `messagesPerMinute` (default 60) anyway.

## Limitations

- COD, out for delivery, delivered, abandoned checkout, birthday and anniversary need the
  integrations above.
- "Shipped" means Shopify's fulfilment status; there is no tracking number or courier status.
- Events while paused, or while off for over 2 hours, are not replayed.
- Journeys, messages and order states are kept (about 1 KB, 0.7 KB and 0.2 KB each, plus indexes).
  They grow only once automations run.
- One automation per brand and trigger.
- Conversions are last touch within 7 days.

### Cross-sell and win-back together

Both use the trigger "Cross-sell and repeat purchase", and a brand has one automation per trigger, so
they are one sequence: start 1 day after the paid order, If "Order items" contains the product → send
the cross-sell, Wait 59 days, send the win-back. A new order (not cancelled), a refund or a STOP ends it.
The earliest start is 1 day after payment (ConvertWay sends its cross-sell at once).

## Changes

- **2026-12-27**: final validation (`feature/marketing-final-validation`, not deployed). Three fixes:
  - Inactive leads: every check read the same oldest 200 leads, so with more than 200 in 30 days the rest
    never got a journey. Leads that already have theirs are now passed over.
  - A lead (or order) deleted while its journey waited before an If / else made the journey fail and
    retry forever. It now ends as "no longer applies".
  - "Ordered again" in an If / else counted cancelled orders; now it doesn't, like the check before sending.
- **2026-12-27**: costs from the shared pricing service, kept with each message; messages without a known
  rate are shown (`fix/whatsapp-pricing`, not deployed).
- **2026-12-27**: Joined with consent and the Shopify retry fix on `feature/whatsapp-final-integration`
  (not deployed; steps in [whatsapp-marketing.md](whatsapp-marketing.md#release-of-consent-and-automations)).
  - A limit on real messages in 24 hours, everything together (default 500).
  - After more than 2 hours without watching, events in between are never sent.
  - Orders placed before watching started are not followed later either.
  - People without `lead.view` (e.g. an approver) see their WhatsApp pages in the menu.
- **2026-12-27**: First version on branch `feature/whatsapp-automations`.
  Built on the consent management branch (6b10b74) and its interface for Automations (ba67a09).
  - Dashboard, visual builder with branches, approval, dry run and live, journeys, failures,
    preview, history, settings with brand and trigger switches and ConvertWay checks.
  - Engine with persistent journeys, dedupe, restart recovery, no historical enrolment and no
    retry of ambiguous sends; delivery tracking from the existing webhook.
  - Browser-tested in the sandbox. Fixes from that: the builder starts on a brand with its own
    account; people who can't build don't ask for the template list; a finished journey no longer
    says "Finished" twice.
  - Consent through the interface for Automations: checked again right before each marketing send,
    the journey ends after an opt-out or do-not-contact, a late 131050 opts out.
