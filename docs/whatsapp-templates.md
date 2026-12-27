# WhatsApp templates

Everything about WhatsApp message templates in the CRM: the library, sending them from chats, the
**Template service** that Campaigns and Automations use, writing new templates and sending them to
Meta for review, and template analytics. Chats, the inbox, billing and sending profiles are in
[whatsapp.md](whatsapp.md).

Built on the branch `feature/whatsapp-templates` (not deployed).

1. **Library** (WhatsApp → Templates): each brand's templates read from Meta (stage 1, see
   [whatsapp.md](whatsapp.md#templates-whatsapp--templates)).
2. **Sending** (this doc): header files, dynamic links, coupon codes, values from CRM records,
   checks before sending, confirmation, one send per key.
3. **Editor**: drafts, Meta's rules, submit, edit, duplicate, delete, history.
4. **Analytics**: sent, delivered, read and failed per template, costs, failure reasons, export.

## Who

| Who | Can |
| --- | --- |
| Anyone who can update a lead (`lead.update`) | Send an approved template to that lead from its chat, pick or upload the header file for that lead's brand |
| `whatsapp.manage` | See WhatsApp → Templates (the library, read-only without `whatsapp.templates`) |
| `whatsapp.templates` (new) | Write, submit, edit, duplicate and delete templates, map blanks to CRM fields, manage each brand's header files, see analytics |

Super Admin and Developer get `whatsapp.templates` automatically. Admin gets it by default on a
**new** database; on the production database tick it on the Admin role in Roles after deploy (it is
not added to existing roles).

## Sending a template from a chat

**Send a template** in a chat opens three steps:

1. **Choose.** The lead's brand's approved templates, with category and header type. Templates the
   CRM can't send are listed separately with the reason: sign-in (authentication) templates,
   location headers, carousels, limited-time offers, and Flow, catalogue, product, one-time-code or
   call-permission buttons.
2. **Fill in.**
   - Every blank is listed with its CRM value (*From CRM: Customer name*). Anything can be changed
     for this message; *Use customer name* puts the CRM value back.
   - A header file is picked from the brand's files or uploaded (below).
   - The live preview is the server's own rendering (the same code that builds the message), so it
     shows exactly what goes out, including the link of a dynamic button.
   - Problems are shown on the field: missing value, a value with a new line, a tab or more than
     four spaces in a row, a header over 60 characters, a body over 1,024, a coupon over 15, a
     link ending with a space, the wrong kind or size of file.
   - **Review and send** stays off until there are no problems.
3. **Check and send.** The customer's name and masked phone, the brand, the ending of the number it
   goes from, the template, its category, the header file and the **estimated cost**. Sending needs
   the tick *I'm sending this to <name> from <brand>*. The server checks the lead and brand again
   (409 `WHATSAPP_CONFIRM` if they changed), and the same checks as the preview.

One press sends at most one message: the window makes a **send key** when it reaches step 3, and the
server claims it before calling Meta (below). Pressing twice, or a network retry, returns the first
result.

The old simple sender (`GET /whatsapp/templates?leadId=`, `POST /whatsapp/leads/:leadId/templates`)
still works for API callers; the chat no longer uses it.

### Blanks filled from CRM records

Never a phone number or email address.

| Source | Value |
| --- | --- |
| `lead.name`, `lead.first_name` | The customer's name / first name |
| `lead.city`, `lead.pincode`, `lead.interest` | From the lead |
| `brand.name` | The lead's brand (Durfi, Serta …) |
| `staff.name`, `staff.first_name` | The lead's owner |
| `sender.name`, `sender.first_name` | The person sending (empty for campaigns and automations) |
| `order.number`, `order.total`, `order.items`, `order.date` | The customer's latest order that isn't cancelled (Shopify) |
| `sale.total`, `sale.items` | The lead's recorded sale |

Each blank takes, in order:

1. the value the sender typed;
2. else the template's **mapping**: People with `whatsapp.templates` set it per template
   (`PUT /whatsapp/templates/library/:templateId/mapping`); it is kept across reads from Meta and
   recorded in the template's history and Activity logs;
3. else a **guess**: named blanks by name (`customer_name`, `first_name`, `city`, `order_id` …),
   positional blanks when Meta's sample is the brand's name. Other positional blanks (`{{1}}`) stay
   empty until mapped or typed.

### Header files

- **Kinds:**
  - images: JPEG or PNG, up to 5 MB;
  - videos: MP4 or 3GP, up to 16 MB;
  - documents: PDF, up to 25 MB.
- **Checked by content:** the file's first bytes must match its type, so a renamed file is refused.
- **Kept per brand.** A brand's files are never listed, linked or sent for another brand (404). The
  same file uploaded twice for a brand is kept once.
- **Storage:** `whatsapp-templates/<brand>/<year>/<month>/<random>.<ext>` (S3, or the uploads folder).
- **Upload to WhatsApp:** only when it is sent. Each sending number gets its own copy
  (`POST /<number>/media`), reused for 25 days (WhatsApp keeps media 30).
- **Order of steps:** the upload happens after the sending gates, so a blocked brand uploads
  nothing. An upload that fails sends nothing (502 `WHATSAPP_MEDIA_UPLOAD`).
- **Documents** go with their file name. **Removing** a file takes it out of the list; messages
  already sent keep their copy.

### Buttons

- **Dynamic link** (`https://…/{{1}}`): the sender (or the mapping) gives the end of the link. The
  preview shows the whole link.
- **Coupon code** (copy code): a value of up to 15 characters.
- **Quick replies, call and fixed links** need nothing: WhatsApp sends them as approved.

### Costs

Rates and rules: [whatsapp-pricing.md](whatsapp-pricing.md).

- **The estimate** is the rate for the template's category and the customer's country that day.
- An open 24-hour window doesn't make a template free: Meta charges utility templates in it too.
- The estimate, rate, its source and the country are stored with the message (`template.estimate`,
  `rate`, `rateSource`, `market`).
- **What Meta reports:** the `pricing` of each status webhook (billable, category, model, type) is
  stored on the message. Meta never sends an amount.

## Sending rules (every template, from anywhere)

- **Brand isolation:**
  - a lead only gets its own brand's templates, from the account that brand currently sends
    templates from;
  - another brand's template, or a template of the brand's previous account, is not found (404),
    by ID or by name;
  - header files are per brand too.
- **The same gates as a reply** (`whatsapp.service.js` `deliver`):
  - the brand's sending switch;
  - the independent lock;
  - the payment restriction on business-initiated messages;
  - the number's sending status.
- **Billing:** an independent brand's template goes with its own `messaging_account_id`, exactly
  like replies. The Template service has no other way to send.
- **Approved only:** pending, rejected, paused or disabled templates are refused.
- **Never retried:** a refused send is stored as a failed message with Meta's reason. A send key that
  reached Meta stays used, so it is never sent again. A send refused before Meta (missing value,
  blocked brand) frees its key.
- **Stored with each message:** the template's Meta ID, category and origin (`chat`, `campaign` or
  `automation`), the campaign or automation ID, the estimate, the send key and the sender. The text
  is stored encrypted, like every message.

