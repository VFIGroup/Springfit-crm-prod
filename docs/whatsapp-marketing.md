# WhatsApp marketing: how the modules work together, and going live

Templates, Audience & Segments, Campaigns and Automations are modules with their own docs. This one covers
what spans them: the menu, who does what, opt-outs, the safeguards, the database, and the steps to
put it live or take it back.

- [whatsapp-templates.md](whatsapp-templates.md): the template library, editor, sending from a chat.
- [whatsapp-audience.md](whatsapp-audience.md): contacts, consent, segments, tags, imports.
- [whatsapp-campaigns.md](whatsapp-campaigns.md): campaigns, approval, the sending engine, results.
- [whatsapp-automations.md](whatsapp-automations.md): messages sent when something happens.
- [whatsapp-pricing.md](whatsapp-pricing.md): what messages cost: rates, estimates, budgets.
- [whatsapp.md](whatsapp.md): chats, sending profiles and billing, AI assistant.

**Status:** Templates, Audience and Campaigns are live since 2026-12-26 with campaign sending off
(`WHATSAPP_CAMPAIGNS_MODE=off`). Consent management and Automations are joined on
`feature/whatsapp-final-integration` (2026-12-27), not deployed.

## The menu

One **WhatsApp** section: Chats, Templates, Campaigns, Automations, Audience & Segments (which has the
Consent tab), AI assistant (Developers; which has the Sending tab). Each page has its own permission. People with none of the marketing pages (sales
executives) keep the single **WhatsApp** item under Sales; nobody sees both.

## How the pieces connect

| Step | Owned by | Campaigns uses |
| --- | --- | --- |
| Template text, Meta's approval, header files | Templates | `providers/templates.js`: approved templates of the brand, read from the account the brand sends from |
| Who a person is, consent, do-not-contact, segments, imported files | Audience | `providers/audience.js` → `campaign-audience.service.js` |
| Which number, account and credentials | Sending profiles (`sending-profile.js`, `send-status.js`) | `sendGate()` before every batch |
| Chats and leads | WhatsApp inbox | a campaign message is added to the person's chat; a reply works as always |

Campaigns has no contact, consent or template records of its own. It keeps a copy of the approved
template and a frozen send list per campaign. There are no stand-ins: if a module has nothing to
offer, the campaign can't be built.

## Opting out

- A message that is only "STOP" (or one of the phrases in `opt-out.keywords.js`, English and Hindi)
  opts the person out **of that brand**, in the webhook itself, before the message is queued. The
  record keeps the words, the time and WhatsApp's message id. It also works on copies of chats that
  ConvertWay owns (standby).
- WhatsApp's own "stop promotions" (error 131050) is recorded as an opt-out too, whether it comes back
  on a campaign, a chat message, a staff template or a standby copy (one record per message), and so is
  the `user_preferences` webhook's `stop`. An undeliverable number (131026), the healthy-ecosystem limit
  (131049) and Meta's experiment (130472) are not. Table in
  [whatsapp-audience.md](whatsapp-audience.md#opt-out-signals-from-whatsapp).
- Consent is read again right before **each** message, after waiting for the rate limit. So a STOP
  counts for campaigns that are scheduled, paused, queued or sending.
- Nothing a customer writes opts them back in, and staff can't opt anyone in by hand. The only way back
  is the person's own "Yes" on a consent request sent in the chat after their opt-out (staff confirm the
  person asked). Website and Meta form ticks and imports never reverse an opt-out.
- The lead, the chat, staff replies and utility templates go on as before. Marketing templates sent
  by hand from a chat need valid consent: refused with `WHATSAPP_OPTED_OUT` after an opt-out and
  `WHATSAPP_NO_MARKETING_CONSENT` without consent.

## Roles

Nothing is granted automatically on the live database. Super Admin and Developer get every permission
at the next start. On a **new** database, Admin gets the template, audience and (view, approve, cancel)
campaign permissions of the table below, and Marketing gets `audience.view`.

