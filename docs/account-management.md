# Account management module

After-sales work in the CRM: customers, the product catalog, warranties and the customer import.
Tickets, warranty claims, approvals and service reports are being built on top of these, in that
order (see "Coming next"). Read this before changing anything under `backend/src/modules/customer/`,
`backend/src/modules/service/` or `frontend/src/pages/service/`, and update it in the same change.

## Who uses it

| Permission               | Who                                   | What they can do                                                                                   |
| ------------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `customer.view`          | Sales Exec / Telecaller, Service Manager, Admin | Customers, warranties and products. Phone, email and address are masked.            |
| `customer.manage`        | Service Manager, Admin                | Add and edit products, import customers and products, cancel a warranty entered by mistake.        |
| `customer.contact.view`  | Service Manager, Admin                | See phone, email and address in full without "Show contact details".                               |
| `service.work`           | Sales Exec / Telecaller, Service Manager, Admin | Add and edit customers, register and edit warranties. (Tickets and claims later.)   |
| `service.manage`         | Service Manager, Admin                | Make a warranty void (misuse). (Assigning, service settings later.)                                |
| `claim.approve`          | Service Manager, Admin                | Level-1 claim approvals (stage 3).                                                                 |
| `claim.approve.goodwill` | Admin                                 | Level-2 approvals for goodwill decisions (stage 3).                                                |
| `report.export`          | Service Manager, Admin                | Report CSV downloads (stage 4).                                                                    |

Super Admin has every permission. Customers have **no scope**: everyone with `customer.view` sees
every customer, with contacts masked. The menu section is "Account management" (Customers,
Warranties, and Products for `customer.manage` / `service.manage`).

### Roles: the one-time grant

Existing roles don't pick up new permissions by themselves. `ROLE_GRANTS` in `role.defaults.js`
lists one-time grants. `ensureDefaultRoles()` runs each through `runOnce(key)`
(`modules/system/migration.model.js`, a `Migration` record per key), so a grant is applied once
ever. A permission an admin later removes is **not** added back. The first grant
(`grant-2026-12-account-management`) adds all 8 permissions to Admin, `customer.view` +
`service.work` to Sales Exec / Telecaller, and creates the **Service Manager** role (scope `all`,
everything except goodwill approval, plus `report.view`) unless a role with that name exists.
Admin needs all 8, or it couldn't assign Service Manager (`canGrantRole`).

### Home page

`frontend/src/auth/home.js`: lead workers (lead permissions, the IVR desk, or `report.view` with no
service permission) start on the Dashboard. Others start on My day, Visits or Customers. The menu
hides Dashboard (`leadsOnly`) for people who aren't lead workers.

## Data (MongoDB collections)

| Model            | File                                | What it is                                                                                                  |
| ---------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `Customer`       | `customer/customer.model.js`        | `code` C-000001, name + `nameKeys`, phone (required), second phone, email, address, city / state / pincode, `brands`, `emailUpdates`, `source` (import, manual, ticket, warranty, lead). |
| `Product`        | `customer/product.model.js`         | The catalog: brand, code (SKU, unique per brand), name, category, size, `warrantyMonths` (1 to 360), `fullCoverMonths` (free-replacement part, defaults to the whole term), MRP, `aliases` (names learned from imports). |
| `Warranty`       | `customer/warranty.model.js`        | `code` W-000001. One product bought by one customer: `productSnapshot`, serial, invoice, `purchaseDay`, `startDay`, `endDay`, `fullCoverEndDay`, dealer or `purchasedFrom`, price, invoice file, `status`. |
| `CustomerImport` | `customer/customer-import.model.js` | One import batch: file name, rows, `nextRow` (to carry on after a stop), totals.                             |
| `ServiceEvent`   | `service/service-event.model.js`    | The customer timeline ("History"): created, warranty registered, edited, voided, contact viewed, and later ticket and claim events. |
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

## API

All under `/api/v1`, all `no-store`.

| Method and path                                | Who                                 | What                                                                       |
| ---------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------- |
| `GET /service/config`                          | any Account management permission   | Lists (brands, categories, statuses, sources…) and limits                  |
| `GET /service/dealers?q=`                      | same                                | Shops for "bought from" (up to 20)                                         |
| `POST /service/files?kind=&name=`              | `customer.manage`, `service.work`, `service.manage` | Raw JPEG, WebP or PDF, 950 KB max, checked by its first bytes |
| `GET /service/files/:id`                       | uploader until attached, then whoever can read the record | The file                                         |
| `GET /customers?q=&brand=&page=`               | `customer.view`                     | Search by code, name, phone, email or pincode                              |
| `GET /customers/lookup?phone=`                 | `customer.view`                     | One customer by phone (for forms)                                          |
| `POST /customers`, `PATCH /customers/:id`      | `customer.manage` or `service.work` | Add, edit. 409 `CUSTOMER_EXISTS` with the existing customer's id           |
| `GET /customers/:id`                           | `customer.view`                     | Customer with warranties                                                   |
| `POST /customers/:id/reveal`                   | `customer.view`                     | Full contact details (audited, daily limit)                                |
| `POST /customers/:id/email-preference`         | `customer.manage` or `service.work` | Service emails on or off                                                   |
| `GET /customers/:id/timeline`, `/:id/leads`    | `customer.view` (+ `lead.view` for leads, in the viewer's lead scope) | History; leads with the same phone |
| `GET /customers/imports`, `POST /customers/import` | `customer.manage`               | Unfinished batches; check or apply one chunk                               |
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
  tabs Warranties (term bar with a today marker and the free-replacement part), History and
  Leads.
- **Warranties**: state tabs, a drawer with the term, details and actions (edit, void, cancel),
  and a Register dialog with a live serial check and an invoice upload.
- **Products**: catalog with add, edit and import.
- **Customer import**: the four steps above.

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

## Coming next

1. **Tickets**: log from a phone number, team queue with Take, SLA per category with pause while
   waiting, escalation job, close with a separate message for the customer, reopen within 7 days,
   customer emails (off until switched on in settings).
2. **Claims and approvals**: raise from a warranty, inspection and assessment with photos,
   decision (replace, repair, pro-rata, reject) with a live preview. Every decision needs approval;
   goodwill needs a second, different approver; the requester never approves their own.
3. **Inspection visits** (optional): a claim sends a field executive to inspect.
4. **Reports**: tickets, claims and warranties, with CSV exports (no contact columns).

## Changes

- **2026-12-15**: Customers, products, warranties and customer import. New permissions, Service
  Manager role (one-time grant), home page rule for service-only staff, shared helpers
  (`utils/contact.js`, `utils/days.js`, `system/counter.model.js`), service file uploads.
