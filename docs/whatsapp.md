# WhatsApp

Customers' WhatsApp chats on the brand numbers, handled in the CRM. This replaces Convertway: the CRM
talks to Meta's **WhatsApp Cloud API** directly, so there is no reseller in between.

Built in stages:

1. **Chats become leads, and the shared inbox** (this stage, live).
2. Auto-reply bot for each brand (welcome message and a few questions).
3. Templates: the library, sending with header files and CRM values, the editor and analytics
   (built 2026-12-26, not deployed; [whatsapp-templates.md](whatsapp-templates.md)), then
   campaigns and opt-out.
4. Moving each brand's number off Convertway, one at a time.

Broadcasts are in their own doc: `docs/whatsapp-campaigns.md` (WhatsApp → Campaigns). Messages sent
by themselves when something happens: `docs/whatsapp-automations.md` (WhatsApp → Automations).

## Who uses it

- **Sales people** see the chats of the leads they can see (same scope as the Leads tab). They read
  with `lead.view` and reply with `lead.update`. No new permission is needed.
- **Managers** see their team's or region's chats in the inbox. Looking at a chat doesn't mark it
  read for the owner.
- **People who run WhatsApp** (`whatsapp.manage`: Super Admin and Developer, and Admin by default on
  a new database; an existing Admin role needs it ticked in Roles) get a **WhatsApp** section in the
  sidebar: Chats and Templates now, automated messages and broadcasts later. Everyone else has a single **WhatsApp** menu item for their chats.
- **Super Admin** sets it up in the server `.env` (below).

## How a chat becomes a lead

Every incoming message goes through the same queue and worker as Meta, Google, website and IVR
leads (`inbound-lead.*`), so nothing is lost if the database or Meta is slow.

- **A new chat** goes through `ingestLead()` with source `whatsapp`, so it is treated like any other
  lead. It is named after the person's WhatsApp profile name ("WhatsApp contact" if they have none),
  filed under the brand of the number they wrote to, and shared out by automatic distribution to that
  brand's team.
  - If the person already has an **open lead for that brand** (from Meta, the website…), it is
    merged into it as a re-enquiry, and the chat shows on that lead. Its owner gets a notice and an
    email (see `docs/leads.md`).
  - If their last lead for that brand is **closed** (Sale or Junk), the new lead goes back to the
    person who had it, with an email.
- **More messages in the same conversation** are only added to the chat. They don't count as new
  enquiries.
- These messages **count as a new enquiry** (re-enquired):
  - A message after **72 hours** of silence from the customer.
  - A message that comes **from an ad** (Click-to-WhatsApp).
  - A message after their lead was **closed** (Sale or Junk). This starts a new lead, linked to the
    old one, and the chat moves to the new lead.
- **A customer with a WhatsApp username** (no phone number in the webhook) can't become a lead
  yet: every lead needs a phone number. The message is not dropped. It waits in the queue,
  encrypted, as failed with `USERNAME_ONLY`, and the Sending tab counts it. A Developer can retry it
  (`retryInbound` in `scripts/inbound-tools.js`) once the CRM supports usernames.
- **Click-to-WhatsApp ads:** the first message carries the ad. The lead gets campaign "Click to
  WhatsApp", the ad id, the ad headline, and the ad link as an answer.
- **The lead's owner** gets one notification per unread spell, not one per message.
- **Open chats and the inbox update live** for everyone who can see the lead
  (`GET /whatsapp/stream`). The server only sends "lead X changed", filtered by the viewer's lead
  scope; the screen then reloads that chat through the normal API. If the stream drops, the screens
  reload every minute.

## Replying

- **Free text and files** can only be sent within 24 hours of the customer's last message (WhatsApp's
  rule). After that, or for a lead who never wrote, only an **approved template** can be sent.
  **Send a template** lists the brand's approved templates, fills the blanks from the CRM, takes a
  header file, shows the preview and asks to confirm the customer and brand before sending
  ([whatsapp-templates.md](whatsapp-templates.md)).
- **Files:** photos (sent as a document if over 5 MB), PDFs, Office files, MP4 video and MP3/OGG
  audio, up to 16 MB.
- **Ticks** arrive by webhook: clock (sending), one tick, two ticks, blue ticks. A failed message
  shows WhatsApp's reason.
- **Reading:** whoever opens a chat marks it read for everyone (one shared inbox, like one phone),
  and the customer sees blue ticks. While a chat is open, new messages in it are read straight away:
  no unread count, no badge and no pop-up for it. Notifications: at most one per chat every 10
  minutes.
- **Reactions** work like WhatsApp: a customer's reaction shows as a small emoji on the message it's
  on (changing it replaces it, removing it clears it), never as a message of its own, and it moves
  the chat up without counting as unread. Within the 24-hour window, the CRM can react too (hover a
  message → 🙂).
- **Replies:** when the customer replies to a message, the quoted message shows above theirs (click
  it to jump there). Hover a message → reply arrow to answer it the same way.
- **The look** follows WhatsApp: the chat wall, green and white bubbles with the time and ticks
  inside, date chips, a chat list with search and unread badges. Colours are theme tokens
  (`chat-wall`, `bubble-in`, `bubble-out`, `bubble-ink`, `bubble-meta`, `tick-read`, `chat-unread`)
  in every theme, checked by `npm run check:themes`.
- **Order:** WhatsApp gives incoming times to the second, so the CRM stores its own messages to the
  second too; a quick reply never shows above the message it answers.

## Sending and billing (why the CRM can't reply on some numbers yet)

> **Corrected 2026-12-23.** Earlier versions of this section called the credit line *the cause*.
> It is the **leading hypothesis, not proven**: see "What the tests showed" below.

Found on 2026-12-22, when Auto-reply was switched on for every brand and every reply was refused.

**What we found**

- **Receiving works on all five brands.** Sending only works where Meta allows the CRM's app to send.
- **On Springfit, Durfi, Serta and Simmons, every send is refused.** Meta returns code `10`, subcode
  `2593181`: *"You do not have the necessary permissions to send messages on behalf of this WhatsApp
  Business account"*.
  - The tokens are valid and have `whatsapp_business_messaging`.
  - The numbers are Connected, with quality Green.
- **Leading hypothesis (not proven): billing.** Those four WhatsApp accounts are paid for by a
  **line of credit from Kaleyra**, the Meta partner that ConvertWay works through. Meta doesn't
  document what subcode 2593181 means, and only Meta can confirm the cause.
  - **Amore sends (23 Dec).** A staff reply from the live CRM on Amore's number was accepted,
    delivered and read. It used the same app, token and system user as Durfi, with no
    `messaging_account_id`, inside an open window. Kaleyra has full access there too. Amore's
    account has **no payment method and no credit line**, and its health is BLOCKED with 141006,
    which Meta describes as blocking *business-initiated* conversations only. This strongly
    supports, but doesn't prove, the credit-line hypothesis.
- **What the tests showed (22 Dec, one approved test number, Durfi):**
  - A real reply inside an open 24-hour window was refused with 10 / 2593181, exactly like one
    sent with the window closed. So the window, the recipient and the text are ruled out.
  - The same reply naming the existing Messaging account (`messaging_account_id`) was refused the
    same way. So it isn't Meta picking the wrong account.
  - The token is a never-expiring system-user token with both WhatsApp permissions on all targets;
    the system user has MANAGE on the accounts; health is AVAILABLE on number, account, business
    and app. Health AVAILABLE therefore says nothing about whether sending works.
- **Until 2026-12-22, the CRM had never sent from a real brand number.** Its only sends (16–17 Dec)
  were from the Meta test number. Customers were being answered from ConvertWay.
- **Access was also incomplete.**
  - Meta now gives access in two places: the WhatsApp account (WABA) and the phone number (the
    "WhatsApp account" asset).
  - None of the CRM's system users (`vfi-crm-server`, `vfi-crm-durfi`, `vfi-crm-simmons`) had both.
  - On 2026-12-22, all three got **Full control** on both, in each portfolio. Their apps already
    had the messaging permission.
