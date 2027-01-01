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
| Cross-sell / repeat purchase | Yes | N days (default 30, 0 = at once) after a paid order; cancelled if they buy again |
| Win-back | Yes | N days (default 60) since the customer's last paid order; checked every 10 minutes, at most 200 new journeys each time |
| COD confirmation | **Needs integration** | The order's payment method isn't kept. Needs `payment_gateway_names` (webhook) / `paymentGatewayNames` (catch-up) stored on the order, and a way to record the buyer's answer |
| Out for delivery | **Needs integration** | No shipment events. Needs the `fulfillment_events/create` webhook (or a courier integration) and storing shipment status |
| Order delivered | Yes, per store | Every parcel is marked delivered in Shopify. Many couriers aren't followed by Shopify: see [Order delivered](#order-delivered) |

### Shopping on the website

How these work, what they can't do and how to switch them on: [Shopping reminders](#shopping-reminders).

| Trigger | Available | How it's seen |
| --- | --- | --- |
| Abandoned checkout recovery | Yes, per store | A checkout with a phone number and no order N minutes (default 30) after it started |
| Add-to-cart reminder | Yes, per website | A known shopper's cart, N minutes (default 60) after its last change |
| Product browsing reminder | Yes, per website | A known shopper looked at a product and added nothing, N minutes (default 120) later; at most once a day |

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
new lead, follow-up, status change and keyword may be utility or marketing; repeat purchase, win-back,
inactive leads, the three shopping reminders (and, once available, birthday and anniversary) are marketing only.

## Steps

A small tree, top to bottom: **Send a template**, **Wait** (1 minute to 90 days), **If / else**
(Yes and No branches) and **End**. A branch that runs out carries on with the steps under its If /
else. At most 40 steps and 4 levels of If / else. A tree can't loop, so every journey ends.