**Recommended roles** (to be made or changed by hand in Admin → Roles):

| Permission | Marketing Executive | Marketing Manager | Campaign Operations | Admin | Brand Marketing (scope: team) | Sales, CCE, IVR, field |
| --- | :-: | :-: | :-: | :-: | :-: | :-: |
| `lead.view` | ✓ | ✓ | ✓ | ✓ | ✓ | as now |
| `whatsapp.templates` (write and submit) | | ✓ | | ✓ | | |
| `whatsapp.manage` (all chats, rates and limits) | | ✓ | | ✓ | | |
| `audience.view` | ✓ | ✓ | ✓ | ✓ | ✓ | |
| `audience.segment.create`, `.edit` | ✓ | ✓ | | ✓ | ✓ | |
| `audience.segment.archive` | | ✓ | | ✓ | | |
| `audience.import`, `audience.tag.manage` | ✓ | ✓ | | ✓ | ✓ | |
| `audience.suppression.manage` (opt-outs, do-not-contact) | | ✓ | | ✓ | | |
| `audience.consent.manage` (wording, request switches) | | ✓ | | ✓ | | |
| `audience.consent.import` (consent files) | ✓ | | | | | |
| `audience.consent.approve` (approve opt-in files) | | ✓ | | ✓ | | |
| `audience.export` | | | | ✓ | | |
| `audience.contact.reveal` | | | | ✓ | | |
| `campaign.view` | ✓ | ✓ | ✓ | ✓ | ✓ | |
| `campaign.create` | ✓ | | | | ✓ | |
| `campaign.approve` | | ✓ | | ✓ | | |
| `campaign.launch` | | | ✓ | | | |
| `campaign.cancel` | | ✓ | ✓ | ✓ | | |