- **Partners on all five accounts:**
  - Kaleyra: full access.
  - Shipway: partial, templates only. Shipway is ConvertWay's company.
- **Billing hub:** on Durfi, the payment method is "Credit line · Kaleyra SPA · Default". There is
  an **Add payment method** button but no **Remove**.

**Why we can't simply remove it**

- **The credit line is Kaleyra's money.** Only Kaleyra, or Meta support, can withdraw it.
- **Don't remove Kaleyra from the Partners tab.** Removing a partner while its credit line is
  attached makes Meta block all messaging on that account, ConvertWay's included.
- **A number can't be moved to another WhatsApp account** under Meta's 2026 account model. A
  separate CRM-only account would therefore need new numbers.

**Options (as of 2026-12-22)**

| Option | CRM can reply | ConvertWay keeps working | Note |
|---|---|---|---|
| Kaleyra withdraws its line and our card goes on, one brand at a time | yes | ask them | the plan |
| The CRM sends through ConvertWay's API | yes | yes | they haven't published one; waiting for their docs and key |
| New numbers in a new WhatsApp account with our card | yes, on the new number only | yes | customers have to use the new number |
| Our app joins Kaleyra as a Multi-Partner Solution | yes | yes | needs Meta and Kaleyra; not pursued |

**The card swap, safely (one brand at a time, Durfi first)**

1. ConvertWay or Kaleyra confirm in writing that their inbox keeps working, the date, and any dues.
2. We add our company card in Billing hub → Messaging accounts → the account → Add payment method.
   Choose India, INR and card. The country and currency can't be changed later.
   - Use a company card with online and international payments switched on.
   - Meta charges ₹3 to check the card. Some Indian cards fail it because of RBI e-mandate rules.
3. Kaleyra withdraws its credit line from that account.
4. In WhatsApp Manager → Payment settings, our card becomes the **default**.
5. Staff send one reply. If WhatsApp accepts it, the number is **verified** (see "Sending status").
   Auto-reply starts only when a Developer allows it on that number.

From 31 Dec 2026, accounts billed in India must be billed in INR. Kaleyra's line and our card are
both INR.

**What Meta charges (India, from 1 Oct 2026, before 18% GST)**

- Marketing: ₹0.8631 a message.
- Utility and authentication: ₹0.115 each, also within 24 hours of the customer's last message.
- Free-form replies within those 24 hours: free up to 1,000 a month per number, then ₹0.115.

From Meta's own INR rate card (checked 2026-12-27). Details and other countries:
[whatsapp-pricing.md](whatsapp-pricing.md).

**The plan now (2026-12-23): an independent Messaging account.** Under Meta's new account model a
number can have more than one Messaging account, each with its own payment method. VFI is setting
up its own, independently billed, on the existing numbers (Durfi first). The CRM sends on it by
naming it in every message (`messaging_account_id`). Nothing changes for ConvertWay's account.

**Before linking a new Messaging account, check Conversation Routing (seen 2026-12-23).**

- **Durfi today:**
  - The live number's WhatsApp account has exactly one Messaging account linked (Kaleyra's credit
    line).
  - No Conversation Routing is set up, in the portfolio or on the number.
  - Partners: Kaleyra (full) and Shipway (partial) on the Messaging account; Springfit Mattress,
    Kaleyra (full) and Shipway (partial) on the WhatsApp account.
  - The CRM's Durfi app subscribes to `messages` only (not `standby` or `messaging_handovers`).
- **Meta's "Path C":** linking a WhatsApp account to a Messaging account automatically creates a
  routing set-up when none exists and exactly one routing-relevant partner is available. That
  partner becomes the **primary responder for every entry point and the escalation partner**.
- **What that would mean:** with routing on, each chat has one owner. Only the owner (or the
  escalation partner) may reply; anyone else's reply is refused with 131070. New messages go to the
  primary, and other apps get only standby copies (if the business allows them). So if Kaleyra were
  seeded as primary, the CRM could **stop receiving new chats** and every CRM reply would be
  refused.
- **Before linking, someone must confirm:**
  - who would count as the routing-relevant partner (Meta doesn't show it);
  - that the routing created afterwards is reviewed at once in Meta Business Suite → Conversation
    routing;
  - who gets each entry point (Service, Click to WhatsApp, Utility, Marketing, Call).

  Routing is set in the UI only. Removing a partner when fewer than two responders remain deletes
  the routing and returns to "everyone receives everything".
- **An enabled Finish button is not evidence that linking is safe.**

## Sending profiles

Code: `backend/src/modules/whatsapp/sending-profile.js`. Each brand's profile says how the CRM sends
for it. It is built once from the configuration and never stops the CRM: a mistake in one brand's
entries is a **problem** on that brand, which then doesn't send. Incoming messages, leads and
history are never affected.

**Modes** (`WHATSAPP_SENDING_MODES`, brand=mode):

- **legacy** (the default when nothing is set): sends exactly as before. No `messaging_account_id`;
  replies go from the chat's own number; templates come from the old lookup over
  `WHATSAPP_WABA_ID`, unless `WHATSAPP_TEMPLATE_ACCOUNTS` names one account.
- **independent**: sends on an explicitly named Messaging account. Needs, for that brand:
  - `WHATSAPP_OUTBOUND_NUMBERS` (its number; only that number sends);
  - `WHATSAPP_MESSAGING_ACCOUNTS` (the account; never one of the accounts in `WHATSAPP_WABA_ID`);
  - its own credentials (`WHATSAPP_BRAND_TOKENS` and `WHATSAPP_BRAND_APP_SECRETS`), or
    `WHATSAPP_CREDENTIAL_SOURCES=<brand>=main` said out loud.

  Templates come only from its template account (`WHATSAPP_TEMPLATE_ACCOUNTS`, default its
  Messaging account). It never falls back to legacy.
- **disabled**: never sends, not even blue ticks. Messages still arrive and become leads.

**Rules that hold in every mode:**

- **Never another brand's credentials.** A brand's sends use its own profile's token and app secret.
  Half a brand's credentials (a token without a secret, or the reverse) stops that brand; it never
  borrows the main app's.
- **Never "the first number".** A brand with several numbers and no `WHATSAPP_OUTBOUND_NUMBERS`
  entry replies from each chat's own number but can't start new chats.
- **A typo is safe.** `durfi:independent` or `durfi=independant` makes Durfi **disabled** with a
  problem, never legacy.
- **`WHATSAPP_DENIED_NUMBER_IDS`**: numbers the CRM never sends from (e.g. a duplicate
  registration). Their messages, if they come, still arrive.
- **`WHATSAPP_ACCOUNT_BRANDS`** (`<account id>=brand`) lists the accounts allowed to deliver a
  brand's webhooks. A brand's own Messaging and template accounts count automatically.

**Where `messaging_account_id` goes** (checked against Meta's docs on 2026-12-23):

- It goes in the JSON body of `POST /<PHONE_NUMBER_ID>/messages`. Meta: include it when the token
  can reach more than one Messaging account on the number; optional for now on every version
  ("Meta attempts to resolve" it). Its deprecated alias `paid_messaging_account_id` is not used.
- Independent brands send it on **text, media, template and interactive** messages.
- **Not on reactions or read receipts** by default: Meta's docs don't mention them. A server can
  add them with `WHATSAPP_ACCOUNT_ID_OPERATIONS=reaction,read`.

**Standby copies:** `WHATSAPP_STANDBY_LEADS=durfi` lists the brands whose standby copies are kept
and become leads (see "Conversation Routing in the code"). It is not part of the fingerprint: it
changes what the CRM keeps, never how it sends. A name that isn't a brand is a warning, not a
problem: it never stops sending.
- **Never on media uploads** (`POST /<PHONE_NUMBER_ID>/media` takes only file, type and
  messaging_product).

The profile has a **fingerprint** of everything that decides a send: mode, number, accounts,
credential source, app id, and hashes of the token and secret. Change any of them and the number
is unverified again.

Check the profiles before a restart: `node --env-file=.env scripts/whatsapp-sending-profiles.js`.
It reads the configuration only (no database, no Meta call, no secrets printed) and exits with 1 if
a brand that should send has a problem. To check new values before they go live, put them in a
separate file and add it last (later files win; `.env` is not changed):
`node --env-file=.env --env-file=/path/to/candidate.env scripts/whatsapp-sending-profiles.js`.
The candidate file may hold a token: keep it readable by the server user only, and delete it after.

**Stopping or undoing independent sending (emergency rollback = `disabled` only):**

- **Stop at once:** the brand's switch on the Sending tab (no restart), or
  `WHATSAPP_SENDING_MODES=<brand>=disabled` (restart). Neither sends anything, on any account.
- **Legacy can't happen by accident.** Legacy sends carry no `messaging_account_id`; if the number
  is still linked to the partner's Messaging account too, Meta picks the account, which may bill the
  partner (Kaleyra). So:
  - **A Messaging account with legacy mode** (the mode entry removed, the account left) is a setup
    problem: the brand doesn't send.
  - **The independent lock.** The first time a brand starts or sends as a valid independent
    profile, the database records it (`WhatsAppBrandSending.independentLock`: account and date).
    While the lock is there, a legacy profile for that brand doesn't send (409
    `WHATSAPP_SENDING_CONFIG`, reason `independent_lock`), whatever the settings say, after any
    restart. Disabled mode and the switch still work. Incoming messages, leads and other brands
    are not affected.
  - **Going back to legacy on purpose:** remove the brand's settings, restart, then a Developer
    presses "Allow legacy sending" on the Sending tab and confirms that partner billing is
    intended (`POST /whatsapp/ai/sending/brands/:brand/release-independent`
    `{ confirmPartnerBilling: true }`; refused while the brand is independent; audited).
- **Older releases can't enforce any of this.** Code from before this change (for example
  `726167b`) ignores the lock and the rule above. It sends without `messaging_account_id`, falls
  back to the main token, and its send check posts to Meta every 30 minutes and switches sending
  back on by itself. Once a brand is independent, don't roll the code back below this release: stop
  the brand with `disabled` instead.