## Template service (for Campaigns and Automations)

`backend/src/modules/whatsapp/template-send.js` is the only way other modules send a template.
Import it; don't call Meta or `deliverMessage` yourself.

```js
import {
  sendableTemplates,
  prepareTemplateForLead,
  sendTemplateToLead,
  SEND_ORIGINS,
} from '#modules/whatsapp/template-send.js';
```

### `sendableTemplates(brand)`

The brand's approved templates the CRM can send, from its current template account:

```js
[{ id, metaId, name, language, category, status, quality,
   media: 'IMAGE' | 'VIDEO' | 'DOCUMENT' | null,
   slots: [{ slot, kind, label, example, mappedTo }] }]
```

Use `id` (the CRM's ID) to refer to a template. `[]` when the brand has no template account or
sending is off.

### `prepareTemplateForLead(lead, input, { actor })`

Sends nothing. Use it to check a template, or to fill a preview, for one lead before queueing.

- `lead`: a Lead document, or a lean object with `_id`, `brand`, `name` … (the caller has already
  decided who gets it; no scope check).
- `input`:
  - `template`: `{ id }` or `{ name, language }`;
  - `values`: optional overrides, `{ [slot]: string }`;
  - `mediaId`: optional, the CRM ID of a header file of the lead's brand.
- `actor`: optional. A user fills `sender.*`; null leaves those empty.

Returns:

```js
{
  template: { id, metaId, name, language, category, status, quality },
  recipient: { leadId, name, phoneMasked, brand, brandLabel, sendingNumberEnding, messagingAccountId },
  slots: [{ slot, label, kind, example, source, sourceLabel, auto, overridden, value }],
  media: { format, types, maxBytes, chosen: { id, filename, mimeType, size } | null } | null,
  preview: { header, body, footer, buttons },
  problems: [{ slot, code, message }],   // empty when it can be sent
  canSend: boolean,
  windowOpen: boolean,
  estimate: { amount, currency: 'INR', note },
}
```

**Slots** are `header:<key>`, `body:<key>` (`1`, `2` … or the name of a named blank),
`button:<index>` (the end of a dynamic link) and `button:<index>:coupon`.

**Problem codes:**

| Code | Meaning |
| --- | --- |
| `missing` | A value is missing |
| `format` | New line, tab or more than four spaces in a row |
| `length` | The header, body or coupon is too long |
| `type`, `size` | The header file is the wrong kind or too big |
| `not_approved` | The template isn't approved |
| `unsupported` | The CRM can't send this kind of template |
| `blocked` | The brand or number can't send templates now |

### `sendTemplateToLead(lead, input, { actor })`

Sends once. `input` is as above, plus:

- `confirm: { leadId, brand }`: **required**. The lead and brand you meant; anything else is refused
  (409 `WHATSAPP_CONFIRM`). This stops a campaign built for one brand sending to a lead that moved
  brand.
- `sendKey`: **strongly recommended**, up to 120 characters, unique per intended message, e.g.
  `campaign:<campaignId>:<leadId>` or `automation:<ruleId>:<leadId>:<yyyy-mm-dd>`. A key that was
  already used returns `{ duplicate: true, state: 'sending' | 'sent' | 'failed', messageId }` and
  sends nothing. Claimed before Meta is called, so two workers with the same key send once.
- `origin`: `'campaign'` or `'automation'` (`SEND_ORIGINS`); `'chat'` is the default.
- `campaignId` / `automationId`: up to 64 characters, stored on the message for analytics.

Returns `{ duplicate: false, message }` (the stored message: id, status `sending`/`sent`, template
…). Errors are `ApiError`s:

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `WHATSAPP_TEMPLATE_INVALID` | Values or template not sendable; `details` lists them |
| 404 | | No such template or file for this brand |
| 409 | `WHATSAPP_CONFIRM` | Wrong lead or brand |
| 409 | `WHATSAPP_SEND_BLOCKED` and the sending codes in [whatsapp.md](whatsapp.md) | Brand switched off, restricted, no number, independent lock … |
| 502 | `WHATSAPP_MEDIA_UPLOAD` | WhatsApp didn't take the header file |
| 4xx/5xx | | Meta refused it. The failed message is stored; **don't retry automatically** |

Rules for callers:

- Send one message per call. There is no bulk send: queue and pace sends yourself, and stop the
  queue on `WHATSAPP_SEND_BLOCKED` or a sending code (the brand is blocked for everyone).
- Respect opt-outs and your own audience rules before calling; the service only checks WhatsApp's
  rules and the CRM's sending gates.
- The window and costs: templates go at any time, and are charged when delivered,
  also inside an open window.
- Ticks, failures and pricing arrive on the message by webhook. Read them from
  `WhatsAppMessage` (`template.campaignId`, `template.automationId`, `status`, `error`,
  `pricing`).

## Writing templates (the editor)

WhatsApp → Templates → **New template**, or **Edit** / **Duplicate** on a library template. Needs
`whatsapp.templates`.

### What it supports

- **Categories:** Marketing, Utility and Authentication. **Languages:** English (en, en_US,
  en_GB), Hindi, Bengali, Gujarati, Kannada, Malayalam, Marathi, Punjabi, Tamil, Telugu, Urdu,
  Arabic, French, German and Spanish.
- **Header:** none, text (one blank at most), or an image, video or document. A file header needs a
  sample file from the brand's header files. It goes to Meta through the app's upload, so the app
  must be known (`WHATSAPP_APP_IDS` per brand, else the login app).
- **Body, footer and buttons.** Blanks are numbered (`{{1}}`) or named (`{{first_name}}`), one style
  per template. **Add blank** puts in the next one.
- **Buttons:** quick replies, links (fixed or ending in a blank), a call button and a coupon code.
- **Samples:** each blank needs a sample value for Meta's reviewer.
- **Authentication:** Meta's fixed text with the security advice and the code's expiry
  (1–90 minutes), and a copy-code button. No header, and no own body text.
- **Live preview:** the phone preview updates as you type, with or without the samples.

### Meta's rules, checked as you type

The server checks the draft while you type (`POST /templates/drafts/check`), and once more on submit:

- name: lowercase letters, numbers and `_`, at most 512 (a name already used is refused on submit);
- body: at most 1,024 characters; header text at most 60 characters; footer at most 60, no blanks;
- blanks: numbered from 1 with none missing, one style, not at the very start or end of the body,
  not side by side, and each with a short, one-line sample;
- buttons: at most 10; at most 2 links, 1 call button and 1 coupon code (marketing only); text at
  most 25 characters; quick replies kept together; https links; a coupon of at most 15 letters and
  numbers;
- file headers: a file of the right kind for the brand;
- warnings (allowed): a utility template that sounds like an offer, and a blank-heavy body.

Problems show under their field once it was touched, or all of them after **Submit**.

### Drafts, submit and status

- **Save draft** keeps it in the CRM (status `draft`). Nothing goes to Meta.
- **Submit to Meta** (after a confirmation) sends it once:
  1. the draft is checked again;
  2. the brand must be on and have its template account; a switched-off brand sends nothing;
  3. Meta's limits are kept: 100 new templates an hour per account; an approved template can be
     edited once a day and 10 times in 30 days;
  4. a name already in the library, or submitted in the last hour, is refused;
  5. the draft is claimed (`submitting`), so two presses send one request;
  6. one request to Meta. **No retry.**
- **Afterwards:** `submitted`, and the template appears in the library as pending. Its status
  (approved, rejected with Meta's reason, paused, disabled) comes from the library's regular reads.
  If Meta refuses, the draft is `failed` with Meta's reason, and can be fixed and sent again.
- **Edit** a library template: Meta lets you change the content only; the name and language stay,
  and an approved template keeps its category. Only approved, rejected and paused templates can be
  edited.
- **Duplicate** makes a new draft `<name>_copy` from a library template or a draft.
- **Delete** a library template: type its name to confirm. It is removed at Meta and from the
  library, can't be undone, and Meta keeps the name blocked for 30 days. Drafts can be deleted until
  they are submitted.
- **History** (each template and draft): created, saved, submitted, refused, edited, deleted, blanks
  mapped and each status change. Every action is also in Activity logs.

## Template analytics

WhatsApp → Templates → **Analytics**. Needs `whatsapp.templates`.

- **Counts** templates sent by the CRM (chats, campaigns, automations), not by ConvertWay: sent,
  delivered, read and failed, with delivery rate (delivered ÷ sent) and read rate
  (read ÷ delivered).
- **Filters:** brand (or all brands), period (7, 30 or 90 days, or your own dates, up to 400 days)
  and origin.
- **Per day:** a bar chart of templates sent.
- **Per template:** sent, delivered, read, failed and both costs.
- **Costs:** **Estimated** (at sending), **Calculated** (delivered messages Meta calls chargeable ×
  rate), **Reported by Meta** (the whole account, approximate) and a reminder that the invoice isn't in
  the CRM. Messages without a known rate are counted, not shown as ₹0. See [whatsapp-pricing.md](whatsapp-pricing.md).
  Meta's own template analytics are **not** turned on.
- **Failure reasons:** Meta's error codes and messages, most frequent first.
- **Export CSV:** the same numbers, one row per template (safe for spreadsheets).

## API

Leads (`lead.view` to list, `lead.update` to prepare, send and handle files; the lead must be in the
caller's scope):

- `GET  /whatsapp/leads/:leadId/templates`: the brand's approved templates, each with `sendable`,
  `problems`, `media`, the number of blanks and buttons.
- `POST /whatsapp/leads/:leadId/templates/prepare` `{ template: { id } | { name, language }, values?,
  mediaId? }`: as `prepareTemplateForLead`.
- `POST /whatsapp/leads/:leadId/templates/send` `{ …prepare, confirm: { leadId, brand }, sendKey? }`:
  201 `{ duplicate: false, message }`, or 200 `{ duplicate: true, state, messageId }`.
- `GET  /whatsapp/leads/:leadId/template-media?kind=`, `POST` (the file as the body, its name in
  `X-Filename`): the lead's brand's header files.
- `GET  /whatsapp/leads/:leadId/template-media/:mediaId/link`: a short-lived link.

Template managers (`whatsapp.templates`):

- `GET|POST /whatsapp/templates/media?brand=&kind=`, `GET /whatsapp/templates/media/:mediaId/link?brand=`,
  `DELETE /whatsapp/templates/media/:mediaId?brand=`.
- `PUT /whatsapp/templates/library/:templateId/mapping` `{ mapping: { [slot]: sourceKey } }`.
- `GET /whatsapp/template-fields`: the CRM sources a blank can be mapped to.
- `GET /whatsapp/templates/editor`: languages, categories and Meta's limits.
- `GET /whatsapp/templates/drafts?brand=&status=`, `POST /whatsapp/templates/drafts` (a new draft),
  `POST /whatsapp/templates/drafts/check` (Meta's rules for unsaved fields).
- `GET|PUT|DELETE /whatsapp/templates/drafts/:draftId`; `PUT` takes the fields, not the brand.
- `POST /whatsapp/templates/drafts/:draftId/submit`, `POST …/duplicate`, `GET …/history`.
- `POST /whatsapp/templates/library/:templateId/edit` (a draft to edit it), `POST …/duplicate`,
  `GET …/history`, `DELETE /whatsapp/templates/library/:templateId` `{ confirmName }`.
- `GET /whatsapp/templates/analytics?brand=&from=&to=&origin=&template=` (no `brand` for every
  brand) and `GET /whatsapp/templates/analytics/export` (CSV).

Errors from the editor: `WHATSAPP_TEMPLATE_INVALID` (400, the problems listed),
`WHATSAPP_BRAND_OFF`, `WHATSAPP_TEMPLATE_ACCOUNT`, `WHATSAPP_TEMPLATE_APP`,
`WHATSAPP_TEMPLATE_NAME_TAKEN` (409), `WHATSAPP_TEMPLATE_RATE`, `WHATSAPP_TEMPLATE_EDIT_LIMIT`
(429), `WHATSAPP_TEMPLATE_META` (502, Meta refused; nothing retried), `WHATSAPP_CONFIRM` (400, the
typed name didn't match).

All answers are `Cache-Control: no-store`. Uploads and mapping changes are in Activity logs.

## What's stored

| What | Collection |
| --- | --- |
| Each brand's header files: kind, type, size, name, storage key, checksum, who uploaded, the WhatsApp copy per number | `whatsapptemplatemedias` |
| Send keys: key, state (sending, sent, failed), message | `whatsapptemplatesendkeys` |
| A template's mapping of blanks to CRM fields, and what can't be sent | `whatsapptemplates` (`variableMap`, `crmSendable`, `sendProblems`, `components`) |
| Per message: template Meta ID, category, origin, campaign or automation ID, estimate, send key, Meta's pricing | `whatsappmessages` |
| Drafts: brand, name, language, category, blank style, header (with its sample file), body, footer, buttons, samples, sign-in code settings, status (draft, submitting, submitted, failed), Meta's reason, the template it edits | `whatsapptemplatedrafts` |
| A template's history: created, saved, submitted, refused, edited, deleted, mapping changes, status changes seen at each read | `whatsapptemplateevents` |

No tokens, Meta URLs or raw answers are stored.

## Code

- `backend/src/modules/whatsapp/template-send.js`: the Template service.
- `template-compat.js`: what can be sent, Meta's value rules, the Cloud API components and the
  preview (pure).
- `template-fields.js`: CRM sources, guesses and filling the blanks.
- `template-media.js`: header files (checks, storage, per-number WhatsApp upload).
- `pricing/`: rates, estimates, calculated costs and Meta's own amounts (docs/whatsapp-pricing.md).
- `template-editor.js`: Meta's rules, drafts, submit, edit, duplicate, delete and history.
- `template-analytics.js`: the analytics and the CSV.
- `template.routes.js`: the routes above.
- `frontend/src/pages/whatsapp/TemplateSendDialog.jsx`: the chat's "Send a template".
- `frontend/src/pages/whatsapp/TemplateEditorPage.jsx`: the editor.
- `TemplateActions.jsx`: edit, duplicate, blanks from CRM, history and delete in the library, and
  the Drafts list.
- `TemplateAnalytics.jsx`: the Analytics view.
- `frontend/src/components/whatsapp/TemplatePreview.jsx`: the phone preview, shared by the library,
  the send window and the editor.

## Tests

- `backend/tests/whatsapp-template-compat.test.js`:
  - which templates can be sent and why not;
  - Meta's value rules;
  - the Cloud API components with named blanks;
  - the preview.
- `backend/tests/whatsapp-template-send.test.js` (Meta faked):
  - listing and scope;
  - filling from the CRM: names, the brand by its sample, a saved mapping, overrides;
  - mapping permissions;
  - missing and wrong values send nothing;
  - confirmation;
  - Durfi's own number, token and Messaging account;
  - image header with a dynamic link, the file uploaded once per number;
  - document file name;
  - coupon code with named blanks;
  - brand isolation of templates and files;
  - a switched-off brand uploads and sends nothing;
  - one send per key, also when two arrive together;
  - no retry after Meta refuses;
  - pricing from webhooks in any order;
  - Campaigns and Automations through `sendTemplateToLead`;
  - file sniffing and cost estimates.

- `backend/tests/whatsapp-template-editor.test.js` (Meta faked):
  - Meta's rules: names, lengths, blanks, samples, buttons, authentication;
  - what goes to Meta for numbered and named blanks, file headers and authentication;
  - who can write, submit and delete;
  - drafts: create, save, check, delete, only while not submitted;
  - submit once, also when two presses arrive together; a name already used;
  - Meta refusing: the draft is failed with the reason, nothing retried;
  - 100 an hour;
  - a file header's sample through the brand's app;
  - edit (name and language kept, edit limits), duplicate and delete with a typed name;
  - a switched-off brand submits nothing.
- `backend/tests/whatsapp-template-analytics.test.js`:
  - counts and rates per template, ConvertWay left out, brand isolation;
  - estimated and recorded costs; failure reasons;
  - periods and filters; who can see it;
  - the CSV export (safe for spreadsheets).

## Changes

- **2026-12-27**: costs come from the shared pricing service; a utility template inside the window is no
  longer shown as free; "Reported by Meta" on Analytics (`fix/whatsapp-pricing`, not deployed).
- **2026-12-26**: Joined with Campaigns and Audience: campaigns use the library and the brand's header
  files; analytics counts campaign messages once; the cost from delivery reports is labelled as our
  calculation; marketing templates are refused for people who opted out (`WHATSAPP_OPTED_OUT`).
- **2026-12-26**: **Template editor and analytics, stages 3 and 4** (branch
  `feature/whatsapp-templates`, not deployed).
  - The editor: new templates and drafts in all three categories and 17 languages, text and file
    headers, buttons, numbered or named blanks with samples, authentication templates, the live
    preview, Meta's rules checked as you type.
  - Submit to Meta (once, no retry), status and Meta's reasons from the library's reads.
  - Edit, duplicate and delete (typed name) library templates; the history of each template.
  - Template analytics with costs, failure reasons and CSV export.
  - WhatsApp → Templates opens with `whatsapp.manage` or `whatsapp.templates`.
  - Fixed during testing: saving an already-saved draft failed, so every edit failed; a "fill in"
    message stayed on screen right after typing in the send window.
- **2026-12-26**: **Sending templates, stage 2** (branch `feature/whatsapp-templates`, not deployed).
  - The chat's new **Send a template**:
    - image, video and document headers;
    - dynamic links, coupon codes, quick replies and call buttons;
    - blanks from CRM records with overrides;
    - the server's live preview and checks;
    - a confirmation step with the estimate;
    - one send per press.
  - The Template service and its contract for Campaigns and Automations.
  - Per-brand header files, checked by content.
  - Meta's pricing stored from status webhooks; estimates from `WHATSAPP_TEMPLATE_RATES`.
  - The new `whatsapp.templates` permission.
  - Fixed: the library's brand tabs marked every brand as connected or not by the brand being
    viewed, not by its own sending.
