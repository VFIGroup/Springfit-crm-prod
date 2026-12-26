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
| `whatsapp.manage` | See WhatsApp → Templates (the library) |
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

- **The estimate** is the category's rate per message from `WHATSAPP_TEMPLATE_RATES`
  (`marketing=…,utility=…,authentication=…`, INR). The defaults are India's rates (marketing
  0.7846, utility 0.115, authentication 0.115).
- A **utility** template inside an open customer-service window (the customer wrote in the last
  24 hours) is estimated as free, as Meta charges it.
- The estimate is stored with the message (`template.estimate`).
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
- The window and costs: templates go at any time. Marketing is always charged; utility is free
  inside an open window.
- Ticks, failures and pricing arrive on the message by webhook. Read them from
  `WhatsAppMessage` (`template.campaignId`, `template.automationId`, `status`, `error`,
  `pricing`).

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

All answers are `Cache-Control: no-store`. Uploads and mapping changes are in Activity logs.

## What's stored

| What | Collection |
| --- | --- |
| Each brand's header files: kind, type, size, name, storage key, checksum, who uploaded, the WhatsApp copy per number | `whatsapptemplatemedias` |
| Send keys: key, state (sending, sent, failed), message | `whatsapptemplatesendkeys` |
| A template's mapping of blanks to CRM fields, and what can't be sent | `whatsapptemplates` (`variableMap`, `crmSendable`, `sendProblems`, `components`) |
| Per message: template Meta ID, category, origin, campaign or automation ID, estimate, send key, Meta's pricing | `whatsappmessages` |
| A template's history: mapping changes, status changes seen at each read | `whatsapptemplateevents` |

No tokens, Meta URLs or raw answers are stored.

## Code

- `backend/src/modules/whatsapp/template-send.js`: the Template service.
- `template-compat.js`: what can be sent, Meta's value rules, the Cloud API components and the
  preview (pure).
- `template-fields.js`: CRM sources, guesses and filling the blanks.
- `template-media.js`: header files (checks, storage, per-number WhatsApp upload).
- `template-pricing.js`: estimates and recorded costs.
- `template.routes.js`: the routes above.
- `frontend/src/pages/whatsapp/TemplateSendDialog.jsx`: the chat's "Send a template".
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

## Changes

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