If / else checks the latest data when the journey reaches it (never the trigger's snapshot): order
total, payment and fulfilment status, cancelled, items, the customer's order count and city, ordered
again since the journey started (cancelled orders don't count); lead status, source, city, type and
owner; valid marketing consent; replied on WhatsApp since the journey started; for shopping reminders
the total, the number of items and whether the person has ordered before.

**Send** uses a template Meta approved for the brand's own account, of a category the trigger
allows. Each blank gets a CRM or Shopify value (customer name and first name, city, PIN code,
interest, brand, lead owner, this order's number, total, items and date, recorded sale) and an
optional fallback. Without a fallback, a missing value skips the message (never sends a half-empty
one). The builder shows the template with Meta's example values; **Preview** shows it filled for a
real lead or order.

## Sending rules (checked just before every message)

In this order; a failed check skips that message with a reason shown in Failures and skips:

1. **Still applies**: an order cancelled or refunded since, a lead closed or moved on, a follow-up
   moved, ordered again (cross-sell, win-back). The journey ends.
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
  An order placed before watching started is never followed, not even when it ships later. Two exceptions by
  design: a delivery made since then, and win-back, which looks at the last order's age.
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

## Shopping reminders

Abandoned checkout recovery, add-to-cart and browsing reminders. They use the same builder, approval,
journeys, limits and numbers as every other automation. Both server settings are empty by default:
nothing is received or stored until a brand is switched on there.

### Who can get one

- **Anonymous visitors can't be identified, and the CRM doesn't try.** Shopify's cart webhooks and
  website events carry no phone number.
- A **checkout** is known by the buyer's own phone number (the store sends it, signed), picked by the same
  rules as for orders ("Who gets a message about an order"): the checkout's contact phone, the billing
  phone or the Shopify customer's phone, never the delivery phone. When it isn't sure whose number it
  is, the checkout isn't kept and nobody is reminded; the store's delivery is noted as `buyer_unclear` or
  `no_buyer_phone`. If that only shows later, the number is removed, a waiting reminder ends, and
  browsers known through that checkout are forgotten. The greeting is the buyer's name, or the fallback.
  - **Guests:** Shopify's webhooks may bring no customer. A phone number typed as the checkout's contact then
    counts, also when the delivery has the same number, unless the billing name differs from the delivery
    name. The greeting is the fallback, as the only name may be the receiver's. A number that is only on the
    addresses, or came beside an email address as the contact, stays `buyer_unclear`.
- A **website visitor** is known only when (a) they entered their details at a checkout on that browser
  before, matched by the checkout's token, or (b) they are signed in to their customer account,
  matched by customer id and looked up in the store. Events of anyone else are dropped and never
  stored. A phone number or name in a website event is ignored.
- Being known isn't consent. Every reminder is marketing: only people with valid WhatsApp marketing
  consent for that brand (Audience) get it. Shopify's "email me with offers" tick is **not** WhatsApp
  consent. Until consent is collected on the website, most people will be skipped with "no consent".

### What arrives

| Feed | From | Keeps |
| --- | --- | --- |
| Checkouts | `checkouts/create`, `checkouts/update` webhooks (known by the token: Shopify sends no id since API 2026-04), and the catch-up (`abandonedCheckouts`, known by the id; see "One record per checkout") | Items, total, times, name, phone and recovery link (both encrypted), token as a hash; 90 days |
| Website events | The website code (a Shopify custom pixel) to `POST /api/v1/webhooks/storefront` | For known people only: the last product looked at and the cart; 60 days |

The website code sends product ids, quantities and an id the CRM can match, never contact details, and
nothing without marketing cookie consent. Product names, prices and links always come from the
store's own product list, never from the browser; products that aren't sold any more are left out.

### One record per checkout

A checkout can arrive from both the webhooks and the catch-up, and is kept once:

- **By its cart.** The cart's token is in the recovery link of both copies, and in the order. Only its hash
  is kept, and the database allows one open checkout per cart. Different carts are different checkouts,
  also for the same person and products. A cart used again after its purchase is a new checkout.
- **Without a link** (an app that may not read it): the same person and the same products, listed by Shopify
  at most 60 minutes after the webhook's start time. Each webhook copy is paired with one listed copy only.
- **Webhooks know best.** Shopify's list gives a start time that can be late, and reads fewer fields. So the
  list's copy adds its id, newer products and a completion, but never moves the times or replaces a
  known number. It removes the number when it shows that it isn't surely the buyer's; one typed as the
  contact (`byContact`), which the list can't read, only when the names show that it is for someone else.
- **A missing number comes back** from the list only when it is the Shopify customer's own and passes the
  buyer rules, and the list isn't older than the last webhook. A number that is only on an address never
  does. The quiet time before a reminder starts then; purchases, consent and limits are checked as always.

### Timing, sequences and overlaps

- The delay is the trigger's setting; more messages follow with Wait steps, e.g. 30 minutes, then
  Wait 6 hours, Send, Wait 12 hours, Send.
- **One journey per person and brand.** A checkout beats a cart, a cart beats browsing: the stronger
  one ends the weaker one ("replaced"). After a journey, no new one starts for `shoppingGapHours`
  (Settings, default 24 hours).
- **A purchase ends it at once**, and it is checked again right before every message. Counts as bought:
  an order with that phone (or the order's second phone), an order from that checkout, a completed
  checkout, the website's "bought" event, or a lead marked Sale. An emptied cart ends a cart reminder.
  - Any order placed after the checkout began counts, whatever was bought.
  - An order from the 60 minutes **before** the checkout's start time counts when it shares a product with
    the checkout: Shopify can list a checkout as open and begun after the order. Orders for other products,
    older orders and other people's don't count. So someone who buys and starts a second checkout for the
    same product within the hour gets no reminder about it.
- Do-not-contact, consent, daily and weekly limits, quiet hours (on by default here) and "ConvertWay
  checked" apply as everywhere.

### Links

`Link back to it` is the checkout's own recovery link; without one, a cart link that fills the same
products; for browsing, the product page. Only `https` links on the brand's own website or store are
ever used. Previews hide the key of a recovery link.

WhatsApp only lets a template fill in the **end** of a button's address. So the template needs a
"Visit website" button with a dynamic address starting with the brand's own website:
`https://www.<brand site>/{{1}}`. A button on another site (e.g. a ConvertWay short link) is refused:
the message is skipped with the reason, never sent with a broken link.

### Switching it on for a brand

Nothing here is done by a deployment alone. In this order, one brand at a time:

1. **Deploy** with both settings empty. The next catch-up fills in product addresses.
2. **Shopify app permissions** (Dev Dashboard → the store's app → Settings → Access requests):
   protected customer data with **all four fields** (name, email, phone, address). Granted on
   Springfit, Serta, Simmons and Durfi (seen 2026-12-28). From 1 January 2027 Shopify hides recovery
   links from apps without them, and its pages say an app a store made for itself also needs the
   **Grow plan or higher**. All five stores are on Basic, so links may stop although access is granted;
   the CRM then uses cart links by itself. Run `npm run shopify -- check` (reads only) after 1 January:
   it says whether checkouts and their links are readable. No new scope is needed: checkouts come with
   `read_orders`.
3. **Server settings** (`backend/.env`), then restart:
   ```
   SHOPIFY_CHECKOUT_STORES=<store>.myshopify.com
   STOREFRONT_TRACKING_KEYS=<brand>=<key>      # only for cart and browsing reminders
   ```
   A new key: `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`. It is public
   (it is in the website's code) and only names the brand. `WEBSITE_ORIGIN_BRANDS` must have the
   brand's website.
4. **Checkout webhooks:** `npm run shopify -- connect --store <store>.myshopify.com` adds them (the
   regular catch-up would too). **A store without API access (Amore):** in its admin, Settings →
   Notifications → Webhooks → Create webhook, "Checkout creation" and "Checkout update", format JSON,
   URL `<CLIENT_URL>/api/v1/webhooks/shopify`, the same API version as its order webhooks (any version
   works: older ones send an id, newer ones only the token).
5. **Website code** (cart and browsing only): WhatsApp → Automations → Shopping reminders → Website
   code shows it with the steps (Settings → Customer events → Add custom pixel, permission Required:
   marketing only).
6. **Check on the live store** with a colleague's own phone (see "Not confirmed by Shopify's
   documentation" below): the Shopping reminders card should say "Arriving" for both.
7. **Templates**: marketing templates on the brand's own account with the button address above,
   approved by Meta.
8. **Consent**: a way for shoppers to agree to WhatsApp marketing (Audience), or almost nobody
   qualifies.
9. **Dry run** for a few days: `WHATSAPP_AUTOMATIONS_MODE=dry_run`, brand and trigger on, automation
   approved and switched on as a dry run. Look at Journeys and at Failures and skips.
10. **Live**, only when approved: first switch off the same flow in ConvertWay **and** in any other app
    that sends cart or checkout messages (e.g. BiteSpeed), record it under "ConvertWay checked", then
    `WHATSAPP_AUTOMATIONS_MODE=live` and switch the automation on as live.

**Undo:** pause the automation (stops at once). To stop receiving: empty the two settings and restart,
disconnect the custom pixel, and remove the two checkout webhooks from the store. Emptying the setting doesn't
remove webhooks already in a store: their deliveries are then ignored and nothing is kept from them.

### Not confirmed by Shopify's documentation

To be seen on a real store in step 6, before any dry run is trusted:

- That the checkout token in a website event is the one in the checkout webhook. Shopify documents the
  website event's token as the order's `checkout_token`, and tells webhook readers to use `token` or
  `checkout_token` for the same checkout, but doesn't show the two side by side. If they differ,
  browsers aren't recognised by checkout (only signed-in customers are), and nothing wrong is sent.
- Whether "added to cart" reports the added or the total quantity. The cart page's own event corrects
  the quantity either way.
- The form of the customer id for signed-in customers in the pixel.
- That the cart's token in a checkout webhook is the one in the list's recovery link. Seen on Springfit's
  store (2026-12-28): the list's link and the order carry the same one (5 of 5 completed checkouts). No
  webhook with a phone number had arrived yet to compare. If it differs, a checkout could be kept twice;
  one journey per person and the purchase rules still hold.
- Whether opening a cart link replaces or adds to a cart that still exists on that browser.

Shopify's pages (read 2026-12-27): [abandonedCheckouts](https://shopify.dev/docs/api/admin-graphql/latest/queries/abandonedCheckouts),
[Web Pixels API](https://shopify.dev/docs/api/web-pixels-api),
[recovery links need all four protected fields](https://shopify.dev/changelog/posts/abandonedcheckouturl-now-requires-level-2-protected-customer-data-access),
[custom pixels](https://help.shopify.com/en/manual/promoting-marketing/pixels/custom-pixels/manage),
and on 2026-12-28 [no checkout id in webhooks](https://shopify.dev/changelog/posts/removed-checkout-id-from-checkouts-and-orders-webhooks),
[the plan needed for customer data](https://help.shopify.com/en/manual/apps/about-apps#custom-level2-pii-app).

### Limits

- **Amore** (no API access): checkouts by hand-made webhooks only, no catch-up of missed ones, no
  lookup of signed-in customers, products from the export file. That file has no size ids, so a size's price is only
  known when all sizes cost the same: cart and browsing templates for Amore mustn't use the price or the
  total (the message would be skipped as "missing value"). Checkout reminders have both, from the checkout.
- Website events can be faked by anyone who reads the page's code (e.g. with a guessed customer id).
  They can't name a phone number, a link or a price: the worst case is a reminder about one of the
  brand's own products to someone who agreed to marketing, within every limit, or a reminder left out.
  At most 900 requests per 15 minutes per address and 20 customer lookups a minute.
- Buying with a different phone number, on another device and without that checkout isn't recognised.
- Checkouts and known browsers take about 1 KB each and expire by themselves.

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
| `GET /shopping` (per brand: what arrives, last time; the website code only with manage) | view |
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
- `automation.shopping.js`: shopping reminders: who left what, one journey per person, purchases, links.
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

`backend/src/modules/integration/storefront/`: checkouts, known browsers, the website event address, the
website code (`pixel-code.js`) and links back (`storefront.links.js`).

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
A made-up shop on http://localhost:5294 (`automation-sandbox-store.js`) runs the real website code like
Shopify does and sends signed checkout and order webhooks; its "minutes pass" buttons move time on.

## Tests

`backend/tests/whatsapp-automations.test.js` (27 tests): the trigger catalog's honesty, permissions
and brand isolation, approval and switching on, orders through the real Shopify order code, webhook
replay and catch-up, concurrent workers, historical orders, consent and do-not-contact, frequency and
quiet hours, consent rechecked at send time, an opt-out ending the sequence, a late 131050,
cancelling what no longer applies, unconfirmed sends never retried, temporary retries,
restart recovery, billing locks, ConvertWay, lead triggers, keywords, dry runs, previews, delivery
tracking and a 10,000-order run.

`backend/tests/whatsapp-validation.test.js` (29 tests) covers replacing ConvertWay's sequences: cross-sell and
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

`backend/tests/whatsapp-shopping.test.js` (67 tests): signed checkouts in any order, the catch-up with and
without recovery links, the website code itself (anonymous visitors, cookie choice), who is known, forged
events, lookups limited, links, the three triggers live against a fake Meta, sequences, consent,
purchases by phone, token, cart, completion and sale, one record per checkout, orders placed before the
listed start time, guests without a Shopify customer, numbers the catch-up may bring back, one reminder at a
time, dry runs, setup and access.
Browser-tested the same way: from the made-up shop to both messages of a sequence, buying in between,
preview, website code, settings, building a cart reminder, desktop, mobile (390 px) and dark.

`backend/tests/whatsapp-convertway-parity.test.js` (23 tests): win-back (who crosses the line and when, bought again
by order or shop sale, consent, STOP, do-not-contact, brands apart, switches, dry run), cross-sell at once and beside a win-back, what it
suggests (by order, earlier purchases, stock), order delivered (several parcels, webhook and catch-up, old deliveries, stores switched off, Shopify
errors, readiness), and the template drafts.

**Performance** (in-memory MongoDB on a laptop): 10,000 new orders observed and enrolled in 11.3 s;
their 10,000 dry-run journeys ran in 94 s (about 9 ms each, every rule checked). Live sending is held
to `messagesPerMinute` (default 60) anyway.

## Limitations

- COD, out for delivery, birthday and anniversary need the
  integrations above.
- "Shipped" means Shopify's fulfilment status; there is no tracking number or courier status.
- Events while paused, or while off for over 2 hours, are not replayed.
- Journeys, messages and order states are kept (about 1 KB, 0.7 KB and 0.2 KB each, plus indexes).
  They grow only once automations run.
- One automation per brand and trigger.
- Conversions are last touch within 7 days.

### Who gets a message about an order

The buyer, or nobody. `integration/shopify/shopify.buyer.js` works out the buyer from the Shopify order (a
webhook or the catch-up) whenever it is saved:

- **Number:** the first valid one of the order's contact phone, the billing phone and the Shopify customer's
  phone. Never the delivery phone or the customer's default address.
  - The billing phone doesn't count when the billing name and the customer's name disagree.
  - A number that is also on the delivery address counts only when the customer's own name is the name on
    the delivery.
- **Greeting:** the CRM customer's name, only when it is the buyer's name and that name is sure. Otherwise
  the template's fallback ("there"), and no city or PIN code either.
- **Skipped, with the reason in the automation's log:** `no_buyer_phone` (none, or not valid),
  `buyer_unclear` (it may be the receiver's; also orders last changed before this was kept) and
  `buyer_not_on_customer` (the CRM customer holds other numbers; it keeps two).

The order stores only a keyed hash of the number, whether the name is the buyer's, and the reason (`buyer`).
The number itself is read from the customer (`customer/order-phone.js`).

Not detectable: a gift where every name and number on the order is the receiver's looks like the receiver's
own order. Shopping reminders pick the buyer by the same rules, plus one for guests ("Who can get one").

### Order delivered

- **Where the news comes from.** At every catch-up (`SHOPIFY_SYNC_MINUTES`, 3 hours) the CRM asks the stores in
  `SHOPIFY_DELIVERY_STORES` about orders that are fulfilled, not cancelled, placed in the last 60 days and not
  delivered yet. An order webhook whose parcels say "delivered" counts at once. The time is kept on the order
  (`deliveredAt`), once. Reading deliveries needs only `read_orders`; Shopify's fulfillment webhooks would
  need `read_fulfillments`, which the apps don't have.
- **Shopify has to know.** It follows only some couriers by itself; Blue Dart, Delhivery, XpressBees and "Other"
  aren't on [its list](https://help.shopify.com/en/manual/fulfillment/fulfilling-orders/single-fulfillment). For a
  shipment it doesn't follow, someone presses **Mark as delivered** on the order, or a courier or shipping app
  reports it. On 2026-12-31 none of Springfit's last 76 and Durfi's last 99 shipments had a delivery time.
  `npm run shopify -- check` shows how many of the last 50 shipped orders have one, and the automation's checks
  say when a store reported none in 30 days.
- An order counts when it is completely fulfilled and every parcel arrived; cancelled parcels don't count.
- The event is dated by the delivery: one from before the automation was switched on, or more than
  `freshnessHours` old when it is first seen, starts nothing. The order itself may be older than the watching.
- It is a utility message: no marketing consent needed, never to the do-not-contact list. Not sent when the order
  was cancelled or fully refunded since.
- **If nobody can mark deliveries:** use "Post-purchase feedback", some days after shipping, worded as a question
  ("Has your order arrived?"), not as a fact.

### Cross-sell and win-back

Two triggers, so a brand can have both, each with its own switch:

- **Cross-sell and repeat purchase** starts after the order is paid, 0 (at once) to 365 days later.
- **Win-back** starts when a customer's last order from the brand is N days old (default 60), if it was paid and not
  cancelled or refunded. A sweep every 10 minutes finds them, so people who ordered long before the automation
  existed are reached on the day they cross the line. Nobody who crossed it before it was switched on is.
  For a fixed time of day, set quiet hours to end then (e.g. 21:00–10:00).

Both are marketing, and both end when the person bought again: an order of the same customer or of the buyer's own
number, or a sale on their lead (at least 7 days after the order; an earlier one is usually that same order).

**Suggesting something they haven't bought.** Their messages can fill two template fields (Springfit only for now):
"What they haven't bought yet" (`suggest.category`, e.g. "pillows") and "Link to it" (`suggest.link`). One generic
template so fits every order. The list, its order and the words that tell a product's kind are in
`backend/src/constants/cross-sell.js`; `automation.suggest.js` picks the first kind that

- the person never bought from the brand: online orders (not cancelled or fully refunded), sales on their lead and
  warranties all count, and every kind in a bundle;
- the store sells now (an active product in the CRM's copy of the store's product list);
- makes sense: mattress protectors only with a mattress or topper, no topper to someone with a mattress.

Order for Springfit: pillows, mattress protectors, quilts, mattress toppers, cushions, mattresses. With nothing left,
nothing is sent ("Already bought everything we would suggest"). An unknown product name excludes nothing. Order updates
(utility) can't use the fields: the automation can't be switched on (check `suggestions`).

### Replacing ConvertWay's last flows

Built 2026-12-31. Nothing is switched on by a deployment. The texts to submit are in
[whatsapp-template-drafts/convertway-replacements.json](whatsapp-template-drafts/convertway-replacements.json)
(tested against Meta's rules); sent to Meta on 2026-12-31 with the wording the management chose.

| ConvertWay | Trigger and settings | Steps | Template |
| --- | --- | --- | --- |
| Springfit cross-sell (on order) | Cross-sell and repeat purchase, 0 days; quiet hours 21:00–09:00 | Send: first name with fallback "there", "What they haven't bought yet", button "Link to it" | `springfit_cross_sell` (marketing) |
| Springfit win-back (60 days, at 10:00) | Win-back, 60 days; quiet hours 21:00–10:00 | Send | `springfit_win_back` (marketing) |
| Durfi browsing (at once) | Product browsing reminder, 10 minutes or more; quiet hours 21:00–09:00 | Send | `durfi_product_reminder` (marketing) |
| Springfit order delivered (**stays off**, see below) | Order delivered; quiet hours 21:00–09:00 | Send | `order_delivered_28337` (utility, already approved): first name with fallback "there", order number |

**Order delivered stays off** until Shopify learns of deliveries (a courier link, or staff marking them): leave
`SHOPIFY_DELIVERY_STORES` empty. Without it nothing is asked or saved, and the automation can't be switched on, not
even as a dry run.

Different on purpose: only people with WhatsApp marketing consent get the first three; the cross-sell fits what was
bought (ConvertWay's says "Enjoying your Springfit mattress?" to every buyer, mostly of pillows); the win-back text promises no offer, because there is none; no pictures (one can be added in the editor).

**Durfi's website**, on top of "Switching it on for a brand": `SHOPIFY_CHECKOUT_STORES` and
`STOREFRONT_TRACKING_KEYS` each get Durfi's entry next to the ones already there, then the opt-out page, the
privacy policy text and the pixel, in that order.

## Changes

- **2027-01-01**: a cart or browsing reminder never gives another size's price. When the size isn't in the
  store's product list (Amore's exported one), the price and total are left out, unless every size costs the same.
  Before, the lowest price was used. Tests for a store without API access (webhooks only).

- **2026-12-31**: replacements for ConvertWay's last flows (`feature/convertway-parity`, not deployed).
  - New trigger **Win-back**, separate from cross-sell. It also reaches customers from before it was switched on.
  - Cross-sell can go out at once (0 days). Both now also end on an order by the buyer's own number and on a sale
    recorded on their lead; "Ordered again" in an If / else follows the same rule.
  - **Order delivered** is available, from Shopify's delivery times, for stores in `SHOPIFY_DELIVERY_STORES`
    (empty: off).
  - Cross-sell and win-back can suggest a kind of product the person hasn't bought (Springfit).
  - Template drafts for Springfit and Durfi.
  - The sandbox has Springfit too (its two templates, a product of each kind and buyers). Long example links wrap in
    the step editor.

- **2026-12-28**: guests are recognised by the number they type as the checkout's contact
  (`fix/guest-buyer-number`, not deployed). A real test on Springfit's store showed it: Shopify sent no
  customer, and once the delivery had the same number, the number was taken for a receiver's and removed. The
  catch-up knew the buyer but never put the number back; now it does when it is the customer's own. Gifts,
  numbers only on an address and unclear cases stay blocked.
- **2026-12-28**: one record per checkout, and no reminder after a purchase whatever start time Shopify lists
  (`fix/checkout-duplicates-purchases`, not deployed). Shopify's list dates checkouts late: the webhook's
  and the catch-up's copies were kept twice, and 50 of 308 Springfit checkouts were listed as open and begun
  up to 55 minutes after the same person had ordered the same product, so a reminder would have gone out.
  Copies now meet by their cart, and an order for one of the products shortly before counts as the purchase.
- **2026-12-28**: checkouts from Shopify's current webhooks are kept (`fix/shopify-checkout-reference`, not
  deployed). Since API 2026-04 they carry no id, only a token, and every one would have been refused, so no
  checkout reminder could start and no browser be recognised by its checkout. They are now known by
  their token, and the catch-up's copy (id, no token) is matched by phone and start time. Setup steps
  updated after looking at all five stores: permissions are in place, all are on the Basic plan.
- **2026-12-28**: shopping reminders go only to the buyer (`fix/checkout-reminder-recipient`, not deployed). A
  checkout's number could be the receiver's of a gift, and the greeting could be the name of a customer
  who merely has that number as their second one. Durfi's order confirmation is tested as a dry run with
  its own template.
- **2026-12-28**: messages about an order go only to the buyer (`fix/order-confirmation-recipient`). They
  went to the customer's main number, which for a gift could be the receiver's. See "Who gets a message
  about an order". A buyer without a name is no longer greeted "Online", and an order without a sure number
  starts a journey whose skipped message shows why.
- **2026-12-27**: final validation (`feature/marketing-final-validation`, not deployed). Three fixes:
  - Inactive leads: every check read the same oldest 200 leads, so with more than 200 in 30 days the rest
    never got a journey. Leads that already have theirs are now passed over.
  - A lead (or order) deleted while its journey waited before an If / else made the journey fail and
    retry forever. It now ends as "no longer applies".
  - "Ordered again" in an If / else counted cancelled orders; now it doesn't, like the check before sending.
- **2026-12-27**: **Shopping reminders** (branch `feature/whatsapp-commerce-automations`, not deployed):
  abandoned checkout, add-to-cart and browsing triggers, checkouts from Shopify, the website code, links
  back, one journey per person with a set gap, ended by a purchase. Off until `SHOPIFY_CHECKOUT_STORES`
  and `STOREFRONT_TRACKING_KEYS` are set. Correction: Shopify has no `read_checkouts` scope; checkouts
  come with `read_orders`.
  - All automations: a new order counts as a conversion only for the automation's own brand.
- **2026-12-27**: On a restart the engine stops after the journey in hand; the others it had claimed go on
  when their 60 s lease runs out.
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