## Sending status

Code: `backend/src/modules/whatsapp/send-status.js`. This replaces the old send check, which posted a
message with no recipient every 30 minutes. That check counted Meta's code 100 ("`to` is required")
as "can send" and kept its answer in memory only.

Each number has a stored status (`WhatsAppNumberStatus`), kept against its profile's fingerprint:

| Status | Set by | Staff can send | AI can auto-reply |
|---|---|---|---|
| `unverified` | a new number, a profile change, or a Developer's reset | yes (Meta decides) | no |
| `verified` | a real message accepted by Meta with the current profile | yes | only once a Developer allows it |
| `refused` | a send refused for authorization (code 10 including 2593181, 190, 200–299, 131005) | no, until reset | no |
| `blocked` | an account-level refusal (131031, 368, 133010), a customer-service reply refused for payment (141006, 131042), health BLOCKED for any reason other than payment alone, or the same reasons in a failure webhook | no, until reset or health clears its own block | no |

**No payment method: business-initiated messages restricted.** Meta's pricing page says each number
gets 1,000 free customer-service messages a month, and that without a payment method Meta still
delivers them (inside the 24-hour window) and refuses the rest. Error 141006 says *"This will block
business initiated conversations"*. So the payment errors (141006, 131042) don't block a number by
themselves; they set a **restriction** (`restriction` on the number's status):

- **Set by** a health check whose every BLOCKED part lists only payment errors, a template Meta
  refused for payment, or a template whose delivery failed for payment.
- **What it stops:** templates (the only business-initiated messages the CRM sends), before anything
  reaches Meta (409 `WHATSAPP_BUSINESS_INITIATED_RESTRICTED`). The chat shows *"Templates
  unavailable"* and staff can still reply inside the window.
- **What it doesn't stop:** text, files, interactive messages and reactions inside the 24-hour
  window. Outside it nothing free-form goes, for staff or the AI (checked again just before every
  send, `WHATSAPP_WINDOW_CLOSED`).
- **Nothing else is softened.** Any other blocking error next to 141006 (on the same part or
  another), a BLOCKED part with no error, or an overall BLOCKED no part explains, blocks the number.
  Authorization refusals, Conversation Routing, the brand switch, the independent lock and disabled
  mode apply as before.
- **The free allowance is never assumed.** If Meta refuses a customer-service reply for payment
  (141006, 131042: the allowance may be used up, and it is shared with every app on the number),
  the number is **blocked** (`send_payment_refused`, or `delivery_payment_refused` for a failure
  webhook). There is one request and no retry, and the failed attempt stays on the chat. Only a
  Developer's reset lets staff try again.
- **AI replies stay off while restricted.** The gate says `business_initiated_restricted`,
  activation is refused (409 `WHATSAPP_PAYMENT_RESTRICTED`), and a restriction appearing clears an
  earlier activation.
- **Cleared by** a health check that no longer says so (when health set it), a template Meta
  accepts, or a Developer's reset (the next health check sets it again if Meta still says so).

The Sending tab shows one of four states per number: **Service replies eligible** (verified),
**Business-initiated messaging restricted**, **Fully blocked** (refused or blocked) and
**Unverified**. A restricted number that hasn't sent yet shows as restricted, with *"replies allowed
but not verified yet"*.

- **Only real sends verify a number.** The health check (`GET <id>?fields=health_status`, on the
  number and, for independent brands, its Messaging account) can only block or restrict one:
  AVAILABLE or LIMITED never verifies. A block that came from health is lifted (back to
  unverified, not verified) when health stops saying BLOCKED for a non-payment reason. It runs at start, every 30 minutes and on **Check
  health now**.
- **A customer's or template's problem never changes the number.** Recipient errors (131026, 131047
  and similar), template errors (132xxx), rate limits, bad requests, timeouts and Meta's own
  errors leave the status as it is.
- **A restart changes nothing.** The status and the AI's permission are in the database.
- **Error 10 / 2593181** is reported as *"WhatsApp refused to let the CRM send from this number
  (Meta error 10/2593181: a permission refusal whose cause isn't confirmed)"*: 409
  `WHATSAPP_SEND_REFUSED`. Nothing in the CRM names billing as the cause.
- **Every refused or unanswered send is kept on the chat** as a failed message, with Meta's code,
  subcode, kind and `fbtrace_id`. It has no WhatsApp id, never moves the chat up, and is never shown
  to the AI as said. A timeout says *"it may or may not have been sent"*.
- **One log line per failure** (`WhatsApp send failed`, field `whatsappSend`):
  - brand, operation, mode, phone number id, Messaging account id;
  - kind, time, HTTP status, code, subcode, type, Meta's title and message, `fbtrace_id`,
    `x-fb-request-id`, `is_transient`.

  It never contains the token, `appsecret_proof`, the URL, the customer's number (digit runs in
  Meta's texts are masked) or the message text.

**AI auto-replies** need all of these:

- the brand on Auto-reply;
- sending on;
- a valid, not disabled profile;
- the number verified;
- a Developer's **Allow AI replies** for that number with its current fingerprint, confirming that
  no other system's bot (ConvertWay's) answers the same chats.

A refusal, a block, a profile change or the switch going off takes the permission back. A
successful staff reply never gives it. The gate is checked before the AI is called (no cost) and
again just before its reply is sent. Suggest mode doesn't depend on any of this.

**The emergency switch** (Sending tab, per brand): **off** stops every send from the CRM for the
brand at once, staff and AI alike, without a restart. Incoming messages carry on. It is recorded in
Activity logs ("Changed WhatsApp sending").

**Reports:**

- AI runs record what happened to each reply they wrote (`send`: accepted, failed, unknown,
  blocked, with Meta's code, subcode and trace id). Results shows per model: written, accepted,
  delivered (read included), read, failed, blocked, unknown.
- The Sending tab shows outgoing messages per brand, for staff and AI: attempted, accepted,
  delivered, read, failed, delivery unknown.
- Older runs and messages count only for what they recorded; nothing is guessed. Refused attempts
  are counted from this version on.

**Conversation Routing in the code:**

- A reply refused with **131070** ("another app is controlling this thread") or 2494191 is about
  that chat, not the number:
  - 409 `WHATSAPP_NOT_THREAD_OWNER`, telling staff to reply from the other app;
  - the number keeps its status;
  - the attempt is kept as failed (kind `thread_control`).
- **Routing signs:** that refusal, a 131070 delivery failure, and any `standby` or
  `messaging_handovers` webhook.
  - Each one is kept on the number: first and last seen, the source and a count.
  - Each one **takes back the AI's permission**.
  - The Sending tab shows them.
- **Standby copies.** If another app (ConvertWay) owns a chat, the CRM gets copies on the `standby`
  webhook. This needs the business to grant standby visibility to the CRM's app in Conversation
  routing, after accepting Meta's Business Agents and Platform Terms, and the app to subscribe to
  `standby`.
- **Kept only for brands in `WHATSAPP_STANDBY_LEADS`** (none by default). Meta's terms allow
  keeping a chat's messages, but say nothing explicit about making CRM leads of them, so a brand is
  added only once the business has confirmed that use.
  - **Brand not listed (the default):** nothing of the copy is stored (no message, no lead, no
    queue item). A customer message only makes a chat the CRM **already has** with that customer
    read-only, and the copy is counted ("Standby copy not kept"). The routing sign is still kept.
- **For a listed brand:**
  - **Customer messages** go through the same queue as normal ones and become leads, re-enquiries
    and notifications as usual. A message seen both as a copy and normally is stored once, whichever
    comes first.
  - **Read-only chat.** The chat is marked read-only (`standby` on the chat):
    - no replies, files, templates, reactions or blue ticks (409 `WHATSAPP_READ_ONLY`, checked
      before anything reaches Meta);
    - no AI (not even a suggestion);
    - the chat shows "Read-only chat".
  - **Echoes** (what the other app sent) are kept on a chat the CRM already has, as "Sent from
    another app" (the inbox says "Other app:"), with their ticks. They never count as CRM sends in
    the reports, and a normal (non-standby) tick never touches them. An echo never starts a chat or a lead (the other app's
    broadcasts are ignored).
  - **A copy without the customer's phone number** (a WhatsApp username) is held in the queue like
    a normal one (see "How a chat becomes a lead"). An echo to a username is only counted.
- **Who owns a chat** comes only from what arrives:
  - **back to the CRM:** a customer message delivered normally, or a `control_passed` handover;
  - **read-only again:** a `control_taken` handover.

  A standby copy older than the CRM's last owned message never makes the chat read-only. Events
  from another brand's account are held.
- **Allowed?** Meta's Standby pages tell apps to "store incoming standby events locally". The
  WhatsApp Business Messaging Policy limits other data about a person to what supports messaging
  with them, but exempts the content of message threads. The business remains responsible for its
  privacy notice and consents (Policy §3). Meta doesn't speak to lead management in particular.

**Nothing is dropped unseen.** Anything the webhook doesn't add is counted per day, number and
reason in `WhatsAppUnhandledEvent` (kept 90 days), and shown on the Sending tab as "Not added to the
CRM". The reasons are:

- a username (held in the queue);
- a standby copy not kept;
- an echo or a handover for a username;
- a webhook field the CRM doesn't handle;
- an event without ids.

Only counts, the business's number id and Meta's field or event name are kept: never a customer's
number, name, id or text.

**Ticks in any order:**

- Ticks only move forward.
- A tick that arrives before our own save of the message (`WhatsAppPendingStatus`, kept 15
  minutes) is applied when the message is saved.
- A tick from an account that belongs to another brand is never applied.

## Templates (WhatsApp → Templates)

A read-only library of each brand's message templates, read from the brand's own WhatsApp account.
Nothing is created, edited, submitted, moved or deleted at Meta from here.

- **Who:** `whatsapp.manage` only (page, menu item and API). Staff who send templates from a chat
  use the chat's **Send a template** (`lead.update`), which sends from the library's rows for the
  lead's brand ([whatsapp-templates.md](whatsapp-templates.md)).
- **Which account:** the same one the chat's "Send a template" uses (`templateSourceFor`): an
  independent brand's template account with its own credentials, a legacy brand's configured
  account or the old lookup over `WHATSAPP_WABA_ID`. A brand with sending off (or no number) is not
  read and shows an info note.
- **Brand isolation:** a brand's templates are stored and listed under its current account only.
  An account that is another brand's template account is never read for this one
  (`shared_account`). When a brand's account changes, its old rows are removed at the next good
  read, and so are rows that Meta no longer returns.
- **Reading (polling):** every 15 minutes, one brand after another, starting a minute after the
  server starts (not in tests, not when WhatsApp is off). **Refresh now** reads one brand again,
  unless a read finished in the last 10 seconds; two reads of a brand never run at once. One read
  is one `GET /<account>/message_templates` per page of 100 (fields: id, name, language, status,
  category, components, quality_score, rejected_reason, parameter_format), following Meta's `after`
  cursor. No retries.
- **All or nothing:** a page without a template list, a template without an id, a next page
  without a cursor, a repeated page, more than 100 pages, or any failed page fails the whole read
  (*"Meta's template list came back incomplete …, so nothing was changed"*). Only a whole list
  can remove templates, and a template Meta still lists is never removed.
- **A failed read keeps the last good list** and shows *"The last read failed …"* with the reason.
  Only Meta's own refusals say "Meta error <code>"; setting problems are shown as they are. No
  token, URL or raw payload is stored or shown.
- **Statuses:** Approved; Pending (also In appeal); Rejected (with Meta's reason); Paused; Disabled
  (also Limit exceeded, Archived, Pending deletion, Deleted). **Categories:** Marketing, Utility,
  Authentication. **Quality:** High, Medium, Low, not rated yet.
- **Filters:** search (name or text), status, category, quality and *Usable in chats* (approved
  and fillable by the chat's sender: no media header, no dynamic link, no special button), all
  kept in the address.
- **Preview:** a WhatsApp-style bubble on the chat wall with the header (text, or a placeholder for
  an image, video or document), *bold*, _italic_ and ~strike~, the variables as chips or as
  Meta's sample values, the footer and the buttons; then the details, a table of every variable
  (positional or named, with Meta's sample) and the buttons. Media files themselves are not
  downloaded or stored. On a phone the preview opens in a dialog.
- **Production note:** the existing Admin role does not get `whatsapp.manage` automatically
  (default roles are only filled on a new database); tick it in Roles after deploy if Admins should
  see the page.

## AI assistant (WhatsApp → AI assistant)

An AI (Claude or OpenAI, chosen in the settings) that chats with customers on WhatsApp. It is set up
by **developers**: permission `ai.manage`, in the sidebar's **WhatsApp → AI assistant**.
- **Developer** is a built-in role: everything Super Admin has, plus the developer tools
  (`DEVELOPER_PERMISSIONS`). Super Admin has everything except those, so other Super Admins don't
  see the developer pages.
- Only a Developer can give the Developer role (you can only give permissions you have).
- Kuldeep Kant is the Developer (2026-12-17).

It is **off for every brand** until switched on.

**Models in use:** only those in `AI_MODELS_ENABLED` (server `.env`, default `claude-haiku-5-5`, the
model the team chose on 2026-12-17) can be chosen. A saved choice that's no longer enabled falls back
to the first enabled one.

- **Per brand: Off / Suggest / Auto-reply**, and optionally a different model per brand (to compare
  models on real chats).
  - **Suggest:** after each customer message the AI writes a reply that staff see above the message
    box ("AI suggestion · model", Use / ×). Nothing is sent by itself.
  - **Auto-reply:** it answers by itself.
  - In every mode, staff can press **✨** in the composer for a suggestion on demand.
- **When it answers (Auto-reply):**
  - A new customer message → about 6 seconds later (so they can finish typing) it answers, as long
    as no person has replied in this enquiry.
  - Once a person replies, it steps back. If the customer writes again and nobody answers within
    **"Step in after" minutes** (default 15), it answers so they aren't left waiting, and tells the
    lead's owner.
  - **Take over:** while no person is in the enquiry yet, the chat shows "AI is chatting with this
    customer" with a **Take over** button (anyone who can reply). Pressing it counts as a reply
    (`ai.humanAt`, plus `ai.takenOverAt/By/ByName`): the AI steps back, a reply it was about to send
    is dropped (the 6-second timer is cleared, and a run already under way doesn't send; its run
    records `taken_over`), and the lead's timeline gets "Took over the WhatsApp chat from the AI."
    The 15-minute step-in still works afterwards. The bar then reads "{name} took over from the AI.
    The AI steps in only if the customer waits 15 minutes."
  - **Summary:** right after Take over, the AI writes one line above the message box: what the
    customer wants, where they are, what they asked, anything promised (only facts from this
    enquiry's messages, no phone numbers). It uses the brand's model at low effort with no tools,
    recorded as a `summary` run (Usage and credit: "Take-over summaries"). It's kept encrypted on the
    chat (`ai.summaryEnc`, `summaryAt`, `summaryForMessage`) and reused until a new message arrives;
    "nothing useful yet" leaves none. **Summarise chat** asks for one later (e.g. someone else took
    over).
  - It answers each customer message once (counted by `inboundSeq` / `ai.answeredSeq`, because
    WhatsApp's times are only to the second). It never answers messages older than 6 hours or from
    before the brand was switched on, and sends at most **N replies per chat per day** (default 15).
  - It replies "NO_REPLY" (nothing is sent) to "ok", "thanks" and emojis.
- **What it knows and does** (tools, `ai/ai.tools.js`):
  - `search_products`: the brand's catalogue in the CRM (names, sizes, prices).
  - `find_stores`: the brand's active dealers by pincode (same, then district) or city.
  - `save_customer_details`: fills the lead's empty city, pincode and interest, and adds a timeline note
    ("WhatsApp AI noted …").
  - `alert_team`: notifies the lead's owner and everyone with `whatsapp.manage` (ready to buy, wants a
    call, store visit, complaint, asked for a person, not sure). A complaint, "talk to a person" or
    "not sure" hands the chat over (`ai.handedOverAt`), like a person replying.
  - Plus each brand's **brand info** (offers, delivery, warranty, timings) and the shared instructions.
    It is told never to invent prices, discounts or dates.
- **Instructions** are kept the same from run to run so the provider caches them. The changing facts
  (customer name, what's known, who's handling the chat, today's date) go in a per-turn **CRM note**,
  sent as a system message at the end of the chat.
- **Models** (`constants/ai.js`):
  - Claude Opus 5.5 / Sonnet 5.5 / Haiku 5.5, through Anthropic's official SDK, at low effort.
    Opus and Sonnet use Anthropic's server-side fallback for refused requests; a refusal hands the
    chat over.
  - OpenAI GPT-6.3 Astra / 6.1 Terra / 6 Luna, through the Chat Completions API.
  - The keys are `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` in the server `.env`, never in the database.
    A provider without a key can't be chosen for Auto-reply.
- **Comparing models:**
  - Every run is a `WhatsAppAiRun`: kind (auto, suggest, test), model, tokens, estimated cost (₹,
    from the price lists), time, tools used, hand-over, error.
  - AI messages show "AI · model" in the chat, and staff rate them 👍 / 👎.
  - **Test & compare** runs up to 3 models side by side on the same made-up customer messages. Nothing
    is sent and nothing is saved on leads.
  - **Results** shows per model: leads, replies, rating, hand-overs, errors, average time, cost, cost
    per lead.
- **Usage and credit** (AI assistant → **Usage & credit**, the first tab):
  - **Usage:** tokens and estimated cost (₹ and $) of every run: today, last 7 days, and the chosen
    period (7 / 30 / 90 days); a daily cost chart (with a table view); and breakdowns by purpose
    (auto-reply, suggestion, test, and Orbi, the CRM helper: see `docs/orbi.md`), brand, model and who started it ("Automatic" when nobody did). The
    last 30 runs are listed without message text or phone numbers (`ai/ai.usage.js`).
  - **Credit left is an estimate.** Neither Anthropic nor OpenAI lets an app read a prepaid balance, so
    the Developer records what was bought (**Add credit**) and, now and then, **matches the console
    balance**. The CRM then shows: the last match + credit added after it - the cost of tracked runs
    since (`ai/ai.credit.js`, `WhatsAppAiCredit`). Until something is recorded for a provider nothing
    is tracked and no emails are sent. The console stays the source of truth.
  - **Low-credit emails:** to every active **Developer** and **Super Admin** (with a reachable
    address), sent from the server, with a link to this tab.
    - The warning amount is **Warn me below** (`lowBalanceUsd`, default $3, minimum $0.5).
    - Levels: *low* (below the amount) → *critical* (below a third of it) → *empty*. Each new level
      is emailed once, then repeated every 24 hours while the AI is on for a brand, until credit is
      added.
    - Checked after every run, when the settings change, and hourly.
    - If the provider itself answers "credit balance is too low" (Anthropic) or `insufficient_quota`
      (OpenAI), an immediate "ran out" email goes out (at most one every 12 hours), whatever the
      estimate says.
  - A banner on every tab of the page warns while any provider is low, critical or empty.
- **Settings** are one `WhatsAppAiSettings` document (cached 30 s).

## What's stored, and where

| What | Where |
| --- | --- |
| The chat: our number, brand, the customer's number (encrypted, plus the blind index), profile name, linked lead, last message time, 24 h window | `whatsappconversations` |
| Each message: direction, type, text, caption, file name and location (all encrypted), file, template, ad, ticks, who sent it | `whatsappmessages` |
| Last message time and unread count, so the inbox can list chats by lead scope | `Lead.whatsappAt`, `Lead.whatsappUnread` |
| Photos, voice notes and documents (up to 25 MB; bigger ones stay at WhatsApp and show "too big") | file storage, `whatsapp/<year>/<month>/…` |
| Each number's sending status, the AI's permission and routing signs; each brand's switch and independent lock | `whatsappnumberstatuses`, `whatsappbrandsendings` |
| Counts of events not added (per day, number id, reason; no customer data; 90 days) | `whatsappunhandledevents` |
| Each brand's templates as Meta returns them (account, Meta ID, name, language, category, status, quality, rejected reason, header, body, footer, buttons, variables with Meta's samples, first seen, last read); no customer data | `whatsapptemplates` |
| Each brand's last template read: account, last try, last good read, last error (code and words), count | `whatsapptemplatesyncs` |
| A username's message waiting for support (encrypted) | `inboundleads` (failed, `USERNAME_ONLY`) |

Customers type anything into a chat, including phone numbers and addresses, so message text is
never stored or logged in plain text. Notifications only carry the lead's name and brand.

**Files** are downloaded as soon as they arrive, because WhatsApp's download link expires within
minutes. If the download fails, the CRM tries again when someone opens the file, which works while
WhatsApp still keeps it (about 30 days).

## Setup

1. In **Meta Business Suite**, under the Springfit Mattress business portfolio, create the WhatsApp
   Business Account and add the brand numbers. For a number currently on Convertway:
   1. Ask Convertway to turn off its two-step verification PIN (or tell you the PIN).
   2. Ask them to release the number, then register it to the new account.
2. In the **VFI CRM** Meta app:
   1. Add the **WhatsApp** product.
   2. Give the `vfi-crm-server` system user the `whatsapp_business_messaging` and
      `whatsapp_business_management` permissions on the WhatsApp Business Account.
   3. Generate a token that never expires.
3. In the server `.env`, set:
   - `WHATSAPP_VERIFY_TOKEN`
   - `WHATSAPP_ACCESS_TOKEN`
   - `WHATSAPP_NUMBER_BRANDS` (`<phone number id>=<brand>`, comma-separated)
   - `WHATSAPP_WABA_ID` (comma-separated when the numbers are in several WhatsApp accounts)
   - `WHATSAPP_BRAND_TOKENS` for brands whose WhatsApp account is in **another business portfolio**
     (Durfi Mattress, Simmons Beautyrest India): Meta doesn't let one portfolio's system user use
     another portfolio's WhatsApp account, even when shared as a partner. Each portfolio gets its
     own system user (`vfi-crm-durfi`, `vfi-crm-simmons`) and its own token: `durfi=…,serta=…,simmons=…`.
   - `WHATSAPP_BRAND_APP_SECRETS`: Meta only **delivers messages** to an app in the same portfolio as
     the number (unless the app becomes a "Tech Provider", which can't be undone and would put the
     lead-ads app under stricter reviews). So each other portfolio has its own small app
     ("VFI CRM Durfi", "VFI CRM Simmons") with the same webhook URL and verify token; its tokens come
     from that portfolio's system user, and its App secret goes here (`durfi=…,serta=…,amore=…,
     simmons=…`). Webhook signatures are accepted from any of these secrets.
   - **IDs:** use the WhatsApp Business Account IDs from WhatsApp Manager's account selector. The IDs
     in Business Settings page addresses are different, and Meta answers them with "This API is not
     supported for this WhatsApp Business Account".

   `META_APP_SECRET` must also be set. Then restart. Restart the Mac's local server too, because
   it shares the company database and its worker also processes messages.
4. In the app, go to **WhatsApp → Configuration → Webhook**:
   1. Set the callback URL to `https://crm.vfigroup.org/api/v1/webhooks/whatsapp` and the verify
      token to `WHATSAPP_VERIFY_TOKEN`.
   2. Subscribe to **messages**.
5. Add a **payment method** to the WhatsApp Business Account. Templates are charged by Meta;
   replies within 24 hours are free up to 1,000 a month per number.
6. **Test first with Meta's free test number:**
   1. Map its phone number id to a brand.
   2. Message it from a phone and check that a lead appears and is assigned.
   3. Reply from the CRM, and send a photo both ways.
   4. Then move the first real number (Durfi).

**Messages to a number that isn't in `WHATSAPP_NUMBER_BRANDS`** wait in the queue (`BRAND_NOT_MAPPED`)
and are retried with back-off, for about 4 days. Add the number and restart, and they come through.

The WhatsApp menu item and the WhatsApp section on leads only show once a number is connected.

## API

All under `/api/v1`. Chats are reached through their lead, and lead scope applies.

- `GET  /webhooks/whatsapp`: Meta's verification handshake.
- `POST /webhooks/whatsapp`: messages and statuses. Must be signed with `META_APP_SECRET`.
- `GET  /whatsapp/stream`: live events `{ type: 'whatsapp', leadId, kind }` for leads in the viewer's
  scope (Server-Sent Events).
- `GET  /whatsapp/summary`: `{ enabled, mine }`. `mine` is the number of the viewer's chats with
  unread messages (the menu badge).
- `GET  /whatsapp/inbox?page&limit&unread&mine&brand&q`: chats, latest first, with a preview.
- `GET  /whatsapp/leads/:leadId?before=<messageId>`: the chat (40 messages a page) and whether a
  reply is possible now.
- `POST /whatsapp/leads/:leadId/read`: marks the chat read (owner only).
- `POST /whatsapp/leads/:leadId/messages` `{ text, replyTo? }`: free text, within 24 h; `replyTo` is the
  id of the message it answers.
- `POST /whatsapp/leads/:leadId/messages/:messageId/reaction` `{ emoji }`: our reaction (`''` removes
  it), within 24 h.
- `POST /whatsapp/leads/:leadId/files`: the file's bytes with its own `Content-Type`. The caption
  and file name go URI-encoded in `X-Caption` and `X-Filename`.
- `GET  /whatsapp/templates?leadId=`: approved templates the CRM can send to that lead, from its brand's
  WhatsApp account (cached 5 min; `&fresh=true`).
- `POST /whatsapp/leads/:leadId/templates` `{ name, language, params: { header, body } }`.
- `GET  /whatsapp/templates/library?brand=&status=&category=&quality=&sendable=&q=`
  (`whatsapp.manage`): every brand's read state and counts, plus the chosen brand's templates.
- `POST /whatsapp/templates/library/refresh` `{ brand }` (`whatsapp.manage`): read one brand again
  now; `{ result: { ok, count } | { ok: false, code } | { skipped: true } }`.
- `GET  /whatsapp/messages/:messageId/media`: a short-lived link to a message's file.
- `POST /whatsapp/leads/:leadId/ai/suggest`: an AI suggestion for the chat (`lead.update`).
- `POST /whatsapp/leads/:leadId/ai/take-over`: take the chat over from the AI (`lead.update`);
  returns the chat's AI state (`personInChat`, `takenOverBy`, `waitMinutes`, `summary`).
- `POST /whatsapp/leads/:leadId/ai/summary`: the one-line summary (`lead.update`) → `{ summary: { text,
  at } | null }`. 409 `AI_NO_KEY` when the brand's model has no key.
- `POST /whatsapp/messages/:messageId/rating` `{ value: 1 | -1 | 0 }`: rate an AI message.
- `GET | PATCH /whatsapp/ai/settings`, `POST /whatsapp/ai/test`, `GET /whatsapp/ai/stats?days=`:
  `ai.manage` only (the Developer role).
- `GET /whatsapp/ai/usage?days=1..90`, `GET /whatsapp/ai/credit`, `POST /whatsapp/ai/credit`
  `{ provider, type: 'topup' | 'sync', amountUsd, at?, note? }`, `DELETE /whatsapp/ai/credit/:id`:
  `ai.manage` only. The warning amount is saved with `PATCH /whatsapp/ai/settings` (`lowBalanceUsd`).
- Sending (`ai.manage` only; never a token or secret):
  - `GET /whatsapp/ai/sending`: each brand's profile, numbers (masked) with status, last failure,
    health and the AI's permission, plus the outgoing report. Each brand has `standbyLeads`; `unhandled`
    lists the events not added over 30 days (`brand`, `reason`, `detail`, `count`, `lastAt`).
  - `POST /whatsapp/ai/sending/check`: health checks (GET only).
  - `PATCH /whatsapp/ai/sending/brands/:brand` `{ enabled, note? }`: the emergency switch.
  - `POST /whatsapp/ai/sending/numbers/:phoneNumberId/ai` `{ confirmNoOtherBot: true }` allows the
    AI; `DELETE` on the same path stops it.
  - `POST /whatsapp/ai/sending/numbers/:phoneNumberId/reset`: refused or blocked → unverified.
  - `POST /whatsapp/ai/sending/brands/:brand/release-independent` `{ confirmPartnerBilling: true }`:
    releases the independent lock (see "Stopping or undoing independent sending"). Each brand in
    `GET` has `independentLock` `{ messagingAccountId, lockedAt, blocksSending }` or `null`.
- `GET  /whatsapp/leads/:leadId` includes `chat.canSend` and `chat.sendBlock`
  `{ reason, code, message }` when the CRM won't send from the chat's number, plus
  `chat.readOnly` `{ since, source }` when another app owns the chat. Each message has `origin`:
  `null`, `standby` or `other_app`.
- Send errors (409 unless said): `WHATSAPP_SENDING_DISABLED`, `WHATSAPP_SENDING_CONFIG`,
  `WHATSAPP_SEND_REFUSED`, `WHATSAPP_SEND_BLOCKED`, `WHATSAPP_RECIPIENT`,
  `WHATSAPP_TEMPLATE_REFUSED` (400), `WHATSAPP_ACCESS` (503), `WHATSAPP_UNREACHABLE` (503),
  `WHATSAPP_NOT_THREAD_OWNER`, `WHATSAPP_READ_ONLY`.
- `GET  /leads/config` now includes `whatsapp.brands`: the brands with a connected number.

## Code

- `backend/src/modules/integration/whatsapp/`: the webhook (signature, queueing, statuses) and the
  queue handler.
- `backend/src/modules/whatsapp/whatsapp.service.js`: receiving, the 72 h enquiry rule, replying,
  templates, inbox and files.
- `backend/src/modules/whatsapp/whatsapp.graph.js`: Cloud API calls. It reuses the Graph client in
  `integration/meta/meta.graph.js`, which now has `graphPostJson` and `graphPostForm`.
- `backend/src/modules/whatsapp/whatsapp.model.js`: conversations and messages.
- `frontend/src/pages/whatsapp/WhatsAppChat.jsx`: the chat. It is used in the lead drawer and in the
  inbox.
- `frontend/src/pages/whatsapp/WhatsAppInboxPage.jsx`: the `/whatsapp` page.
- `backend/src/modules/whatsapp/ai/`: `ai.usage.js` (usage report), `ai.credit.js` (estimate, levels,
  emails).
- `frontend/src/pages/whatsapp/AiUsageTab.jsx`: the Usage & credit tab.
- `backend/src/modules/whatsapp/sending-profile.js`: sending profiles from the configuration.
- `backend/src/modules/whatsapp/send-status.js` and `send-status.model.js`: the numbers' status,
  the gate for every send, health checks, the switch, the AI's permission and the reports.
- `backend/scripts/whatsapp-sending-profiles.js`: prints the profiles (configuration only).
- `backend/src/modules/whatsapp/template-library.js` and `template.model.js`: the template library,
  its reads from Meta (polling and Refresh now) and the list.
- `frontend/src/pages/whatsapp/WhatsAppTemplatesPage.jsx`: WhatsApp → Templates.
- `frontend/src/pages/whatsapp/WhatsAppSendingTab.jsx`: WhatsApp → AI assistant → Sending.
- `frontend/src/api/whatsapp.js`: queries and mutations. The notification stream's `whatsapp`
  events refresh them.

## Tests

`backend/tests/whatsapp.test.js` fakes Meta's API and covers:

- The webhook: verification, signature, duplicates, an unmapped number.
- New chats becoming leads, Click-to-WhatsApp ads, and the 72 h re-enquiry rule.
- Files in both directions.
- Who can see a chat; unread counts for the owner only.
- Replies and ticks in order, failures, and the 24 h rule.
- Templates.
- 10 / 2593181: refused with a neutral message, the attempt kept on the chat, the number held until
  a Developer resets it.

`backend/tests/whatsapp-sending.test.js` covers the sending profiles end to end:

- **Modes:** legacy unchanged, independent (the account on text, files and templates; not on
  reactions, uploads or read receipts), disabled.
- **Configuration:** a missing Messaging account, the denied duplicate number, a brand with two
  numbers, credentials per brand.
- **Meta's answers:** 10 / 2593181, 131042 and 368 on a reply, 131026, 190, a timeout, and the
  sanitised log line.
- **Health:** payment-only BLOCKED (141006) restricts and clears; any other BLOCKED blocks and
  clears; mixed errors never soften; AVAILABLE never verifies.
- **No payment method (Amore's case: legacy, shared token, account BLOCKED 141006, number
  LIMITED):**
  - a staff reply inside the window goes, with Amore's token and no Messaging account;
  - templates are refused before Meta, and other brands are untouched;
  - with a closed window nothing goes: no reply, no template, no AI reply;
  - AI stays off (the gate, activation, and an earlier activation);
  - 141006 with another blocking error blocks everything;
  - a reply refused for payment blocks the number, with one request and no retry;
  - a template refused for payment restricts templates only, and a reset clears it;
  - a failed delivery for payment restricts on a template and blocks on a reply.
- **Ticks:** in order, early ticks, failure after acceptance.
- **Webhooks:** duplicates through two accounts, and an account of another brand.
- **Conversation Routing:**
  - 131070 on a reply and on a delivery;
  - standby enquiries as read-only leads (no reply, template, reaction, blue tick or AI);
  - standby and normal copies stored once, either order;
  - re-enquiries, and copies without a phone number (held in the queue);
  - a brand without standby leads: nothing kept, an existing chat read-only, the counts hold no
    customer data;
  - the independent lock: legacy with a Messaging account stops the brand; with every setting
    removed and a restart the lock still stops it; disabled still works; incoming messages, leads
    and other brands carry on; release needs a Developer, a non-independent brand and a
    confirmation;
  - a new Messaging account recognised from `WHATSAPP_MESSAGING_ACCOUNTS` alone, and an unknown
    account's message filed under its number's brand only;
  - a normal message from a username held in the queue; handovers for a username, unknown fields,
    events without ids and a typo in `WHATSAPP_STANDBY_LEADS` counted or shown;
  - echoes and their ticks, and echoes to strangers;
  - handovers both ways, and out-of-order copies;
  - routing events from another brand's account.
- **Controls:** the switch, the AI's permission, a restart and a profile change, the reports.

`backend/tests/whatsapp-sending-profile.test.js` covers building profiles: typos, legacy accounts,
conflicts and fingerprints. In `whatsapp-ai.test.js`, Auto-reply needs a verified, allowed number;
a reply it couldn't send counts as failed, and one dropped by the switch as blocked.

`backend/tests/whatsapp-templates.test.js` fakes Meta's template list and covers: access
(`whatsapp.manage` only), what is stored from a read (statuses, quality, media, buttons, positional
and named variables), the filters, brand isolation and clean-up after an account change, templates
Meta no longer returns, a failed read keeping the last list, paging by cursor (250 templates over
three pages), incomplete answers that remove nothing (no list, no id, no cursor, a repeated page, a
failed later page, too many pages), a brand with sending off, the Refresh
now gap, one read per brand at a time, and the poll order.

## Changes

- **2027-01-02**: Imported ConvertWay messages show their photos, videos, voice notes and documents from the
  CRM's private copies (`feature/history-media`, not deployed), see
  [whatsapp-history-media.md](whatsapp-history-media.md).
- **2027-01-02**: **WhatsApp → Settings → Import chat history** (`feature/convertway-chat-history`, not
  deployed), see [whatsapp-history.md](whatsapp-history.md). A lead's chat now also shows imported
  ConvertWay messages (`origin: 'history'`), read-only and in order of time. They are kept apart from
  the live messages, so unread counts, the 24-hour window, the AI and automations don't see them.
- **2026-12-27**: Restarts no longer wait 10 s for open live streams, so fewer webhook calls are refused
  during a deploy; see "What happens during a restart" in `deploy/README.md`.
- **2026-12-27**: WhatsApp costs have their own service and doc, [whatsapp-pricing.md](whatsapp-pricing.md)
  (`fix/whatsapp-pricing`, not deployed).
- **2026-12-27**: **WhatsApp → Automations** (branch `feature/whatsapp-automations`, not merged or
  deployed). See `docs/whatsapp-automations.md`. Here: a message keeps template origin `automation` and
  its automation id, isn't counted as an inbox reply, and the webhook passes delivery receipts to the
  automations too.
- **2026-12-26**: **Marketing consent in chats** (`feature/whatsapp-consent`). Under the composer, "Ask
  for marketing consent" sends the brand's saved wording with two reply buttons while the chat is open;
  a "Yes" tap opts the person in to that brand's marketing (docs/whatsapp-audience.md, "Collecting
  consent"). Marketing templates sent from a chat now need valid consent
  (`WHATSAPP_NO_MARKETING_CONSENT`); replies and utility templates don't. Error 131050 on any chat
  message, staff template or standby copy, and Meta's `user_preferences` "stop", opt the person out.
  Consent-button taps are handled in `receiveMessage`; nothing else in the chat flow changed.
- **2026-12-26**: **Templates, Audience and Campaigns on one branch**
  (`feature/whatsapp-marketing-integration`, not merged or deployed). STOP opts out of marketing in the
  webhook; the AI never answers it. AI assistant moved into the WhatsApp section. Roles, going live and
  rollback: [whatsapp-marketing.md](whatsapp-marketing.md).
- **2026-12-26**: **Template editor and analytics** (same branch, not deployed): write templates,
  submit them to Meta for review, edit, duplicate and delete them, and template analytics with
  costs and failure reasons. Details in [whatsapp-templates.md](whatsapp-templates.md).
- **2026-12-26**: **Sending templates** (same branch, not deployed): header files, dynamic links,
  coupon codes, CRM values, checks, confirmation, one send per key, and the Template service for
  Campaigns and Automations. Details in [whatsapp-templates.md](whatsapp-templates.md).
- **2026-12-26**: **WhatsApp → Templates, stage 1** (branch `feature/whatsapp-templates`, not
  deployed).
  - A read-only library of each brand's templates, read every 15 minutes and on **Refresh now**,
    with search, status, category and quality filters, quality dots and a WhatsApp-style preview
    (media placeholders, buttons, variables and Meta's samples).
  - Strict brand isolation: only the brand's own template account is read and listed.
  - Reads are all or nothing: pages follow Meta's cursor, and an incomplete answer removes nothing.
  - `whatsapp.manage` only; Admin gets it by default on a new database. The chat's "Send a
    template" is unchanged.

- **2026-12-26**: **WhatsApp → Campaigns** (branch `feature/whatsapp-campaigns`, not merged or
  deployed). See `docs/whatsapp-campaigns.md`. Here: a message keeps its `campaign` id, campaign
  messages don't move a chat to the top or count as unread, and the webhook passes status updates to
  campaigns after its own handling.
- **2026-12-23**: **No payment method no longer blocks customer-service replies** (same branch, not
  deployed).
  - Before this, a health BLOCKED with 141006 blocked every send, including the free service
    replies Amore's number delivers today.
  - Payment errors now restrict templates only; replies inside the window go.
  - Any other blocking error still blocks the number.
  - A reply Meta refuses for payment blocks the number.
  - Free-form sends check the window just before sending.
  - AI stays off while restricted.
  - The Sending tab shows four states, and chats say when templates are unavailable.
- **2026-12-23**: **Sending profiles and sending status** (branch
  `feature/whatsapp-independent-messaging`, not deployed).
  - Per-brand modes: disabled, legacy, independent. Independent brands send `messaging_account_id`
    and read templates only from their own account.
  - The old send check (a message with no recipient) is gone. Numbers have a stored status that
    only real sends verify.
  - 10 / 2593181 is described as an unconfirmed permission refusal, no longer as "partner billing".
  - Refused attempts stay on the chat, with Meta's codes and `fbtrace_id` logged safely.
  - AI auto-replies need a verified number and a Developer's permission.
  - Emergency switch per brand.
  - Send outcomes in the reports.
  - Webhook account recorded; another brand's account is held.
  - Early ticks are kept until the message is saved.
  - Conversation Routing:
    - 131070 is about the chat;
    - standby enquiries become leads on read-only chats;
    - echoes are kept;
    - handovers move ownership;
    - any routing sign stops the AI;
    - the Path C risk is written up under "Sending and billing".
  - **Standby safeguards:** standby copies are kept and become leads only for brands in
    `WHATSAPP_STANDBY_LEADS` (none by default). A username's message is held in the queue instead
    of being dropped. Events the CRM doesn't add are counted, privacy-safe, on the Sending tab.
    "Stopping or undoing independent sending" and checking candidate settings are written up.
  - **Billing safeguard:** a legacy brand with a Messaging account doesn't send, and a brand that
    has been independent is locked against legacy (stored, survives settings removal and restarts)
    until a Developer releases it. Emergency rollback is `disabled` only; older releases can't
    enforce this.
  - New Sending tab. The AI assistant's tab bar scrolls sideways on a phone, instead of widening
    the page (`PageHeader` actions can shrink).
  - The billing section is corrected: the credit line is a hypothesis.

- **2026-12-22**: The WhatsApp inbox opens on **Mine** for managers who also work leads in a team
  (the Sales Team Lead). All and Unread are one click away. Others still open on All.
- **2026-12-22**: **Sending and billing.** We found why the CRM can't send on Springfit, Durfi,
  Serta and Simmons (Kaleyra's credit line), fixed the system users' access, and added the send
  check.
  - While a number can't send: Auto-reply skips it, and the chat tells staff to reply from
    ConvertWay.
  - The Developer page shows each number's status, with **Check now**.
  - Everything switches on by itself after the card swap.
  - Amore can send from the CRM now.
- **2026-12-21**: A chat from someone with a closed lead goes back to that lead's owner, and owners get an
  email when a person enquires again (details in `docs/leads.md`).
- **2026-12-18**: Fixed the whole page scrolling (sidebar and all) on WhatsApp → AI assistant. Cause:
  Tailwind's `sr-only` table captions are `position: absolute`; the content area wasn't a positioned
  box, so one far down the page stretched the whole document. The content area (`<main>` in
  `AppLayout.jsx`) is now `relative`, which fixes it on every page, and `npm run check:layout` fails
  if that is removed.

- **2026-12-18**: AI assistant → **Usage & credit** tab: tokens and cost by day, purpose, brand, model
  and person; estimated credit left per provider (recorded by the Developer); low-credit emails to
  Developers and Super Admins; a warning banner on every tab. A provider's own "out of credit" error
  also sends an email at once.

- **2026-12-17**: Only Claude Haiku 5.5 is in use (`AI_MODELS_ENABLED`). New built-in Developer role
  (Super Admin plus the developer tools, `ai.manage`); the AI assistant moved to a Developer section
  in the sidebar. Test & compare
  columns scroll inside instead of growing the page.

- **2026-12-17**: AI assistant: Off / Suggest / Auto-reply per brand, Claude or OpenAI (switchable per
  brand), product and store lookups, saves details on the lead, alerts the owner and managers,
  hands complaints over, steps back when a person replies and steps in after 15 minutes of silence.
  Test & compare screen, results per model, 👍 / 👎 on AI messages.

- **2026-12-17**: New permission `whatsapp.manage` and a WhatsApp sidebar section (Chats) for it;
  sales keep one WhatsApp item. Sales Execs don't see the Mine and brand filters (all their chats
  are theirs). The inbox fills the screen height.

- **2026-12-17**: A brand can run on its own portfolio's Meta app (`WHATSAPP_BRAND_APP_SECRETS`),
  because Meta doesn't deliver other portfolios' messages to the main app. Amore's WhatsApp number
  is 85277 76287 (not the 96430 24302 call number).

- **2026-12-17**: Each brand's own token (`WHATSAPP_BRAND_TOKENS`) and templates (several
  `WHATSAPP_WABA_ID`s), for the Durfi, Serta and Simmons accounts in their own portfolios.

- **2026-12-16**: Looks and behaves like WhatsApp: bubbles, wall, date chips, reactions on messages
  (both ways), quoted replies (both ways), chat search. An open chat never counts as unread or pops
  up a notification; reading is shared; one notification per chat per 10 minutes; messages keep
  WhatsApp's order.

- **2026-12-16**: Chats and the inbox update live for everyone who can see the lead (not only its
  owner), with no page refresh.

- **2026-12-16**: Stage 1. Chats become leads, the WhatsApp inbox, chat on the lead drawer, replies,
  files, templates, ticks and live updates.
- **2026-12-19**: Orbi (the CRM helper, `docs/orbi.md`) records its cost as AI runs with `kind: 'orbi'` and no brand:
  they show on Usage & credit and count toward the credit estimate, but not in the model comparison. Its switch
  and daily limit are on the Settings tab. `aiProviders.run()` takes optional `maxTokens` and `effort`.
- **2026-12-21**: **Take over** button on chats the AI is answering (works like a reply; the 15-minute
  step-in stays). Settings → Orbi gets "Who can use Orbi" per role (`orbiOffRoles`; see
  `docs/orbi.md`).
- **2026-12-21**: A one-line AI summary after Take over (and **Summarise chat**), recorded as
  `summary` runs.
