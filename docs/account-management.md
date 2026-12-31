# Account management module

After-sales work in the CRM: customers, the product catalog, warranties, the customer import and
tickets. Warranty claims, approvals and service reports are being built on top of these, in that
order (see "Coming next"). Read this before changing anything under `backend/src/modules/customer/`,
`backend/src/modules/service/` or `frontend/src/pages/service/`, and update it in the same change.

## Who uses it

| Permission               | Who                                   | What they can do                                                                                   |
| ------------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `customer.view`          | Service Manager, Admin (not Sales Exec since 2026-12-21) | Customers, warranties and products. Phone, email and address are masked.            |
| `customer.manage`        | Service Manager, Admin                | Add and edit products, import customers and products, cancel a warranty entered by mistake.        |
| `customer.contact.view`  | Service Manager, Admin                | See phone, email and address in full without "Show contact details".                               |
| `service.work`           | Service Manager, Admin (not Sales Exec since 2026-12-21) | Add and edit customers, register and edit warranties. Log, take and work tickets (own, plus their team's queue). Claims later. |
| `service.manage`         | Service Manager, Admin                | Make a warranty void (misuse). See every ticket in their scope, assign and reassign, service settings. |
| `claim.approve`          | Service Manager, Admin                | Level-1 claim approvals (stage 3).                                                                 |
| `claim.approve.goodwill` | Admin                                 | Level-2 approvals for goodwill decisions (stage 3).                                                |
| `report.export`          | Service Manager, Admin                | Report CSV downloads (stage 4).                                                                    |

Super Admin has every permission. Customers have **no scope**: everyone with `customer.view` sees
every customer, with contacts masked. The menu section is "Account management" (Customers,
Warranties, and Products for `customer.manage` / `service.manage`). Tickets comes first for
`service.work` / `service.manage`, with a "new" pill for the team queue.

### Roles: the one-time grant

Existing roles don't pick up new permissions by themselves. `ROLE_GRANTS` in `role.defaults.js`
lists one-time grants. `ensureDefaultRoles()` runs each through `runOnce(key)`
(`modules/system/migration.model.js`, a `Migration` record per key), so a grant is applied once
ever. A permission an admin later removes is **not** added back. The first grant
(`grant-2026-12-account-management`) adds all 8 permissions to Admin, `customer.view` +
`service.work` to Sales Exec / Telecaller, and creates the **Service Manager** role (scope `all`,
everything except goodwill approval, plus `report.view`) unless a role with that name exists.
Admin needs all 8, or it couldn't assign Service Manager (`canGrantRole`).
Grants can also take permissions away (`remove`): `grant-2026-12-sales-exec-focus` (2026-12-21)
takes `lead.create`, `customer.view` and `service.work` from Sales Exec / Telecaller, so sales
executives see no Add lead, Tickets, Customers or Warranties. A role an admin later edits is left
alone after that. Tests use a test-only role `cce` (`tests/helpers.js`) for customer-care work.

### Home page

`frontend/src/auth/home.js`: lead workers (lead permissions, the IVR desk, or `report.view` with no
service permission) start on the Dashboard. Others start on My day, Visits, Tickets or Customers. The menu
hides Dashboard (`leadsOnly`) for people who aren't lead workers.

## Data (MongoDB collections)

| Model            | File                                | What it is                                                                                                  |
| ---------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `Customer`       | `customer/customer.model.js`        | `code` C-000001, name + `nameKeys`, phone (required), second phone, email, address, city / state / pincode, `brands`, `emailUpdates`, `source` (import, manual, ticket, warranty, lead). |
| `Product`        | `customer/product.model.js`         | The catalog: brand, code (SKU, unique per brand), name, category, size, `warrantyMonths` (1 to 360), `fullCoverMonths` (free-replacement part, defaults to the whole term), MRP, `aliases` (names learned from imports). |
| `Warranty`       | `customer/warranty.model.js`        | `code` W-000001. One product bought by one customer: `productSnapshot`, serial, invoice, `purchaseDay`, `startDay`, `endDay`, `fullCoverEndDay`, dealer or `purchasedFrom`, price, invoice file, `status`. |
| `CustomerImport` | `customer/customer-import.model.js` | One import batch: file name, rows, `nextRow` (to carry on after a stop), totals.                             |
| `Ticket`         | `service/ticket.model.js`           | `number` T-000001. Customer, brand, warranty, product name, `source` (ticket from), `item` (size, quantity, purchase and manufacture dates, invoice value, serial, dealer, factory), category (nature of complaint), channel, priority, subject, description, `status` (12 stages, below), `isOpen`, `escalated`, `assignedTo`, `assignedAt`, `team`, `region`, `fulfilment` (solution, pick-up partner and details, new product info, new SO number, dispatch), `payment` (date, mode, amount), `sla`, `resolution`, `reopenCount`, `previousTicket`, attachments. |
| `ServiceSettings`| `service/service-settings.model.js` | One document: SLA hours per category, first response hours, reopen days, claim target days, approval reminder hours, customer emails switch, queue team and care phone / email per brand. `getServiceSettings()` fills in defaults. |
| `ServiceEvent`   | `service/service-event.model.js`    | The timeline for customers and tickets ("History"): created, warranty registered, edited, voided, contact viewed, ticket logged / taken / assigned / note / call / stage changed / escalated / closed / reopened, email sent. Claim events later. |
| `Order`          | `customer/order.model.js`           | An online store order (Shopify): store, brand, `shopifyId`, `number` (#1234), customer, `placedDay`, payment and delivery status, `cancelledAt`, total, `items` (SKU, title, quantity, price, product, `state`, warranties), `flags` (`no_phone`, `check_warranty`). No contact details. |
| `ShopifySku`, `ShopifyEvent`, `ShopifyStoreState` | `integration/shopify/shopify.models.js` | Item codes and what they mean (product, no warranty, waiting); the webhook queue (encrypted body, cleared once applied); per store: last webhook, last catch-up, lease. |
| `ServiceFile`    | `service/service-file.model.js`     | An uploaded photo or PDF (invoice now; claim photos later). Stored on disk like visit photos.                |
| `VisitCounter`   | `system/counter.model.js`           | Shared sequence counter (name kept from visits so dealer codes keep counting). `formatCode('C', n)`.          |

### Contact details are protected

- Phone, second phone, email and address are **encrypted** (`*Enc`), with a hash for lookups
  (`phoneHash` is unique: one customer per phone; `altPhoneHash` and `emailHash` for search) and a
  masked copy for lists (`utils/contact.js`, the same hashing as leads, so a customer's leads are
  found by phone).
- `toCustomerDTO(customer, viewer)` sends masked values unless the viewer has
  `customer.contact.view`. The `*Enc` and `*Hash` fields never leave the server.
- **Show contact details** (`POST /customers/:id/reveal`) is audited (`customer.contact_reveal`),
  added to the timeline, and counts against the same daily limit as lead phone reveals
  (`audit/reveal-limit.js`). The page hides them again after a minute.
- Edits are audited with field names only, never values. Contacts never go into logs,
  notifications or staff emails.
- City, state and pincode are plain (for filters and reports).

### Warranty terms

- Days are IST `YYYY-MM-DD` strings (`utils/days.js`).
- `endDay` = the day before the same date `warrantyMonths` later (`termEndDay`). When that date
  doesn't exist (31 Jan + 1 month) it is the month end. `fullCoverEndDay` works the same way with
  `fullCoverMonths`.
- The months are copied into `productSnapshot` when the warranty is registered, so editing the
  catalog later doesn't change existing warranties.
- `status`: `active`, `replaced`, `void` (misuse: the serial stays blocked) or `cancelled`
  (entered by mistake: the serial is freed, `serialKey` set to null). `expired` and `expiring`
  (30 days or less) are worked out when read (`warrantyState`), never stored.
- Serial numbers are unique per brand, compared without spaces, dashes or case (`serialKeyFor`).
- Checks: purchase date not in the future or before 1990, start date within a year of purchase.
  A warranty with an open claim is locked (`WARRANTY_LOCKED`, used from stage 3).

## Tickets

**Stages** (`status`, from the team's old ticket system, `TICKET_STATUS_INFO`):

| Group | Stages |
|---|---|
| Working | New (set when logged), In Progress, Assigned, Visited, Follow Up, Reopened (set by reopen) |
| Waiting on others (the time to resolve **pauses**) | Packed Images Pending, Pending from customer |
| Pick-up and settlement | Pick-Up Initiated, Reverse Pick-Up (both need a **pick-up partner**), Credit Note |
| Finish | Closed (only through Close, with an outcome) |

- **Moving between stages:** the assignee or a manager picks any stage from the menu on the ticket
  page (`POST /tickets/:id/status` with an optional note). It is recorded on the timeline
  (`ticket_status` with from and to).
- **Automatic stages:**
  - **Send for a visit** moves the ticket to **Assigned**;
  - the visit report moves it to **Visited** (`auto: true`);
  - Take keeps New → In Progress.
- **Escalation** is a flag (`escalated`), not a stage.

**Pick-up partners:** Bluedart, Delhivery, Xpressbees, Rivigo, Safexpress, Pikall, DP World, Gati,
OM Logistic, Scorpion, ABT Pvt. Ltd., Private Vehicle.

**Solution** choices: Repair, Replacement, Pro-Replacement, Sales Return, Credit note, Refund,
Complimentary, Short Material, Not Required.

**Nature of complaint** (the ticket's category, with the default time to resolve):

| Nature | Hours |
|---|---|
| Product Issue | 72 |
| Production / Quality Check Issue | 72 |
| Logistic Issue | 48 |
| Custom | 96 |
| Miscellaneous | 24 |
| Not Required | 24 |

**Factories** are a list in Service settings (default "VFI - Haridwar").

**Who sees what** (`ticket.access.js`, `ticketVisibility`): people with `service.manage` see every
ticket in their scope. People with only `service.work` see their scope, tickets they logged, and
unassigned tickets in **their own team's queue**. The same rule is used for lists, the ticket page
and every action. The ticket DTO carries an `actions` object (take, assign, note, attach, edit,
status, close, reopen, followUp, inspect) so the page only shows what will work.

**Logging** (`/tickets/new`):
1. **Who:** "Ticket from" (Customer, Dealer / Retailer / MBO, Distributor), then the phone (checked
   as typed). A known customer shows their open tickets and warranties; an unknown number gets a
   name, city and email inline (encrypted like any customer).
2. **Product:** a warranty chip, which fills the product, size, purchase date, invoice value,
   serial and dealer. Or brand and product name, then:
   - **Quantity** and **Date of purchase** are required;
   - size, date of manufacture, invoice value (₹), serial number, dealer and factory are optional.
   - The checks: dates can't be in the future, and something can't be made after it was bought.
3. **Nature of complaint** chips, "In a few words", details, how they contacted us, priority and
   photos.

A summary on the side ticks each step and holds **Log ticket**. The line next to the button says
what's still missing.

**Who handles it.** For now only the service manager logs tickets, so the form doesn't ask: a
ticket stays with whoever logs it (`assign: 'me'`), and they can reassign it from the ticket page.
The API still accepts the other choices for later:

- **Me** (default for a CCE on a call).
- **Team queue**: the brand's queue team (`brandTeams` in settings, otherwise the brand's sales
  team that isn't the hotel team). Anyone in that team can **Take** it; take is one atomic update,
  so two people taking at once get one winner and a 409 `TICKET_TAKEN`.
- **Auto**: the queue team's member with `service.work` and the fewest open tickets.
- **Someone** (managers only).

The success screen shows the ticket number big, to read out to the customer.

**Time to resolve (SLA).** `sla.dueAt` = logged time + `slaHours[category]` (calendar hours;
defaults in the nature table above).
- **Pausing:** Packed Images Pending and Pending from customer pause the clock. Moving to any other
  stage moves `dueAt` forward by the time spent paused (`pausedMs`).
- **Changing the nature of complaint** recalculates `dueAt`. `firstResponseAt` is set when the ticket came in live
(phone, IVR, walk-in), on a logged call, or on a note marked "I contacted the customer". At close,
`sla.met` = closed on or before `dueAt`. The chip turns amber with a quarter of the time (or 4 h)
left, red when overdue, grey ("Clock paused") while waiting on others.

**Escalation** (`ticket-jobs.js`): every 5 minutes, open tickets past `dueAt` and not paused are
flagged and the assignee plus the service managers in scope get a notification (in-app and
email). It fires once per due time (`sla.escalatedFor`), so running the job twice does nothing.

**Close** needs a resolution, an internal note (3+ characters) and a message for the customer
(pre-filled per resolution). It is blocked while a linked claim is open. **Reopen** works within
`reopenWindowDays` (default 7) of closing; later, 409 `REOPEN_WINDOW_PASSED` and the page offers a
**follow-up** ticket linked to the old one (`previousTicket`).

**Inspection visit** (`ticket-visit.service.js`): a service manager (action `inspect`) sends a
field executive (`visit.field`, in scope; `GET /service/field-people`) to the customer on a day,
with a note. The ticket page's **Inspection visit** card shows the person, day and status, then
the report (outcome, findings, photo count; the photos are files of the ticket). Move (day or
person), Cancel (with a reason), or Send again after it ends; one open visit per ticket. Closing
the ticket cancels a planned visit. The field executive works it from the field app, never
`/tickets`, and gets the ticket's updates while the visit is open. Details:
`docs/field-visits.md`, "Ticket visits". The SLA keeps running during a visit. Sending a visit
moves the ticket to **Assigned**, and the report moves it to **Visited**.

**Notifications**: `ticket_assigned`, `ticket_escalated` (both also by email) and
`ticket_reopened`. Staff messages carry the ticket number, category and customer name, never
contacts.

### Customer emails

`customer-emails.js`: an email when a ticket is logged and when it closes (with the closing
message, never the internal note or the staff-written subject). Sent only when **all** hold:
`customerEmails` is on in Service settings (**off by default**), the server runs in production,
the customer has an email, their service emails switch is on, they haven't unsubscribed, and
`canReceiveEmail` allows the address. The layout shows the brand and its care phone and email from
settings, and an unsubscribe link (HMAC token of the customer id, plus a `List-Unsubscribe`
header) to the public `/email-preferences` page (`POST /customer-emails/unsubscribe`). Each email
sent is added to the timeline with the address masked.

### Service settings

Settings button on Tickets (`service.manage`): customer emails switch, SLA hours per kind, first
call within (hours), reopen days, and per brand the queue team, care phone and care email. Saved
with `PATCH /service/settings`, audited (`service.settings_update`). Applies to tickets from then on.

## Customer import

`/customers/import` (`customer.manage`). Built for files in any layout:

1. **Pick** an `.xlsx` or `.csv` (up to 20,000 rows, `readSpreadsheet({ maxRows })`).
2. **Match the columns.** The header row is found in the first 10 rows, and columns are pre-filled
   from common header names (`columnMapping.js`: "Mobile No", "Bill No", "Invoice Date",
   "Dealer"…). Name and phone are needed. Product, purchase date and serial add a warranty too.
3. **Check** (nothing is saved): tiles for new customers, known customers, warranties to add,
   already registered, rows with problems. Product names not in the catalog are listed: pick the
   catalog product each means and check again. The choice is saved as a product alias. Rows with
   problems can be downloaded as a CSV (formula-safe).
4. **Import.** Sent in chunks of 250 rows. A `CustomerImport` batch keeps `nextRow`, so a stopped
   import offers "Carry on from row N".

Rules (`customer-import.service.js`):

- Customers are matched by phone. A known customer is not changed: only empty details are
  filled in, and the brand added.
- A warranty's `importKey` (hash of phone, brand, product, purchase day, invoice, serial) is
  unique, so **importing the same file twice adds nothing**.
- Dates: Excel serial numbers, `2025-03-14`, day-first `14/03/2025` or `14-03-25`, `14-Mar-25`,
  `Mar 14, 2025` (`import.parse.js`). Warranty "5 Years" or "60" (months) works when the file
  has its own warranty column. Otherwise the catalog product's months are used.
- Each row carries its spreadsheet row number, so error rows are right across chunks.
- A serial already registered to someone else is an error for that row only.
- The batch is audited (`customer.import`) when it starts.

Products can be imported too (Products page, "Import"): brand, name, warranty required.

## Shopify orders (live from the brand websites)

Each brand's Shopify store sends its orders to the CRM. Code: `backend/src/modules/integration/shopify/`.

**What an order does** (`shopify.orders.js`, the same for webhooks and the catch-up, safe to repeat
in any order):

1. **Buyer:** the buyer becomes a customer, found by phone.
   - Phone order: billing, then shipping, then the order's own phone. The first Indian number is
     the main one; a second, different number becomes the alternate.
   - A known customer only gets empty fields filled (`fillBlanksUpdate`) and the brand added.
   - A new one is created with source `shopify`.
2. **Order:** the order is saved with no contact details, only keyed hashes of its phone numbers (which of
   the customer's numbers it came with). An older version never replaces a newer
   one (`shopifyUpdatedAt`).
3. **Item codes:** each item is matched through the SKU map (`ShopifySku`).
   - A new code is linked to a catalog product by itself when its SKU or name matches one.
   - Otherwise it waits under **Products → Shopify items**.
   - **By product** (`shopify.groups.js`): the websites give every size its own code, and custom
     sizes come with the size typed into the name. Codes are grouped by their name with the size,
     units and brand name taken out ("Memory Foam Mattress, 74.8x69.6x8 Inch" and "Memory Foam
     Mattress · King - 78x72 IN" are one row). Setting a row's warranty links all its waiting
     codes to one product, new or existing. Several rows (spelling variants) can be ticked and set
     together. Codes already linked are never changed by a row.
   - **Shopify's product list** (`shopify.products.js`, needs `read_products`): each catch-up
     (and `npm run shopify -- products`) reads the store's products and their sizes' SKUs into
     `ShopifyProduct`. A code whose SKU is a product's size joins that product's row. A code
     without one (a typed custom size, an old code) joins a product when its name without the
     size is that product's name: the same words, allowing one typo ("Orginal"), a short form
     ("Ortho" for "Orthopedic"), or missing words that fit only one product ("Advance Protector").
     Anything less certain keeps its own row. Rows are by product name, so a draft and a live
     copy make one row. A store without `read_products` keeps the name-only rows.
   - **Catalog from Shopify:** each such product (gift cards left out) is also a catalog product
     (`source: 'shopify'`, `shopifyKey` = its name key), made **without a warranty term**
     (`warrantyMonths: null`; Shopify has no warranty field). A catalog product with the same
     name is adopted instead of a duplicate; names and terms set by staff are never overwritten.
     The brand's codes of that product are linked to it (also a new code from an order, through
     `catalogProductFor`). Their items wait as `no_term` ("Waiting for warranty"). When staff set
     the term (Catalog → edit, or **Set warranty** on the Shopify items row, which edits the same
     product), the waiting orders get their warranties in the background.
   - **Sizes and MRP:** each catalog product from Shopify keeps its sizes (`Product.sizes`: code,
     size, MRP = Shopify's "compare at" price, selling price), refreshed with the products. The
     Catalog shows the MRP range; the product dialog lists every size (`GET /products/:id`). A
     warranty from an online order records the size bought and its MRP. Serta's store has no
     "compare at" prices, so its MRP stays empty.
   - **Left out:** gift cards, and draft or archived products that never had an order (tests,
     copies, old drafts). One added earlier that becomes such a product is removed, as long as no
     code, order or warranty uses it and it has no term.
   - **A store the CRM can't read** (Amore, webhooks only): `npm run shopify -- import-products
     --brand amore --file products_export.csv` reads a Shopify product export (Products → Export)
     the same way; it counts first, `--apply` saves.
   - A product without a term can't be picked when registering a warranty by hand, and the
     customer import reports it as an error. A Shopify items row linked to such a product can
     still be set to another product or **No warranty**.
   - The orders are updated in the background (`applyResolvedSoon` in `shopify.orders.js`): the
     page shows "Creating warranties: N orders to go" until done. The catch-up runs it again, so
     a restart in the middle is picked up.
4. **Warranties:** a matched item gets **one warranty per unit** once the order is **paid or
   shipped** and not cancelled.
   - Each warranty is registered via `shopify`, with invoice number = order number and start =
     order day (IST).
   - Each unit's warranty has a fixed key (`shopify:<store>:<order>:<line>:<unit>`), so a unit is
     never registered twice.
5. **Cancellations and refunds:** a cancelled or refunded order (or a lowered quantity) cancels the
   warranties no longer wanted.
   - A warranty a ticket or claim uses is kept, and the order is flagged `check_warranty`.
6. **Orders without a phone:** they are saved and flagged `no_phone`. A manager adds the buyer on
   the Shopify items page, and the warranties follow.
7. **History:** the customer's History shows "Online order #1234" lines.
8. **Leads:** a lead with the same phone shows **"Bought online: #1234"** (`purchases` on
   `GET /leads/:id`). Its status is left to the salesperson.

**How orders arrive:**

- **Webhook:** `POST /api/v1/webhooks/shopify` (`shopify.routes.js`).
  - It checks the HMAC (`X-Shopify-Hmac-Sha256`) with the store app's client secret.
  - It saves the delivery encrypted (the buyer's details are in it), once per
    `X-Shopify-Webhook-Id`, and answers straight away.
  - `shopify.worker.js` applies it and then clears the body.
  - An unknown store or a bad signature gets 401.
- **Catch-up:** every `SHOPIFY_SYNC_MINUTES` (default 180), `shopify.sync.js` reads orders changed
  since the last run (with 15 minutes of overlap) through the Admin API.
  - It puts back any order webhooks Shopify removed after failed deliveries.
  - A DB lease per store stops two servers running it at once.
  - An order the CRM refuses (one of its own fields does not pass, `shopify.errors.js`) does not
    stop the others. It is set aside in the store's state (`failedOrders`: order number, reason and
    field names, never buyer details), shown on Developer → Integrations and in
    `npm run shopify -- status`, and read again at each catch-up until it fits or is gone from the
    store.
  - The sync point (`lastSyncedAt`) only moves on when every other order was applied. A Shopify,
    network or database error, or more than 50 orders set aside, stops the run; the next one starts
    from the same point.
- **The same order twice** (a repeated webhook, or webhook and catch-up together) stays one order:
  - Orders are unique per store and Shopify id, and each unit's warranty has a fixed key.
  - An order saved whose warranties were interrupted (`reconcilePending`) is finished the next time
    it arrives.
- **Phones** are checked with the same rule as customers (`normalizeCustomerPhone`). A placeholder
  typed at the checkout (one digit ten times, 1234567890) counts as no phone: the next number on the
  order is used, or the order is kept with the flag `no_phone`.
  - It also links waiting codes the catalog now knows.
- **Access:** the Admin API token comes from the client credentials grant (client id + secret, a
  token for about 24 hours, kept in memory only).
- **Checkouts** (off by default): stores in `SHOPIFY_CHECKOUT_STORES` also send `checkouts/create` and
  `checkouts/update`; the catch-up reads `abandonedCheckouts`. Kept as `ShopifyCheckout` for 90 days, for
  WhatsApp reminders only: a checkout never makes a customer, order or warranty. An order closes its
  checkout. See [whatsapp-automations.md](whatsapp-automations.md#shopping-reminders).
- **Deliveries** (off by default): for stores in `SHOPIFY_DELIVERY_STORES` the catch-up asks which shipped orders
  were delivered and keeps the time (`Order.deliveredAt`), for the WhatsApp message "Order delivered" only. See
  [whatsapp-automations.md](whatsapp-automations.md#order-delivered).
- **Servers without settings:** a server with no Shopify settings (the Mac's dev server) never
  takes deliveries or runs the catch-up.

**Settings** (backend `.env`, server only; never commit them):

```
SHOPIFY_STORES=<store>.myshopify.com=<brand>,...
SHOPIFY_CLIENT_IDS=<store>.myshopify.com=<client id>,...
SHOPIFY_CLIENT_SECRETS=<store>.myshopify.com=<client secret>,...
SHOPIFY_API_VERSION=2026-10        # optional
SHOPIFY_SYNC_MINUTES=180           # optional
SHOPIFY_CHECKOUT_STORES=           # optional; stores whose checkouts are kept (shopping reminders)
SHOPIFY_DELIVERY_STORES=           # optional; stores asked which orders were delivered
SHOPIFY_WEBHOOK_URL=...            # optional; default CLIENT_URL + /api/v1/webhooks/shopify
```

**Setting up a store** (once per brand store; about 15 minutes):

1. On dev.shopify.com, signed in with the store owner's (or a staff) account, open the **store's
   organization**. Create an app named "VFI CRM".
   - The app and the store must be in the same organization, or the token request is refused.
2. In the app's version settings:
   - Add the scopes `read_orders`, `read_all_orders`, `read_customers` and `read_products`
     (products only group item codes by product; the store works without it).
   - Under protected customer data, turn on **name, email, phone and address**.
   - Release the version, then **install** the app on the store.
3. Copy the app's client id and secret into the server `.env` (the three lines above), then
   restart the API.
4. Run on the server:
   - `npm run shopify -- check`: sign-in, scopes, protected data, webhooks.
   - `npm run shopify -- connect`: adds the `ORDERS_CREATE` and `ORDERS_UPDATED` webhooks and
     starts the catch-up.
   - `npm run shopify -- sync`: only counts past orders.
   - `npm run shopify -- sync --apply`: brings them in.
   - `status` and `retry` show and re-run failed deliveries.
   - `npm run shopify -- products`: reads the store's products now and updates the catalog (also
     done at each catch-up).
5. Under **Products → Shopify items → By product**, set each product's warranty (all its sizes at
   once), or mark it **No warranty**. **Each code** still links codes one by one.

**A store in another organization (install link).** If your login can open the store's admin but
can't reach the store's Dev Dashboard organization, step 1 fails ("app may not be available for
this store"). Connect it by install link instead (`shopify.oauth.js`):

1. In an organization you can reach, create a new app (for example "VFI CRM Amore"). Use a new app:
   the distribution method can't be changed later.
2. In the app's version settings:
   - Scopes `read_orders`, `read_all_orders`, `read_customers`, and protected customer data as
     above.
   - App URL: `<CLIENT_URL>/api/v1/webhooks/shopify/install`.
   - Allowed redirection URL: `<CLIENT_URL>/api/v1/webhooks/shopify/callback`.
   - Release the version.
3. App **Settings → IP allowlist**: add the API server's public IP. Shopify requires it for custom
   apps installed outside their organization (from 2026-11-20).
4. Put the store, client id and secret in the server `.env` and restart, as in step 3 above.
5. App home → **Distribution → Select distribution method → Custom distribution**, enter the
   store's domain, **Generate link**. Open the link signed in to the store's admin and approve.
6. Shopify opens the App URL; the CRM sends the browser to the approval page and back to the
   callback, checks Shopify's signature (hex HMAC of the sorted query) and a one-time `state`,
   and swaps the code for an access token (1 hour) and a refresh token (`expiring=1`). Both are
   saved encrypted on the store's `ShopifyStoreState.oauth`; `shopify.client.js` renews the access
   token by itself (one renewal at a time, as each one rotates the refresh token). If Shopify
   refuses a renewal, the saved tokens are cleared and the link has to be opened again.
7. Then `check`, `connect` and `sync` as above. `check` says "install link" for such a store.

Custom distribution needs the partner account holder to pass Shopify's identity check first.

**Live orders only, with no app (store admin webhooks).** When neither of the above is possible
yet, a store admin can send orders straight to the CRM:

1. Store admin → **Settings → Notifications → Webhooks**: add **Order creation** and **Order
   update**, format JSON, URL `<CLIENT_URL>/api/v1/webhooks/shopify`, latest API version. Don't
   send a test notification (it would add a made-up order).
2. The same page shows the store's **Signing secret**. Put it in the server `.env` as that store's
   client secret (any valid client id), then restart. The webhook check is the same.
3. Limits: there is no API access, so no past orders, no catch-up and no `check`; the store shows
   as not connected on Integrations. "Create new secret" on that page stops the deliveries until
   the new secret is in the `.env`. To move to an app later, swap the app's secret in and connect
   as above.

### Customers from sales

When a lead is marked **Sale** (with what was sold, `docs/leads.md`), `linkSaleCustomer`
(`lead-sale.service.js`) finds the customer with the same phone number or creates one
(`source: 'lead'`, `customer_created` with `via: 'lead'`), fills in a missing email, city or pincode
and adds the brand, records a `lead_sale` event (products, quantities, prices, total) on their
timeline, and links the lead (`lead.customer`). A correction of the sale doesn't add a second event.
It never fails the sale: a problem here is only logged.

## API

All under `/api/v1`, all `no-store`.

| Method and path                                | Who                                 | What                                                                       |
| ---------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------- |
| `GET /service/config`                          | any Account management permission   | Lists (brands, categories, statuses, sources…) and limits                  |
| `GET /service/dealers?q=`                      | same                                | Shops for "bought from" (up to 20)                                         |
| `POST /service/files?kind=&name=`              | `customer.manage`, `service.work`, `service.manage` | Raw JPEG, WebP or PDF, 950 KB max, checked by its first bytes |
| `GET /service/files/:id`                       | uploader until attached, then whoever can read the record | The file                                         |
| `GET/PATCH /service/settings`                  | read: any Account management permission; save: `service.manage` | Service settings (save is audited) |
| `GET /service/counts`                          | any Account management permission   | Menu badges: my open tickets, new in my queue, overdue; item codes waiting (`customer.manage`) |
| `GET /service/people`                          | `service.manage`                    | People who can work tickets, with team and open count (for assigning)      |
| `GET /tickets?view=&q=&brand=&category=&status=&page=` | `service.work` or `service.manage` | Views mine, queue, pending (paused stages), overdue, open, closed, all, with counts per view; filter by stage |
| `POST /tickets`                                | same                                | Log (existing customer or a new one inline; assign me, queue, auto or a person) |
| `GET/PATCH /tickets/:id`                       | same, if they can see it            | Ticket with customer, timeline, files, other open tickets; edit the complaint, product (`item`), replacement and pick-up (`fulfilment`) and payment (only the fields sent change) |
| `POST /tickets/:id/take`                       | same                                | Take from the queue (409 `TICKET_TAKEN` if someone was faster)             |
| `POST /tickets/:id/assign`                     | `service.manage`                    | Give to someone, or back to the queue                                      |
| `POST /tickets/:id/notes`                      | same as view                        | A note, or a call with its outcome                                          |
| `POST /tickets/:id/visit`, `PATCH /tickets/:id/visit`, `POST /tickets/:id/visit/cancel` | `service.manage` | Send a field executive to the customer; move it; cancel it |
| `GET /service/field-people`                    | `service.manage`                    | Field executives a manager can send, with their open ticket visits         |
| `POST /tickets/:id/status`                     | assignee or manager                 | Move to another stage `{ status, note?, pickupPartner?, pickupDetails? }`; pick-up stages need a partner |
| `POST /tickets/:id/close`, `/reopen`           | assignee or manager                 | Close with resolution, note and customer message; reopen within the window |
| `POST /tickets/:id/attachments`                | same as view                        | Attach uploaded files                                                      |
| `POST /customer-emails/unsubscribe`            | public (token)                      | Turn a customer's service emails off (400 `INVALID_LINK` for a bad token)  |
| `GET /customers?q=&brand=&page=`               | `customer.view`                     | Search by code, name, phone, email or pincode                              |
| `GET /customers/lookup?phone=`                 | `customer.view`                     | One customer by phone (for forms)                                          |
| `POST /customers`, `PATCH /customers/:id`      | `customer.manage` or `service.work` | Add, edit. 409 `CUSTOMER_EXISTS` with the existing customer's id           |
| `GET /customers/:id`                           | `customer.view`                     | Customer with warranties                                                   |
| `POST /customers/:id/reveal`                   | `customer.view`                     | Full contact details (audited, daily limit)                                |
| `POST /customers/:id/email-preference`         | `customer.manage` or `service.work` | Service emails on or off                                                   |
| `GET /customers/:id/timeline`, `/:id/leads`    | `customer.view` (+ `lead.view` for leads, in the viewer's lead scope) | History; leads with the same phone |
| `GET /customers/imports`, `POST /customers/import` | `customer.manage`               | Unfinished batches; check or apply one chunk                               |
| `GET /customers/:id/orders`                    | `customer.view`                     | The customer's online orders with items and warranty codes                 |
| `GET /shopify/skus?state=&brand=&q=`           | `customer.view`                     | Item codes: waiting, linked, no_warranty (with counts)                     |
| `PATCH /shopify/skus/:id`                      | `customer.manage`                   | `{ productId }` or `{ noWarranty }`; re-applies its orders                 |
| `POST /shopify/skus/:id/product`               | `customer.manage`                   | Add a catalog product from the code and link it                            |
| `GET /shopify/groups?state=&brand=&q=`         | `customer.view`                     | Codes by product (all sizes in one row), counts, and `applying` (orders still being updated) |
| `POST /shopify/groups/resolve`                 | `customer.manage`                   | `{ brand, keys, action: product \| no_warranty \| undo_no_warranty, productId \| product }`; updates the orders in the background |
| `GET /shopify/orders/no-customer`, `POST /shopify/orders/:id/customer` | `customer.manage` | Orders without a usable phone; give one its customer         |
| `GET /integrations/shopify`                    | `integration.manage`                | Each store: connected, last webhook, last catch-up, failed deliveries, orders |
| `POST /webhooks/shopify`                       | Shopify (HMAC)                      | Order webhooks                                                             |
| `GET /products/:id`                            | `customer.view`                     | One product with its sizes (code, size, MRP, price)                        |
| `GET /webhooks/shopify/install`, `/callback`   | Shopify (signed query)              | Connecting a store by install link; the browser lands here                 |
| `GET /products`                                | `customer.view`                     | Catalog                                                                    |
| `POST /products`, `PATCH /products/:id`, `POST /products/import` | `customer.manage`  | Add, edit, import                                                          |
| `GET /warranties?state=&brand=&q=`             | `customer.view`                     | List with counts per tab (all, active, expiring, expired, void, replaced, cancelled) |
| `GET /warranties/check?brand=&serial=`         | `customer.view`                     | Is this serial free?                                                       |
| `POST /warranties`                             | `customer.manage` or `service.work` | Register (finds or adds the customer by phone)                             |
| `GET/PATCH /warranties/:id`                    | view / edit as above                | One warranty; edit details                                                 |
| `POST /warranties/:id/void`                    | `customer.manage` or `service.manage` | Misuse, with reasons. Audited                                            |
| `POST /warranties/:id/cancel`                  | `customer.manage`                   | Entered by mistake (frees the serial). Audited                             |

## Frontend

`frontend/src/pages/service/`, loaded as one lazy chunk (`routes.js`). Queries sit under the
`['service']` key. Pages:

- **Customers**: search first. Cards on phones, a table on desktop.
- **Customer**: contact card (masked, "Show contact details", tap to call), service emails switch,
  tabs Warranties (term bar with a today marker and the free-replacement part), Orders (online
  orders with payment, delivery and each item's warranty), History and Leads.
- **Warranties**: state tabs, a drawer with the term, details and actions (edit, void, cancel),
  and a Register dialog with a live serial check and an invoice upload.
- **Products**: catalog with add, edit and import, and a **Shopify items** tab: **By product**
  (one row per product with all its sizes; tick rows, Set warranty with a new or existing product,
  No warranty) or **Each code** (Link product / New product / No warranty), plus orders without a
  phone. The menu shows how many products wait.
- **Customer import**: the four steps above.
- **Tickets**: view tabs (Mine first for workers, All open for managers), search, brand and kind
  filters. Cards with a Take button on phones (and a fixed "New ticket" bar), a table on desktop.
- **New ticket**: the four steps above, then the big ticket number with "Log another".
- **Ticket** (`TicketPage.jsx`, `TicketSections.jsx`):
  - **Header:** number · brand · nature · ticket from, then the subject; the **stage menu**, the time
    chip, priority and who has it. Close is always shown when allowed.
  - **Progress strip** (New → In Progress → Assigned → Visited → Pick-up → Closed, with side stages
    as a tag).
  - **Main column:** cards for Complaint, Product, Replacement and pick-up, and Payment. Each has
    **Edit** to change it in place, an empty state, and folds on phones. Then the Timeline with the
    Note / Call composer.
  - **Side column:** Customer (with other open tickets), Assignment (with whom and since when, due,
    first response, logged), Inspection visit, Photos and files.
  - **Phones:** the main action sits in a bottom bar.
- The Customer page gets a **Tickets** tab, and its History links ticket numbers
  (`ServiceTimeline.jsx`, shared with the ticket page).
- **Leads**: the lead drawer shows a "Bought online" note when the phone has online orders.
- **Developer → Integrations** (Developer only): an "Online stores (Shopify)" card per store.
- **Email preferences** (`/email-preferences`, public): the customer's unsubscribe page.

Images are shrunk in the browser before upload (`lib/compressImage.js`, 1600 px, JPEG), PDFs must
be under 950 KB. All pages are checked at 390 px wide (no sideways scrolling).

## Tests

- `backend/tests/account-groundwork.test.js`: one-time grant (applied once, removed permission
  not re-added, name clash), Admin can assign Service Manager, counters, contact hashing, day
  maths, config access, file types and size, file access follows its record, shops.
- `backend/tests/customers.test.js`: encryption at rest, masked vs full, reveal limit shared with
  leads, one customer per phone, search, edit audit, field exec blocked, timeline, end-day
  maths, snapshot survives catalog edits, serial rules, inline customer, date checks, state
  counts, invoice file, import parsing, check / apply / repeat, blanks filled, row numbers,
  unknown product aliases, serial clash, product import.
- `backend/tests/tickets.test.js`: logging (known and new customer), queue and Take race, who sees
  what, auto-assign picks the fewest open, manager assign, menu counts, call log and first
  response, waiting stages pause and moving on moves the due time, pick-up stages need a partner,
  stages set by hand vs by actions, the Pending view and stage filter, product details required
  and checked, warranty prefill, editing item / fulfilment / payment, factories in settings,
  escalation fires once, nature change recalculates,
  close rules, customer emails only when allowed (never the internal note) and unsubscribe,
  reopen window and follow-up, settings audit, no contacts in staff emails.

- `backend/tests/shopify.test.js` (a fake Shopify and made-up shops and buyers): signature and
  unknown store refused, paid order makes customer + order + a warranty per unit, repeated
  deliveries, known customer only filled in, out-of-order updates, unpaid COD waits, cancel with a
  warranty in use, item codes (link, new product, no warranty), codes by product (names without
  sizes, a whole group to a new or existing product, ticked spelling variants, hand-made links
  kept, no warranty and undo, managers only), Shopify products (codes by SKU, typed sizes by name,
  typo and short form, unsure names kept apart, a draft and live copy as one row, no
  `read_products`; catalog products without a term, linked codes, a new order waits as
  `no_term`, setting the term registers them, a second read changes nothing, gift cards left
  out, no hand registration before the term, the row can still go to "No warranty", sizes with
  MRP and price, the MRP of the size bought on the warranty, unused drafts left out and removed,
  a product export file), orders without a phone, customer
  orders and lead note without contacts, sync counts then applies every page (throttle), webhooks
  put back, lease, store status.
- `backend/tests/shopify-install.test.js` (a fake Shopify): install link refused when unsigned, for
  an unknown store or too old; approval page with our scopes, callback and a hashed one-time state;
  callback needs the state once, asks for an expiring token, stores both tokens encrypted; API calls
  use the saved token; one renewal for two callers at once; a refused renewal clears the tokens.

## Coming next

1. **Claims and approvals**: raise from a warranty, inspection and assessment with photos,
   decision (replace, repair, pro-rata, reject) with a live preview. Every decision needs approval;
   goodwill needs a second, different approver; the requester never approves their own.
2. **Inspection visits** (optional): a claim sends a field executive to inspect.
3. **Reports**: tickets, claims and warranties, with CSV exports (no contact columns).

## Changes

- **2026-12-31**: Orders keep when they were delivered, for stores in `SHOPIFY_DELIVERY_STORES`.
- **2026-12-27**: A restart waits for ticket escalation in progress.
- **2026-12-15**: Customers, products, warranties and customer import. New permissions, Service
  Manager role (one-time grant), home page rule for service-only staff, shared helpers
  (`utils/contact.js`, `utils/days.js`, `system/counter.model.js`), service file uploads.
- **2026-12-15**: Tickets. Logging from a phone number, team queue with Take, auto-assign, SLA
  per kind with pause on hold, escalation job, close with a customer message, reopen window and
  follow-ups, Service settings, customer emails (off until switched on) with an unsubscribe page,
  ticket notifications and menu badges.
- **2026-12-15**: Shopify orders, live for every brand store: webhooks plus a catch-up through the
  Admin API, customer + order + a warranty per unit, Products → Shopify items, customer Orders tab,
  "Bought online" on leads, store status on Integrations, `npm run shopify`. Off until a store's
  settings are added.
- **2026-12-15**: Shopify items **by product**: every size of a product (and hand-typed custom
  sizes) in one row; set the warranty for a whole row or several ticked rows at once, with a new or
  existing product. Orders are updated in the background. The menu badge counts products, not codes.
- **2026-12-15**: Shopify stores in another organization connect by **install link** (custom
  distribution, authorization code grant with expiring tokens), for Amore.
- **2026-12-15**: Documented live orders through store admin webhooks (no app), used for Amore
  until the partner identity check is done.
- **2026-12-15**: Shopify items rows follow each store's **product list** (`read_products`): codes
  by SKU, typed custom sizes by name; `npm run shopify -- products`.
- **2026-12-15**: Shopify products are added to the **Catalog** without a warranty ("Warranty not
  set" filter); setting the term on the product registers its online orders. Catalog products may
  now have no term (`warrantyMonths: null`), and the order item state `no_term` is new.
- **2026-12-15**: Catalog products from Shopify carry their **sizes with MRP and price**; the
  warranty from an online order records the size's MRP. Unused draft and test products are left
  out. `npm run shopify -- import-products` reads a Shopify product export for a store without API
  access (Amore).
- **2026-12-15**: Tickets can send a field executive to the customer (**inspection visit**): the
  report (outcome, findings, photos) comes back to the ticket. See `docs/field-visits.md`.
- **2026-12-16**: New ticket says what is still missing next to **Log ticket** (phone, name, brand,
  what's wrong, a few words), instead of only greying the button out.
- **2026-12-16**: **Phone checks on New ticket.**
  - As it's typed: 10-digit mobiles start with 6–9; landlines need the area code with 0 or +91;
    +91, 0 and spaces/dashes are fine; letters can't be typed.
  - Lookup timing: the customer is looked up only once the number is valid; a failed lookup says
    so instead of offering "New customer".
  - Server: customer numbers (tickets, customers, lookups) also refuse Indian numbers starting with
    0 or 1, one digit ten times, or 1234567890 (`normalizeCustomerPhone`); leads keep the looser
    check.
- **2026-12-16**: **Tickets like the team's old system.**
  - 12 stages with a stage menu and progress strip. Packed Images Pending and Pending from customer
    pause the time to resolve. Pick-up stages need a pick-up partner. A visit moves the ticket to
    Assigned, and its report to Visited.
  - Ticket from (Customer, Dealer / Retailer / MBO, Distributor).
  - Product details: size, quantity, purchase and manufacture dates, invoice value, serial,
    dealer, factory.
  - Nature of complaint replaces the old kinds (Installation removed).
  - Replacement and pick-up (solution, partner, SO number, dispatch), and payment.
  - Factories in Service settings.
  - Redesigned ticket page and New ticket form.
  - Removed: on hold / resume (`waiting`, `waitingOn`).
- **2026-12-16**: **Phone checks** in the customer form, warranty registration, online-order buyer,
  shops, dealers, users, leads and care lines (shared `PhoneField`). Landlines whose area code
  starts with 1 (011, 0172) are accepted. Searchable people pickers for assigning tickets and
  sending visits.
- **2026-12-16**: New ticket no longer asks "Who handles it?" (only the service manager logs
  tickets for now); a ticket stays with whoever logs it.
- **2026-12-21**: Integrations moved from Users and roles to **Developer → Integrations**
  (`/developer/integrations`), Developer only: `integration.manage` is a developer permission now,
  so Super Admin no longer has it. Shopify installs return there; the old address redirects.
- **2026-12-21**: Sales Exec / Telecaller loses `customer.view`, `service.work` and `lead.create`
  (one-time grant with the new `remove`). A lead marked Sale makes the buyer a customer (or links the
  one with that number) with a `lead_sale` event on their timeline.
- **2026-12-26**: Shopify catch-up: one refused order no longer blocks the store's catch-up (it is set
  aside, shown and tried again); placeholder phones count as no phone, with the same rule as
  customers; an order whose warranties were interrupted is finished the next time it arrives.
- **2026-12-27**: Shopify: retrying set-aside orders on their own (outside a catch-up) no longer
  depends on the clock. It used to skip an order refused in the same millisecond, which made a test
  fail now and then (`retryFailedOrders` in `shopify.sync.js`). Catch-ups are unchanged.
- **2026-12-27**: Shopify checkouts for WhatsApp shopping reminders (`feature/whatsapp-commerce-automations`,
  off until `SHOPIFY_CHECKOUT_STORES` is set). `ShopifyProduct` also keeps each product's web address
  (`handle`) and its sizes' Shopify ids; `npm run shopify -- check` says whether checkouts are readable.
- **2026-12-28**: Orders keep who bought (`buyer`: a keyed hash of the buyer's own number, whether the
  customer's name is theirs, or why it isn't clear; no number or name), so a WhatsApp message about an order
  never goes to the receiver of a gift (`shopify/shopify.buyer.js`, `customer/order-phone.js`,
  `fix/order-confirmation-recipient`). Which customer an order belongs to is unchanged.
