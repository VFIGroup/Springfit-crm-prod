# WhatsApp → Audience & Segments

Reusable audiences for WhatsApp Campaigns, automations and later marketing: everyone the CRM knows
for a brand, with tags, WhatsApp consent, a do-not-contact list, saved segments and CSV/Excel imports.
It sends nothing. Campaigns (another module) picks segments here and gets a fixed, consent-checked
list of recipients back ([Campaigns integration](#campaigns-integration)).

Page: **WhatsApp → Audience** (`/whatsapp/audience`), with tabs Overview, All contacts, Segments, Tags,
Imports and Suppression list. The segment builder is at `/whatsapp/audience/segments/new` and
`/whatsapp/audience/segments/:id`.

## Who uses it

Permissions (Roles → "WhatsApp audience"). Super Admin and Developer get them all automatically.
On a **new** database Admin gets all of them and Marketing gets `audience.view`. On the live database
nobody else gets them until an admin grants them in Roles (no automatic grant).

| Permission | Allows |
| --- | --- |
| `audience.view` | The page: contacts (phones masked), segments, tags, the suppression list, counts and previews |
| `audience.segment.create` | Create and duplicate segments |
| `audience.segment.edit` | Rename, change conditions, add and remove static members |
| `audience.segment.archive` | Archive and restore segments |
| `audience.import` | CSV/Excel imports, their reports |
| `audience.export` | CSV export of contacts (logged first, phones masked, 5 an hour, at most `LEAD_EXPORT_MAX_ROWS` rows) |
| `audience.tag.manage` | Create, rename, recolour and archive tags; tag and untag contacts |
| `audience.suppression.manage` | Record opt-outs (never opt-ins) and manage the do-not-contact list |
| `audience.consent.manage` | Consent wording (versions per brand and channel) and the consent request switches |
| `audience.consent.import` | Upload consent files: opt-outs (applied at once) and opt-ins with evidence (sent for approval) |
| `audience.consent.approve` | Approve or reject someone else's opt-in file; sees consent history and reports |
| `audience.contact.reveal` | Reveal one full phone number at a time (logged; without `lead.phone.view` it uses the same daily limit as lead and customer reveals) |

Fixing a campaign audience (snapshot) needs `campaign.create`. A snapshot can be read by whoever made it
and by people who see the whole audience.

**Scope.** Contacts follow the same rules as leads, using the person's latest lead for the brand:
own / team / region / all, IVR-desk leads only for people who use the desk, and after the fresh start
people without `lead.old.view` only see contacts whose lead belongs to the new start. Contacts with no
owner, team or region (customers, imports, unassigned leads) are visible to all-scope roles only.
People with a narrower scope get live counts of what they can see, never the whole brand's numbers.

## Contacts: where they come from

`AudienceContact` holds **one contact per brand + phone number**. It is built by
`audience.sync.js` from the CRM's own records and is an index over them, not a copy:

- **Leads** for that brand and number. The latest one (an open lead first, then the latest enquiry)
  gives the status, source, campaign, interest, owner, team, region, city and lead date.
  `leadCount` says how many leads the person has had for the brand.
- **The customer** with that number, when they belong to the brand (the customer lists the brand,
  has an order of the brand, or one of the brand's leads became them). Gives the name when there is
  no lead. **City and state always come as a pair from one place:** the lead's city, with a state only
  when the customer (or the import) has the same city ("New Delhi" and "Delhi" match); otherwise the
  customer's city and state; otherwise the import's. Leads have no state, so a lead in Noida whose
  customer record says Jaipur, Rajasthan shows "Noida" with no state, never "Noida, Rajasthan".
- **Orders** (online store, not cancelled) and **sales recorded on leads**: order count, total
  value, last purchase, and the products bought.
- **WhatsApp chats** with the brand's number: engagement (has messaged us / only we have messaged /
  no chat) and the last message from them.
- **Imports** and **do-not-contact entries** for numbers the CRM didn't know.

The phone number is **not** copied: it stays encrypted on the lead, customer or chat. Only an imported
or do-not-contact number that no lead, customer or chat has is kept on the contact (`phoneEnc`,
encrypted), and the sync clears it once one of them does. Every contact carries the masked number
(`phoneMasked`) and the blind index (`phoneHash`), like leads.

**Keeping up with the CRM.** The server runs the sync every minute: it reads leads, customers,
orders and chats changed since the last run (by `updatedAt` and `_id`, so a bulk update with one
timestamp is read in full, never skipped or read forever) and rebuilds the contacts of those numbers.
Once a day, and on the first start, it rebuilds everything (`rebuildAll`), which also removes
contacts whose lead was deleted or merged away. **Refresh** on the page runs it at once. Writes that
bypass Mongoose (`Model.collection.*`) don't touch `updatedAt`; the daily rebuild picks them up.

A contact with a consent decision or a do-not-contact entry is never removed, even when its lead is,
so an opt-out still holds when the person enquires again.

**Valid for WhatsApp.** `whatsappCapable` is true for valid mobile numbers (libphonenumber type
MOBILE or FIXED_LINE_OR_MOBILE). Landlines and invalid numbers are never eligible. Whether a number
is actually registered on WhatsApp can't be known without sending; the Campaigns module should treat
Meta's "not a WhatsApp user" error as a delivery failure.

## Eligibility

Defined once, in `audience.query.js`:

- **Reachable**: a mobile number, not opted out, not on the do-not-contact list.
- **Eligible** (for campaigns): reachable **and opted in**. Only eligible contacts are ever resolved,
  snapshotted or yielded to the sender. Staff marketing templates and automations use the same rule,
  with no exceptions: a landline is refused even with an opt-in.

When someone is left out, the first matching reason is used: do-not-contact (`suppressed`), opted
out (`opted_out`), not a mobile (`not_whatsapp`), no opt-in (`no_consent`).

## Consent and the do-not-contact list

Marketing consent is per brand and separate from everything transactional: replies in an open chat,
utility and authentication templates never need it. Only **marketing** sends (campaigns and staff
marketing templates in a chat) need **valid consent**.

- Everyone starts as **Unknown**. Leads, purchases, incoming WhatsApp chats and imports of contacts
  never opt anyone in.
- **Valid consent** = `consent.status: opted_in` **and** an opt-in source the CRM collected itself
  (`OPT_IN_SOURCE_KEYS`): `whatsapp_button` (the person tapped "Yes" on a consent request),
  `website_form` or `meta_lead_form` (they ticked a box whose wording version the CRM knows), or
  `consent_import` (an evidence-checked file a second person approved). Anything else counts as no
  consent (`no_consent`), wherever eligibility is decided (`audience.query.js`, campaign preview and
  snapshots, the marketing template check).
- **Staff can only record opt-outs** (`POST /contacts/consent` accepts `status: opted_out` only; an
  opt-in is a validation error). Manual and bulk opt-in were removed.
- **Opt-outs win**: an opt-in is written with a "not opted out" condition in the same update, so a
  STOP arriving at the same moment always wins. Website, Meta and import opt-ins never reverse an
  opt-out: they are kept in the history as refused (`outcome`). The only way back is the person's own
  "Yes" on a consent request **sent after** their latest opt-out (staff must confirm the person asked;
  a newer STOP moves the opt-out time on, and Meta's second-precision timestamps get a one-second margin).
- The **do-not-contact list** (suppression) is separate from consent: a suppressed contact is never
  eligible, even when opted in. Numbers can be suppressed by picking contacts, by pasting up to 1,000
  numbers (for one brand or all five; unknown numbers are kept so the block holds when they arrive), or
  by a do-not-contact import. Lifting suppression needs a note and doesn't opt anyone in.
- Every change is an `AudienceConsentEvent` (append-only: updates are refused by the model) with
  structured evidence: when it was given (`capturedAt`), source, channel, brand, the exact wording and
  its version, a reference id (WhatsApp message id, website submission, Meta lead, file row). The
  contact window and Consent → History show it.

### Opt-out signals from WhatsApp

Checked against Meta's documentation on 2026-12-26 (error codes, `user_preferences` webhook, marketing
template buttons); `opt-out.signals.js` is the one place they're handled, for chats and campaigns alike:

| Signal | Effect |
| --- | --- |
| A message that is only a stop request (`opt-out.keywords.js`, incl. "Unsubscribe from Promos" / "… from All" quick-reply taps) | Opted out (`whatsapp_stop`), from the webhook, once per message id |
| Error **131050** (the person stopped marketing messages from this business) on a chat message, a staff template, a standby copy or a campaign | Opted out (`whatsapp_preference`), key `pref.<message id>` so chats and campaigns record it once; never retried |
| `user_preferences` webhook, `marketing_messages` → `stop` | Opted out (`whatsapp_preference`) |
| `user_preferences` → `resume` | Noted in the history only: **not** consent |
| 131049 (healthy-ecosystem limit), 130472 (experiment), 131026 (undeliverable), 130403, 131066 | Not opt-outs |

The `user_preferences` field must be subscribed on each brand's app in Meta before those webhooks
arrive (a Meta change, not done). START or "yes I want offers" typed in a chat never opts anyone in.
More in [whatsapp-marketing.md](whatsapp-marketing.md#opting-out).

## Collecting consent

Three ways, each with versioned wording kept per brand (`AudienceConsentWording`; saved wording is
never edited, a new save is version n+1 and retires the old one). Wording must name the brand, say
WhatsApp and say how to stop; buttons are at most 20 characters and can't be "Stop".

- **WhatsApp consent request** (`consent-prompt.service.js`): in an open chat (within 24 h of the
  person's last message), "Ask for marketing consent" sends the brand's wording as an interactive
  message with two reply buttons (`consent.yes.<id>` / `consent.no.<id>`), from the brand's own number.
  "Yes" opts in with the wording version and the tap's message id; "No" is remembered (`declinedAt`);
  the first answer counts; answers after 7 days, or from another number or brand, don't count. One
  waiting request per person. Switches per brand (Consent → Wording & settings): staff requests (on by
  default), **automatic requests (off by default**; asks quiet chats staff answered, ≥15 minutes after
  the last message, at most 20 a minute, never twice within the waiting period, default 30 days).
- **Website forms** (`consent-capture.service.js`): the capture script (`website/lead-capture.js`) finds
  the consent box by itself: a tick box whose text mentions WhatsApp and how to stop, in the site's own
  forms, SK Form Builder and Nerdy forms. It sends `consent: { whatsapp, text: "<words next to it>" }`
  apart from the fields. It counts only if the visitor ticked the box (a pre-ticked box never counts)
  and the words are exactly one of the brand's `website_form` wordings; a form may send the `version`
  too. Reference `website:<submission id>`.
  - **SK Form Builder** (Springfit's contact form has a box since 2026-12-28) draws its forms in a
    closed shadow root, so the script can't see the box on the page. It reads the answer from SK's own
    submission instead (`api/saveResponse`: the box's words with `true` or `false`), and only when the
    form's settings on the page (`script[sk-forms]`) have that box and don't tick it from the start.
    Unfinished forms (`api/partialResponse/save`) never count. If SK changes any of this, leads still
    arrive, without consent. Fixed 2026-12-28; ticks from before the fix is live were not recorded.
    Older SK forms (Durfi's "Custom Mattress" and "Warranty Registration") list their fields in the
    settings without pages; both layouts are read.
- **Meta lead forms**: the lead is read with `custom_disclaimer_responses`; a ticked checkbox counts
  when a `meta_lead_form` wording with that checkbox key (and that form, or any form) was active when
  the lead was submitted. Reference `meta-lead:<lead id>`.

Website and Meta consent belongs to **the number typed in the form**, never to another number on the
lead: after a merge, the lead's main number may be a different one.

A consent problem never fails a lead: capture errors are logged and the lead goes on. If Meta refuses
the checkbox field (`custom_disclaimer_responses`), the lead is read again without it.

### Wording for each brand

Prepared 2026-12-28. Copy it exactly: the words next to a website box must be
the same as the saved wording, or its ticks don't count. Buttons of the WhatsApp request: “Yes, send
offers” and “No, thanks”. The tick box is optional and never pre-ticked. `tests/consent-capture.test.js`
reads this table.

| Brand | WhatsApp request | Website and Meta tick box |
| --- | --- | --- |
| Durfi | Would you like to receive offers, product updates and shopping reminders from Durfi on WhatsApp? You can reply STOP at any time to stop these messages. | Yes, I would like to receive offers, product updates and shopping reminders from Durfi on WhatsApp. I can reply STOP at any time to stop these messages. |
| Springfit | Would you like to receive offers, product updates and shopping reminders from Springfit on WhatsApp? You can reply STOP at any time to stop these messages. | Yes, I would like to receive offers, product updates and shopping reminders from Springfit on WhatsApp. I can reply STOP at any time to stop these messages. |
| Serta | Would you like to receive offers, product updates and shopping reminders from Serta on WhatsApp? You can reply STOP at any time to stop these messages. | Yes, I would like to receive offers, product updates and shopping reminders from Serta on WhatsApp. I can reply STOP at any time to stop these messages. |
| Simmons | Would you like to receive offers, product updates and shopping reminders from Simmons Beautyrest on WhatsApp? You can reply STOP at any time to stop these messages. | Yes, I would like to receive offers, product updates and shopping reminders from Simmons Beautyrest on WhatsApp. I can reply STOP at any time to stop these messages. |
| Amore | Would you like to receive offers, product updates and shopping reminders from Amore Mattress on WhatsApp? You can reply STOP at any time to stop these messages. | Yes, I would like to receive offers, product updates and shopping reminders from Amore Mattress on WhatsApp. I can reply STOP at any time to stop these messages. |

Before saving a WhatsApp request wording, switch “Staff can ask in chats” off for the brand if staff
shouldn't start yet: it is on by default and works as soon as there is wording.

### Consent imports

`consent-import.service.js`, Consent → Consent imports. Rows are checked on the server (500 at a time),
numbers stored encrypted and wiped after applying.

- **Opt-outs** (e.g. ConvertWay unsubscribes): mobile number, optional date and note. Applied as soon
  as the uploader submits; numbers not in the CRM yet are kept opted out.
- **Opt-ins with evidence**: every row needs the mobile number, when they opted in (not in the future,
  not older than two years), how (`checkout_checkbox`, `website_form`, `popup_form`, `lead_form`,
  `whatsapp_button`, `whatsapp_message`, `store_form`), the exact words they agreed to (naming the brand
  and WhatsApp) and "pre-ticked: no"; optional reference. People already opted out or on do not contact
  are marked and never imported. The file then waits for **someone else** with `consent.approve`
  (`APPROVE_OWN_IMPORT` otherwise), who approves (applied in the approver's name) or rejects with a
  reason. Anyone who opts out or is blocked while the file waits is skipped.

## Segments

A segment belongs to one brand. Each has a name (unique among the brand's active segments), a
description, a type, counts (contacts and eligible, for the whole brand, with when they were
calculated), who made it and when, the last change, and Active / Archived.

- **Static**: members picked in All contacts (or "everyone matching" the list's filters), added in
  the builder from conditions ("Add matching contacts"), or added by an import. Membership is stored
  on the contacts (`staticSegments`) and stays until edited. A contact can be in 200 static segments.
- **Dynamic**: saved conditions, worked out again on every count, preview, contact window and campaign
  audience, so membership follows the CRM.

Counts are recalculated on save, on **Recalculate**, when a snapshot is made, and every 15 minutes.

### The builder

Groups of rules joined by AND or OR, nested up to 3 levels, at most 25 rules and 100 values per list.
The live count and the first page of matching contacts update as you type (debounced 400 ms).
Conditions are checked and normalised by `segment.compiler.js` (only known fields with their own
operators; text is lower-cased and matched with escaped regular expressions; dates are IST days).
A count or preview that takes more than 8 s stops with `QUERY_TOO_SLOW`.

### Data behind each filter

| Filter | Stored as | From |
| --- | --- | --- |
| City | `cityKey` | Lead city, else customer city, else imported city |
| State | `stateKey` | Customer state, else imported state |
| Pincode | `pincode` | Lead, else customer |
| Lead source | `leadSource` | Latest lead |
| Campaign source | `campaignKey` | Latest lead's Meta / Google campaign name |
| Lead status, Lead type | `leadStatus`, `leadType` | Latest lead |
| Assigned executive, Assigned team | `assignedTo`, `team` | Latest lead |
| Product interest | `interestKey` | Latest lead's interest (free text) |
| Lead created | `leadCreatedAt` | Latest lead's `receivedAt` |
| Last interaction, Days since last interaction | `lastInteractionAt` | Latest of: enquiry, call, lead activity, WhatsApp message, purchase |
| WhatsApp engagement, Last WhatsApp message from them | `waEngagement`, `waLastInboundAt` | The brand's chats |
| Has bought, Product bought, Last purchase, Order count, Total purchase value | `orderCount`, `purchasedProducts`, `lastPurchaseAt`, `totalSpent` | Store orders (not cancelled) + sales on leads |
| Tags | `tags` | Audience tags (this brand's only) |
| WhatsApp consent | `consent.status` | Audience consent |
| Known from | `origins` | lead / customer / WhatsApp chat / imported / do-not-contact entry |

**Missing data (not offered as filters):**

- **State for leads**: leads have city and pincode only. State comes from customer records and
  imports. A pincode → state lookup would fill it for leads.
- **Product interest** is free text, so it's matched with contains / equals, not a product list.
- **Customer tags** in the CRM don't exist outside this module: "Tags" are the audience's own.
- **Message read / reply rates** (true WhatsApp engagement) need per-message analytics from
  Campaigns; today engagement is only "has messaged us", "only we have messaged" and dates.
- **Products bought in store** are only known when a sale on a lead or a store order records them
  (customer imports' purchases become warranties, not orders, and aren't counted).
- **A customer's second number** (`altPhone`) isn't a separate contact.

## Imports (CSV and Excel)

1. Pick the brand (required), the file (.csv or .xlsx, read in the browser, up to 50,000 rows), the
   country for numbers without a code, and optionally: tags for everyone, a static segment to add
   them to, or "this is a do-not-contact list" (needs `audience.suppression.manage`).
2. Map the columns (mobile number is required; name, city, state and tags are optional). A sample
   file is on the page (`GET /imports/sample.csv`).
3. The rows are sent in chunks of 500 and checked: number normalised to E.164 (with the chosen
   country), invalid rows, duplicates within the file (by number), and how each number is already
   known (audience contact, lead, customer or new). Cells starting with `=`, `+`, `-` or `@` are cleaned
   and flagged; nothing in a file is ever evaluated. Unknown tag names are flagged, not created.
4. The preview shows the counts and every problem row. **Import** then runs in the background with a
   progress bar.
5. A known number keeps its lead / customer details; the file's name, city and state are only used
   where the CRM has none. New contacts start **Unknown** for consent, existing consent is never
   changed (except opting everyone out in a do-not-contact import). **No leads are created.**
6. **Kept columns** (optional, up to 10): other columns, such as a coupon code, for personalising a
   campaign. They are encrypted and deleted after 30 days. A colleague's import can be used in a
   campaign only by all-scope roles.
7. When it's done, the numbers kept on the import rows are wiped. The **error report** (CSV) lists
   every row not imported or imported with warnings, with masked numbers.

## Tags

Brand-specific (a Springfit tag never goes on a Serta contact), one of the seven palette colours (so
they follow every theme), 200 per brand, 50 per contact. Rename and recolour any time. Archiving hides
a tag from pickers and imports but leaves it on contacts and in conditions until removed. Tag one
contact from its window, or many from All contacts (picked, or everyone matching the filters).

## Campaigns integration

For the WhatsApp Campaigns module. Base: `/api/v1/whatsapp/audience`. All need `audience.view` and
are limited to the caller's scope and to one brand. **No phone numbers in any response**: contacts are
identified by `contactId` (AudienceContact), `leadId` and `customerId`, with the masked number.

| Call | Body / query | Returns |
| --- | --- | --- |
| `GET /campaign/segments?brand=` | | `{ segments: [{ id, name, description, type, brand, counts: { contacts, eligible }, calculatedAt, updatedAt }] }` (active only) |
| `GET /campaign/segments/:id` | | `{ segment }` with live counts for the caller, conditions and labels |
| `POST /campaign/preview` | `{ brand, segmentIds[], excludeSegmentIds[] }` | `{ counts: { matched, duplicates, perSegment[], excludedBySegment, optedOut, noConsent, suppressed, notWhatsApp, recipients } }` |
| `POST /campaign/resolve` | `{ brand, segmentIds[], excludeSegmentIds[], after?, limit? (≤1000) }` | `{ recipients: [{ contactId, leadId, customerId, phone (masked) }], nextCursor }` eligible only, by contact id |
| `POST /campaign/snapshots` (+ `campaign.create`) | `{ brand, segmentIds[], excludeSegmentIds[], campaignRef? }` | `{ snapshot: { id, brand, campaignRef, segments, excludeSegments, definition, counts, createdBy, createdAt } }` |
| `GET /campaign/snapshots/:id` | | `{ snapshot }` |
| `GET /campaign/snapshots/:id/recipients?after=&limit=` | position cursor | `{ recipients: [{ recipientId, position, contactId, leadId, customerId, phone (masked) }], nextCursor }` |
| `GET /campaign/snapshots/:id/recheck?after=&limit=` | | `{ recipients: [{ …, sendable, reason }], summary: { sendable, skipped, reasons }, nextCursor }` |
| `GET /campaign/snapshots/:id/summary` | | `{ recipients, sendable, skipped: { opted_out, suppressed, no_consent, not_whatsapp, removed } }` |

- `matched` is the union of the chosen segments (each person once); `duplicates` is how many
  memberships were folded away; exclusions apply after the union, then eligibility.
- **Snapshot**: first brings the audience up to date with the CRM (`catchUp()`), works out every
  dynamic segment again, de-duplicates, applies exclusions and eligibility, and stores the recipients
  in a stable order. Snapshots and their recipients can't be changed (the models refuse updates) and
  keep the segments' definitions as they were. At most 20 segments and 500,000 recipients.
- **Before sending, recheck.** Consent and do-not-contact may change after the snapshot. In the server,
  the sender should use (from `#modules/audience/campaign-audience.service.js`):
  - `sendableRecipients(snapshotId, { batchSize, after })`: an async generator that re-checks
    consent and do-not-contact batch by batch and yields
    `{ recipientId, position, contactId, leadId, customerId, brand, phone }` (`phone` is E.164, read
    from the lead / customer / chat that still holds the contact's number). Never send `phone` to a
    browser or a log.
  - `checkSendable(contactId)`: `{ sendable, reason }`, the last check right before one message.
- Errors: 400 `NO_SEGMENTS`, `TOO_MANY_SEGMENTS`, `SEGMENT_WRONG_BRAND`, `SEGMENT_ARCHIVED`,
  `AUDIENCE_TOO_LARGE`, `QUERY_TOO_SLOW`; 404 for an unknown segment or snapshot; 403 without the
  permissions.
- Not here (Campaigns owns it): sending, templates, scheduling, rate limits, delivery tracking,
  marking a recipient as sent.

## Consent for automations

The contract for the WhatsApp Automations module (abandoned-cart reminders, promotional follow-ups,
re-engagement, and any other marketing message the CRM sends without a person pressing Send). One
server-side module, no HTTP: `#modules/audience/marketing-consent.js`. It uses the same rule as
campaigns (`checkSendable`) and staff marketing templates (`marketingBlock`), so all three always
agree. Tests: `backend/tests/whatsapp-consent-automation.test.js`.

| Export | What it does |
| --- | --- |
| `sendMarketingWithConsent({ brand, e164 \| phoneHash, purpose, ref?, send })` | Checks consent right now, calls your `send()` only if allowed, handles a 131050 refusal. Returns `{ status: 'sent', result, consent }`, `{ status: 'skipped', reason, message }` or `{ status: 'opted_out', reason: 'opted_out', error }`. Any other send error is thrown unchanged. |
| `checkMarketingConsent({ brand, e164 \| phoneHash })` | `{ allowed, reason, message, contactId, consent, checkedAt }`. `consent` is `{ status, source, givenAt, wordingVersion, reference, optedOutAt }` or null. Reads the database on every call (no cache). |
| `handleMarketingRefusal({ brand, e164 \| phoneHash, code, waMessageId?, ref? })` | For a failure reported later (a status webhook): 131050 opts the person out, once per `waMessageId`, and returns true. Any other code returns false and changes nothing. |
| `MARKETING_PURPOSES` | `abandoned_cart`, `promotional_follow_up`, `re_engagement`, `other_marketing`. |
| `MARKETING_BLOCK_REASONS` | `suppressed` (do-not-contact list), `opted_out`, `not_whatsapp` (not a mobile number), `no_consent`, `invalid_number`. |

Rules Automations must keep:

1. **Check at send time, not only when planning.** Every automated marketing message goes through
   `sendMarketingWithConsent` (or `checkMarketingConsent` in the same job, immediately before the
   send). A check when the flow starts or a step is queued may skip people early, but it never
   replaces the send-time check: a STOP can arrive between a cart being abandoned and the reminder.
2. **These purposes are always marketing**, whatever category the template has: abandoned cart,
   promotional follow-up, re-engagement (Meta also treats cart reminders as marketing). A utility
   template doesn't make a promotional message transactional.
3. **Not for transactional messages or replies.** Order, delivery and warranty updates, sign-in codes
   and replies inside a customer-service chat don't need marketing consent and don't call this. They
   must not carry offers.
4. **Per brand.** Consent for one brand never covers another brand, even for the same number.
5. **Each step of a sequence checks again.** After `opted_out` or `suppressed`, end the sequence for
   that person. After `no_consent`, skip the marketing step and don't retry it (the person's consent
   only changes through the Audience module).
6. **131050**: a send that fails at once is handled by `sendMarketingWithConsent` (attach the
   WhatsApp message id to the error as `error.waMessageId` when you have one). A failure reported
   later by a status webhook is handled by the existing chat status handling when the message is
   stored as a `WhatsAppMessage`; otherwise call `handleMarketingRefusal` with the `waMessageId`.
   Never retry a 131050. Other codes (131049, 130472, 131026, 130403, 131066) are delivery problems:
   follow your own retry rules, and consent stays as it is.
7. **Automations never write consent.** No `recordOptIn`, no `setConsent`, no consent requests of
   their own. Consent comes only from the person: a WhatsApp "Yes", a website or Meta form tick, or an
   approved import, all owned by this module. Automatic consent requests stay in the Audience module
   (off by default).
8. **No phone numbers in logs or stored results.** Keep `contactId`, `reason` and `ref` (e.g.
   `automation:<flowId>:<stepId>`); `ref` is saved with an opt-out so the history shows where it came
   from.
9. Not covered here (Automations owns it): its own on/off switch (off by default), quiet hours,
   frequency caps, the 24-hour window and template choice, and delivery tracking.

## API

Everything under `/api/v1/whatsapp/audience` (`audience.view`, never cached):

- `GET /config`: fields and operators for the builder, consent statuses and sources, suppression
  reasons, tag colours, import fields and countries, limits, people / teams / tags for pickers.
- `GET /overview?brand=`: totals (contacts, WhatsApp-capable, reachable, eligible, opted in / out /
  unknown, do-not-contact, segments, tags, imports), growth (30 days, last 7 / 30 days, change on the
  30 before), brands, origins, newest contacts, sync status. `POST /sync`: refresh now.
- `GET /contacts?brand=&q=&consent=&tag=&origin=&segment=&eligibility=&suppressed=&sort=&dir=&page=&limit=`
  (`q`: a number finds by phone, text by name; `sort`: lastInteraction, added, name, totalSpent,
  orderCount). `GET /contacts/:id` (details, tags, static and dynamic segments, consent history).
  `POST /contacts/:id/reveal`. `POST /contacts/export { filters, reason }`.
  `POST /contacts/tags { brand, contactIds | filter, add[], remove[] }`.
  `POST /contacts/consent { contactIds, status: 'opted_out', source, evidence }` (opt-outs only).
- `GET /suppression?brand=&q=&kind=suppressed|opted_out|all`.
  `POST /suppression { contactIds | brand ('all' too) + phones[] + defaultCountry, reason, note }`.
  `POST /suppression/lift { contactIds, note }`.
- `GET /segments?brand=&status=&type=&q=&sort=`, `POST /segments/preview { brand, type, conditions |
  segmentId, page, limit, sort, dir }`, `POST /segments { brand, name, description, type, conditions |
  contactIds | filter }`, `GET|PATCH /segments/:id`, `POST /segments/:id/duplicate|archive|restore|recalculate`,
  `POST /segments/:id/members { action: add|remove, contactIds | filter | conditions }`.
- `GET /tags?brand=&status=&q=`, `POST /tags`, `PATCH /tags/:id { name, color, description, archived }`.
- `GET /imports`, `POST /imports`, `GET /imports/:id`, `POST /imports/:id/rows { rows[≤500] }`,
  `POST /imports/:id/commit`, `POST /imports/:id/cancel`, `GET /imports/:id/report.csv`,
  `GET /imports/sample.csv`.
- Consent: `GET /consent/analytics?brand=&days=7|30|90`, `GET /consent/events?brand=&kind=&source=&to=&from=&until=`
  and `GET /consent/events.csv` (`audience.export`, logged, numbers masked), `GET /consent/prompts`
  (history, analytics evidence and requests need a whole-audience scope or `consent.manage` /
  `consent.approve`); `GET|POST /consent/wordings`, `POST /consent/wordings/:id/retire`,
  `GET /consent/settings`, `PATCH /consent/settings/:brand { manualPrompts, autoPrompts, cooldownDays }`;
  `GET|POST /consent/imports`, `GET /consent/imports/:id`, `POST /consent/imports/:id/rows|submit|cancel|approve|reject`,
  `GET /consent/imports/:id/report.csv`, `GET /consent/imports/sample.csv?kind=`.
- In the chat (`/api/v1/whatsapp`, same permission as replying): `GET /leads/:leadId/consent`
  (status, whether it can be asked and why not, the wording), `POST /leads/:leadId/consent { resubscribeRequest }`.
- The Campaigns calls above.

## What's stored

New collections (`modules/audience/audience.model.js`): `audiencecontacts`, `audienceconsentevents`
(append-only), `audiencetags`, `audiencesegments`, `audienceimports`, `audienceimportrows` (numbers
wiped after the import), `audiencesnapshots` and `audiencesnapshotrecipients` (immutable),
`audiencesyncstates`. Consent (`consent.model.js`): `audienceconsentwordings`, `audienceconsentsettings`,
`audienceconsentprompts`, `audienceconsentimports`, `audienceconsentimportrows`. Contacts' `consent`
and the events gained `channel`, `wording`, `wordingVersion`, `reference`, `capturedAt` (events also
`wordingText`, `outcome`; contacts `promptedAt`, `declinedAt`).

New indexes on existing collections, for the sync: leads `{ phoneHash: 1 }` and
`{ updatedAt: 1, _id: 1 }`; customers, orders and WhatsApp conversations `{ updatedAt: 1, _id: 1 }`.
They build in the background on the first start after deploy.

New audit actions: `audience.segment_create`, `segment_update`, `segment_archive`, `members_update`,
`tag_update`, `contact_tags`, `import`, `export`, `consent_update`, `suppression_update`,
`contact_reveal`, `snapshot_create`, `consent_wording`, `consent_settings`, `consent_prompt`, `consent_import` (Activity logs → "Data access and exports"). Audience reveals
count towards the shared daily reveal limit (`audit/reveal-limit.js`).

## Performance

`node scripts/whatsapp-perf.js [leads] [recipients]` seeds synthetic data in a throwaway in-memory MongoDB (never a
real one) and times the main operations. With 100,000 leads (≈102,000 contacts, 20,000 customers,
30,000 orders, 10,000 chats) on a laptop: full build ≈ 30 s (daily, in the background), catch-up
after 2,000 lead changes ≈ 0.5 s, overview ≈ 0.4–0.6 s, contacts pages 10–140 ms, segment previews
30–70 ms, campaign preview ≈ 60 ms, snapshot of a whole brand ≈ 0.3–1 s.

## The page

In the menu under **WhatsApp → Audience**, for anyone with `audience.view`. Unlike Chats, it shows
even before a WhatsApp number is connected. The brand picker and the tab are kept in the address
(`?brand=&tab=`), so links and Back keep them.

- **Overview**: unique contacts, reachable on WhatsApp, opted in (and eligible), opted out (and on
  the do-not-contact list), saved segments, contacts added in 30 days against the 30 before; a daily
  growth chart; the consent split and where contacts come from; contacts per brand; the latest six.
- **All contacts**: search by name or number, filters (eligibility, consent, known from, and with a
  brand picked, tag and segment), five sort orders, 25 a page. Ticking rows (or "select all N
  matching") opens the bulk bar: Tags and Add to segment (one brand only, as tags and segments belong
  to a brand), Record opt-out and Do not contact (picked rows only, at most 500), and Export (masked, asks
  why). A row opens the contact panel: lead, purchases, tags, segments (static and dynamic), consent
  with its evidence (how, when given, wording and version, reference) and full history, Record
  opt-out, Reveal (logged), and a link to the lead.
- **Segments**: active or archived, by type, search, sort; each row's menu opens, counts again,
  duplicates, archives or restores (archiving asks first).
- **Segment builder** (`/segments/new`, `/segments/:id`): name, brand and type (fixed once saved),
  description. Dynamic segments get the AND/OR builder: groups nest up to 3 levels, 25 conditions,
  each condition picks a field, an operator and a value of the right kind (text chips, choices,
  people, teams, tags, numbers, dates, "in the last … days"). The live count (contacts and eligible)
  and a preview page update 0.4 s after the last change; unfinished conditions are left out of the
  count and marked, and the server's own checks show under the condition they're about. Clear
  conditions, Reset (back to saved), Save, Duplicate, Count again, Archive. Static segments show
  their members (tick to remove) and can add everyone matching conditions once.
- **Tags**: per brand, with colour, description and contact count; create, edit, archive (contacts
  keep archived tags), restore.
- **Imports**: history with status, counts and the row report; **Import contacts** walks through
  file (brand, country for numbers without a code, "contacts" or "do-not-contact list", optional tags
  and static segment, sample file) → columns (guessed from the header, first rows shown) → check (rows
  sent 500 at a time with progress; ready / new / already known / invalid / duplicate counts and the
  problem rows) → import (confirm, progress, result, report).
- **Consent**: Overview (opted in, eligible, opted out, no consent yet; per brand; for people who see
  evidence also opt-ins and opt-outs per day, by source, consent requests and their answers, pending
  approvals), History (every record with evidence; Consent report CSV), Requests, Wording & settings
  (per brand: the three channels' wording with versions, the request switches), Consent imports
  (wizard for opt-out and opt-in files, approval). In a chat, under the composer: "Ask for marketing
  consent" (preview of the wording; after an opt-out, a confirmation that they asked).
- **Suppression list**: do-not-contact entries and opted-out contacts, search; **Add numbers**
  (paste up to 1,000, for one brand or every brand, with a reason) and **Lift** (needs a note).

Trying it locally: `node backend/scripts/audience-sandbox.js` starts the API on port 5070 against a
throwaway in-memory database with made-up leads, customers, orders and chats (it never reads `.env`);
then `API_PROXY_TARGET=http://localhost:5070 npx vite --port 5190` in `frontend/`. Sign-ins are in the
script's header comment. For consent and chats use the WhatsApp sandbox
(`backend/scripts/whatsapp-sandbox.js`, fake Meta): it seeds Durfi and Serta wording, an applied
opt-out file and an opt-in file waiting for Arjun.

## Code

- `backend/src/modules/audience/`: `audience.model.js`, `audience.constants.js` (fields, operators,
  limits), `audience.sync.js`, `segment.compiler.js`, `audience.query.js` (eligibility, list filters,
  timed counts), `audience.access.js` (scope), `audience.serializer.js`, `audience.service.js`,
  `segment.service.js`, `tag.service.js`, `consent.service.js`, `import.service.js`, consent
  collection: `consent.model.js`, `consent-wording.service.js`, `consent-prompt.service.js`,
  `consent-capture.service.js`, `consent-import.service.js`, `consent-report.service.js`,
  `opt-out.signals.js`, `opt-out.keywords.js`, `marketing-consent.js` (for Automations),
  `campaign-audience.service.js`, `audience.validation.js`, `audience.routes.js`.
- `backend/tests/whatsapp-audience.test.js`, `whatsapp-consent.test.js`, `whatsapp-consent-automation.test.js`, `backend/scripts/whatsapp-perf.js` (100,000-contact
  timing), `backend/scripts/audience-sandbox.js` (local demo API, in-memory).
- `frontend/src/api/audience.js` (queries and mutations, own `['audience', …]` keys).
- `frontend/src/pages/whatsapp/audience/`: `AudiencePage.jsx` (tabs), `OverviewTab.jsx`,
  `ContactsTab.jsx`, `ContactDrawer.jsx`, `ContactDialogs.jsx`, `SegmentsTab.jsx`,
  `SegmentBuilderPage.jsx`, `ConditionBuilder.jsx`, `conditionTree.js`, `TagsTab.jsx`, `ImportsTab.jsx`,
  `SuppressionTab.jsx`, `ConsentTab.jsx`, `ConsentSetup.jsx`, `ConsentImports.jsx`,
  `ConsentRequestDialog.jsx` (used by `WhatsAppChat.jsx`), `audienceBits.jsx`, `audienceFormat.js`, `routes.js` (lazy chunk).

## Changes

- **2027-01-01**: the website script also reads the consent box in SK's older forms, whose settings list
  the fields without pages (Durfi's "Custom Mattress" and "Warranty Registration"). A tick there was
  lost before; neither form had the box yet.
- **2026-12-28**: Website and Meta consent goes to the number typed in the form, not the lead's main
  number. The website script reads the consent box (never as a form field, never pre-ticked) and the
  CRM matches its exact words. Wording prepared for the five brands.
- 2026-12-27: opt-out and opt-in files tested for all five brands (`whatsapp-validation.test.js`, and
  .xlsx/.csv in the browser). Numbers may be written with or without +91, a leading 0, spaces, dashes
  or an apostrophe. Fix in `frontend/src/lib/spreadsheet.js` (every Excel import): a number cell some
  programs save as `9.19550000004E11` now reads as the full number; it was refused as invalid. Text a
  spreadsheet shortened (`9.1955E+11`) is still refused, never guessed: upload the original file.
- 2026-12-27: a restart waits for an automatic consent request round in progress.
- 2026-12-27 (hotfix): contacts marked "not on WhatsApp" never get marketing from staff either. The
  staff check and the automations interface let them through without an opt-in; campaigns and
  automations already skipped them. Utility templates and replies are unchanged.
- 2026-12-27: a Meta lead is still taken when Meta refuses the consent checkbox field.

- 2026-12-27: consent for automations: `marketing-consent.js` (check right before each automated
  marketing message, send only with valid consent, 131050 handled the same as chats and campaigns)
  and its contract ("Consent for automations"). No shared files edited.

- 2026-12-26: consent management (branch `feature/whatsapp-consent`): valid consent only from a
  WhatsApp "Yes", a website or Meta form tick with known wording, or an approved evidence-checked
  import; manual and bulk opt-in removed (staff record opt-outs only); marketing templates in chats
  need valid consent (utility and replies never); Meta opt-out signals in one place (131050 in chats,
  standby and campaigns, `user_preferences`, opt-out quick replies), and opt-outs can't be reversed by
  forms or imports; consent requests with reply buttons (automatic ones off by default); versioned
  wording per brand and channel; ConvertWay-style opt-out imports and opt-in imports with a second
  person's approval; the Consent tab (overview, history and report, requests, wording and settings,
  imports). Shared files edited: `whatsapp.service.js`, `template-send.js`, `whatsapp.routes.js`,
  `campaign/providers/audience.js`, `integration/whatsapp/whatsapp.webhook.js`,
  `integration/website/website.service.js`, `integration/meta/meta.service.js`, `server.js`,
  `constants/permissions.js`, `role.defaults.js`, audit actions, `WhatsAppChat.jsx`,
  `TemplateSendDialog.jsx`.

- 2026-12-26: joined with Campaigns: STOP and WhatsApp's own opt-out, kept import columns, snapshots
  with imports, `campaign.create` for snapshots, the page title matches the menu, larger import
  requests (3 MB). The benchmark is now `whatsapp-perf.js`.
- 2026-12-26: first version (branch `feature/whatsapp-audience`): contacts from leads, customers,
  orders and chats; dashboard; segments (static and dynamic, AND/OR builder); tags; CSV/Excel
  imports; consent and do-not-contact; the Campaigns contract; permissions and audit.
- 2026-12-26: the page (Overview, All contacts with the contact panel and bulk actions, Segments and
  the visual builder, Tags, Imports wizard, Suppression list), the menu item, and the local sandbox; city and state now always come from the same record.