- **Build, approve and launch sit with three different people.** The server also refuses an approval
  by whoever built or last changed the campaign, Super Admin included (Rates and limits → "Someone
  else approves").
- **Who can hand these roles out:** people can only give permissions they hold. No Admin may create or
  launch campaigns, so the Executive, Operations and Brand roles are assigned by a Super Admin.
- **`whatsapp.manage` is wide:** it opens every brand's chats. Give it only to people who may read them.
- **Brand limits come from the role's scope and the person's team:** a person with team scope in a
  Serta team sees only Serta campaigns, segments and contacts.
- `campaign.create` works without the Audience permissions (segments and files are only listed), but
  importing inside the wizard needs `audience.view` and `audience.import`.
- Nobody can opt people in by hand. Opt-in files are approved by a second person, never the uploader;
  keep uploading (Executive) and approving (Manager) apart.

## Safeguards

| Safeguard | Where |
| --- | --- |
| Sending profiles, independent billing lock, denied numbers, number and account mappings | unchanged files `sending-profile.js`, `send-status.js` |
| Independent brands only; no fallback to another account or brand | `sendGate()`; test "sends each of the five brands from its own number, account and token" |
| Campaigns off until switched on | `WHATSAPP_CAMPAIGNS_MODE`, default `off` |
| Automations off until switched on | `WHATSAPP_AUTOMATIONS_MODE`, default `off`, then per brand, per trigger and per automation |
| One consent rule for campaigns, automations and staff marketing templates | test "whatsapp-release" compares every consent state for all five brands |
| A ceiling on automation messages | `maxPerDay`, 500 in 24 hours by default |
| AI off by default, never answers a STOP | `modules/whatsapp/ai` unchanged; the inbox skips the AI for opt-out words |
| One message per person per campaign | unique index `campaign + phoneHash`; claims with an attempt id |
| Unconfirmed sends are never repeated | status `unknown`, settled only by Meta's report |
| Budget holds with several workers, retries and crashes | the message's cost is reserved in the same atomic update that checks the lease and the campaign's status |
| One rate per number, whatever the number of processes | `whatsappsendslots`, on the database's clock |
| Costs are never presented as Meta's bill | Estimated, Calculated, Reported by Meta and Invoice are kept apart ([whatsapp-pricing.md](whatsapp-pricing.md)) |
| An unknown cost can't pass a budget | no rate is `null`, never 0; a budget needs a rate for everyone |

## Database

### New collections and indexes

20 new collections (`_id` index not listed):

| Collection | Indexes |
| --- | --- |
| `audiencecontacts` | brand+phoneHash (unique), phoneHash, 16 more for lists, filters and scope |
| `audienceconsentevents` | contact+at, waMessageId (unique), brand+at |
| `audiencetags` | brand+nameKey (unique) |
| `audiencesegments` | brand+nameKey (unique), brand+status+updatedAt, status+updatedAt |
| `audienceimports` | brand+createdAt, createdAt |
| `audienceimportrows` | import+rowNumber (unique), import+phoneHash (unique), import+status+rowNumber, import+contact |
| `audiencesnapshots` | brand+createdAt, campaignRef |
| `audiencesnapshotrecipients` | snapshot+position (unique), snapshot+contact (unique) |
| `audiencesyncstates` | key (unique) |
| `whatsapptemplates` | accountId+metaId (unique), brand+status+name |
| `whatsapptemplatesyncs` | brand (unique) |
| `whatsapptemplatemedias` | brand+removedAt+createdAt, brand+sha256 |
| `whatsapptemplatedrafts` | brand+status+updatedAt |
| `whatsapptemplateevents` | brand+metaId+at, draft+at, accountId+action+at |
| `whatsapptemplatesendkeys` | key (unique) |
| `whatsappcampaigns` | brand+createdAt, status+schedule.at, status+lock.until |
| `whatsappcampaignrecipients` | campaign+phoneHash (unique), campaign+status+nextAttemptAt, attemptId, waMessageId |
| `whatsappsendslots` | none |
| `whatsappcampaignsettings` | key (unique) |
| `jobleases` | key (unique) |

New indexes on existing collections: `leads` (phoneHash; updatedAt+_id), `customers`, `orders` and
`whatsappconversations` (updatedAt+_id), and three on `whatsappmessages` (templates and campaigns).
All are built in the background on the first start. No existing document is changed or moved.

### Storage

Measured with `node scripts/whatsapp-perf.js`. Atlas's Free and Flex tiers count **uncompressed**
documents plus indexes; dedicated tiers use compressed disk space.

| What | Free / Flex count | On disk (dedicated) |
| --- | --- | --- |
| Audience contact | about 1.5 KB | about 0.5 KB |
| Campaign recipient (send list, snapshot, chat message) | about 2 KB, or 2.6 KB with a new chat | about 0.75 KB |
| Templates, segments, tags, settings | under 3 MB in total | under 2 MB |

### MongoDB Atlas: which tier

Audit of 2026-12-26 (read-only): 127 MB of the free tier's 512 MB used, about 3 operations a second,
growing about 70 MB a month before this release. This release adds about 55 MB at once and 20 MB a
month, so the free tier is full after about three and a half months (about five without it).

| Tier | Enough for |
| --- | --- |
| Free: 512 MB, 100 operations/s, no backups | this release with campaigns off, and small dry runs at 1 message/s, for a few months. Not live campaigns |
| Flex: 5 GB, 500 operations/s, daily backup | live campaigns at the default 5 messages/s (up to about 210 operations/s). **The minimum for live** |
| M10 dedicated: 10 GB, no such operation limit, configurable backups | larger or faster campaigns, point-in-time restore |

Each campaign message needs 18 operations and each delivery report 8 (up to three per message).
Moving from Free or Flex to a dedicated tier needs downtime, so choose with that in mind.

## Server

- **Processes:** one, as now (`instances: 1`). Leases, slots and the budget are in the database, so a
  second process would not send twice, but the CRM's rate limits and role cache are in memory: keep one.
- **Background jobs** added to the server process (each once; none runs while another round of it is
  running):

  | Job | Every | Does |
  | --- | --- | --- |
  | Template sync | 15 minutes | reads each brand's templates from Meta (read only) |
  | Audience sync | 1 minute; full rebuild once a day; segment counts every 15 minutes | contacts follow leads, customers, orders, chats |
  | Campaign engine | 2 seconds; 1 minute while the mode is `off` | starts due campaigns, sends running ones. While `off` it only pauses what still runs |

- **CPU:** about 2 ms per message and 0.8 ms per delivery report: a 10,000-person campaign costs about
  45 seconds of one core in total.
- **Two processes on one database** can't overlap: the audience and template syncs hold a lease
  (`jobleases`), and campaigns have their own. Still never start this code locally against the live
  database: it would sync with the wrong settings, and with campaigns off it pauses running ones.
- **Memory:** the first build and the daily rebuild touch about 430 MB with 36,000 leads and 470 MB with
  100,000 (they need far less; Node cleans up late). `max_memory_restart` is now `800M`, or pm2 could
  restart the API in the middle of a campaign. On the 2 GB server that leaves about 600 MB free at the
  very worst, plus 2 GB of swap.
- **Daily rebuild:** writes only the contacts that changed. The first build writes all of them (about
  36,000), so deploy outside office hours.
- **Speed** at 100,000 contacts, on a laptop with a local database: full rebuild 15 s, counting a
  10,000-person audience 0.24 s, freezing it 0.9 s, sending 396 a second with no limit set (fake
  Meta). Expect less with the database on Atlas; the limit you set is far lower anyway.

## Going live

### New settings

| `backend/.env` | Default | Meaning |
| --- | --- | --- |
| `WHATSAPP_CAMPAIGNS_MODE` | `off` | `off`, `dry_run` or `live` |
| `WHATSAPP_TEMPLATE_RATES` | empty: Meta's rate card | your own ₹ per message for India, everywhere a cost is worked out |

No other setting is new. The existing profile settings (`WHATSAPP_SENDING_MODES`,
`WHATSAPP_OUTBOUND_NUMBERS`, `WHATSAPP_MESSAGING_ACCOUNTS`, brand tokens and secrets, denied numbers)
stay exactly as they are. `WHATSAPP_APP_IDS` must have a brand's app id before that brand can submit
templates with a picture, video or PDF header.

**nginx:** the live site file allows 1 MB per upload, which refuses most header files. Copy the two new
`location` blocks (WhatsApp header files, audience imports) from `deploy/nginx/vfi-crm.conf` into
`/etc/nginx/sites-available/vfi-crm` **inside the HTTPS server block**, then
`sudo nginx -t && sudo systemctl reload nginx`. `deploy.sh` does not touch nginx.

**Recommended there too:** HTTP/2 on the 443 listener. Every open CRM tab holds two live connections
and a browser allows six per site on HTTP/1.1, so a third tab can stall.

### Steps

1. **Back up** the database (an encrypted `mongodump`, checked by restoring it somewhere else), and keep
   a copy of `backend/.env`. Note the running commit: `git -C /srv/vfi-crm rev-parse --short HEAD`.
2. Leave `WHATSAPP_CAMPAIGNS_MODE` unset (off). Deploy. There is no migration script: collections and
   indexes are made on start.
3. Check: `/health`; a test chat reply on one brand; an incoming message becomes a lead; WhatsApp → AI
   assistant → Sending shows the five brands unchanged; Templates lists each brand's own templates;
   Audience finishes its first build.
4. Update nginx. Then make the roles above by hand.
5. Collect consent: write each brand's wording (Audience → Consent → Wording & settings), ask in chats,
   and import evidence-checked opt-ins (approved by a second person). Everyone starts as Unknown, so the
   first campaign reaches nobody until this is done. Import ConvertWay's unsubscribes as an opt-out
   file first. Subscribe the `user_preferences` webhook field in Meta for each brand's app.
6. Check the rates in use (Campaigns → Rates and limits); enter one only if yours isn't Meta's. Keep 5 messages a second.
7. Set `dry_run`, restart, and run one campaign through every step.
8. After an explicit go-ahead: `live`, one brand, a handful of staff numbers, a small budget. Compare
   Meta's report and bill with the campaign's page before anything larger.

### Taking it back

- **Stop sending at once:** Pause on the campaign, or `WHATSAPP_CAMPAIGNS_MODE=off` and restart (running
  campaigns pause; chats, leads and staff replies carry on).
- **One brand misbehaves:** `<brand>=disabled` in `WHATSAPP_SENDING_MODES`. Never `legacy`. Incoming
  messages still arrive.
- **Back to the old code:** `bash /srv/vfi-crm/deploy/deploy.sh <the noted commit>`. The old code ignores
  the new collections, fields and indexes, so nothing has to be undone in the database.
  - The billing locks (`whatsappbrandsendings`), number statuses and all profile settings are read by
    both versions and are not changed by this release, so independent sending stays independent.
  - **The old code doesn't know about STOP.** Opt-outs already saved stay in the database, but new ones
    aren't recorded until the new code is back. It can't send campaigns either.
  - Leave the new collections in place: `audienceconsentevents` is the proof of consent and opt-outs.
- Restore the backup only if data was damaged; it would lose every lead since it was taken.

## Release of consent and automations

What changes for people on the day: a **marketing** template sent from a chat needs a valid opt-in
(nobody has one yet). Utility templates, replies, leads, orders, IVR and backups work as before. Super
Admin and Developer get the new permissions at the start; nobody else does. Everything new is off.

**Before**

1. Outside office hours. Note the running commit: `git -C /srv/vfi-crm rev-parse --short HEAD`.
2. A fresh backup: `sudo systemctl start vfi-backup.service`, then check it succeeded
   (`systemctl status vfi-backup.service`, or Developer → Backups).
3. In `backend/.env`: `WHATSAPP_CAMPAIGNS_MODE=off` stays; add `WHATSAPP_AUTOMATIONS_MODE=off`.
   Nothing else changes. No migration, no nginx change, no new package.

**Deploy:** merge into `main`, push, `bash /srv/vfi-crm/deploy/deploy.sh <commit>`. The restart takes
10 to 16 seconds; Meta and Shopify deliver again what arrives meanwhile.

**After**

1. `/health` answers; no errors in the log; memory as before (about 200 MB).
2. The five brands on AI assistant → Sending are independent, as before.
3. An incoming message arrives in its chat, and a Meta lead and a Shopify order arrive.
4. Automations and Campaigns say they are off; Consent → Wording & settings has automatic requests off.
5. The next night's backup succeeds.

**Taking it back:** `bash /srv/vfi-crm/deploy/deploy.sh <the noted commit>`. Nothing has to be undone in
the database: the old code ignores the new collections and fields. Leave them there (consent history is
proof). STOP keeps working in the old code. Its marketing templates ask for no opt-in, only for no
opt-out. Restore a backup only if data was damaged.

**Turning automations on later** (each needs an explicit go-ahead): opt-ins collected, rates entered,
ConvertWay's own automations listed per brand, templates approved, roles given. Then `dry_run`, one
brand and one trigger, a few days; then ConvertWay's matching message switched off by a person, the
check recorded, and `live` for that one trigger. Never both systems on the same trigger.

## Sandbox

`node backend/scripts/whatsapp-sandbox.js [leads]` starts everything on this computer: an in-memory
database, made-up people in the roles above, the five brands with made-up ids, templates, segments, an
import, and campaigns in every state. A fake Meta approves submitted templates after 8 seconds and
answers with delivery reports and a few STOP replies. Requests to any other host are refused, and it
won't start next to a `backend/.env`.

```
node backend/scripts/whatsapp-sandbox.js            # API on :5291
cd frontend && API_PROXY_TARGET=http://localhost:5291 npx vite --port 5290 --strictPort --host 127.0.0.1
```

Open `http://127.0.0.1:5290` rather than `localhost`: cookies ignore the port, so two CRMs on
`localhost` sign each other out. The script prints the sign-ins. `SANDBOX_ENV=test` turns the API's rate
limits off, for scripts that open many pages.

`node backend/scripts/whatsapp-perf.js [leads] [recipients]` is the benchmark behind the numbers above.

## Tests

`backend/tests/whatsapp-marketing.test.js` (20 tests on the real modules, Meta faked): template →
approval → import → segments → campaign → approval by someone else → schedule → ticks → analytics; all
five brands; STOP before, during and between sends; no re-subscribing; one rate per number; the budget
with several workers, timeouts and a dead worker; crash recovery; costs only from Meta's reports.

## Order confirmations: WhatsApp, not SMS

Management decided on 2026-12-28: new Shopify orders are confirmed on WhatsApp with the automation "Order
confirmation" (`order_created`). An SMS integration is not planned. ConvertWay's Durfi order SMS stays on
until the automation is switched on there; switching on is a separate decision.

Each brand has the approved Utility template `sms_app_order_create_updated…` (ends in `_28337` Springfit,
`_28338` Durfi, `_28340` Serta, `_28341` Simmons, `__28339` Amore) on its own account. Its blanks:

| Blank | Value | If empty |
| --- | --- | --- |
| 1 | Customer first name | "there" |
| 2 | This order's number | not sent |
| 3 | Brand name | (never empty) |
| 4 | This order's items | "see your order email" |

One message per order: the order is stored once, a journey is unique per automation and order, a message per
journey and step, and only one automation per brand can use the trigger. It goes to the buyer, never to the
receiver of a gift; when that isn't clear it is skipped and the reason is recorded: see "Who gets a message
about an order" in [whatsapp-automations.md](whatsapp-automations.md#who-gets-a-message-about-an-order).

## Changes

- **2026-12-28**: order confirmations go on WhatsApp, not SMS; the SMS requirements are gone from here.
- **2026-12-27**: final validation (`feature/marketing-final-validation`, not deployed): new
  `whatsapp-validation.test.js` and browser runs of campaigns, automations and file imports in the
  sandboxes. Fixes are listed in the campaign, automation and audience docs.
- **2026-12-27**: one pricing service for templates, campaigns, automations and analytics
  (`fix/whatsapp-pricing`, not deployed). See [whatsapp-pricing.md](whatsapp-pricing.md).

- **2026-12-27**: consent management, Automations and the Shopify retry fix joined on
  `feature/whatsapp-final-integration`; the steps to release them are above.

- **2026-12-26**: consent management: valid consent only from the person (WhatsApp "Yes", form ticks
  with known wording, approved opt-in files); no manual opt-in; marketing templates in chats need
  consent; 131050 and `user_preferences` handled the same way in chats and campaigns. Details in
  [whatsapp-audience.md](whatsapp-audience.md#collecting-consent).

- **2026-12-26**: Templates, Audience and Campaigns merged on one branch.
  - Campaigns uses the real modules; the stand-ins and `WHATSAPP_CAMPAIGNS_ALLOW_MOCK_SOURCES` are gone.
  - STOP opts out at once; consent is read before every message.
  - Rate limit, budget and leases moved to the database (safe with several workers).
  - One WhatsApp section in the menu, with AI assistant in it. On a new database Admin gets
    campaign view, approve and cancel, next to templates and the audience.
  - Costs are labelled as our calculation, not Meta's bill.
  - After the production audit: background syncs hold a lease, the daily rebuild skips unchanged
    contacts, and the campaign engine rests while campaigns are off.
  - Orbi's CRM help has a section each for templates, the audience and campaigns.
  - Fixed on the way:
    - several tabs reloading together no longer end the session, and pages no longer hang after a few
      full page loads (see [sign-in-and-activity.md](sign-in-and-activity.md));
    - imports of 500 rows with columns were refused by the API (10 KB limit) and header files by nginx;
    - the campaign page didn't show its header picture;
    - the wizard's Continue silently dropped an import that was still open.
