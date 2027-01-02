# Leads: duplicates, returning customers and the fresh start

How the CRM handles the same person enquiring more than once, staff who leave, and the
**fresh start** that moves every lead to History for a clean start. The rest of the Leads tab (statuses,
follow-ups, transfers, distribution) is described in the code and in `docs/dashboard.md`.

Every source (Meta, Google, website, IVR, WhatsApp, added by hand) goes through one function,
`ingestLead()` in `backend/src/modules/lead/lead-intake.service.js`, so these rules apply to all of
them.

## The same person enquires again

A person is matched by **phone number + brand**. The phone number is compared by its hash
(`phoneHash`), and also against numbers merged in from other leads (`altPhones`, see Merge below).

1. **The same webhook twice** (a source resending the same lead) is ignored (`sourceRefs`).
2. **They already have an open lead for that brand**: the enquiry is added to it as a re-enquiry
   (the count goes up, the source and campaign are added to the timeline). No new lead.
   - **The owner is told** in the app and **by email**: "{name} enquired again". At most one notice
     per lead every **12 hours** (`reEnquiryNoticeAt`), so a person filling three forms in a row
     doesn't flood the inbox. WhatsApp messages inside an ongoing chat are not re-enquiries (see
     `docs/whatsapp.md`), so they don't send this.
   - **If the owner has left** (account switched off), the lead goes back to the queue and is shared
     out again. The timeline says "Back in the queue".
3. **Their last lead for that brand is closed** (Sale or Junk, any age): a new lead is made, linked to
   the old one (`previousLead`), and it goes **straight to the person who had the old one**, with an
   in-app notice and an **email** ("{name} is back"). This is called a **returning customer**.
   - Only if that person can still take it: their account is on, their role can view and update
     leads, and one of their teams sells that brand (or has no brand). Otherwise the lead goes to the rotation as
     usual.
   - A returning IVR caller **skips the IVR desk**: the lead goes to the owner, marked "Phoned in: a
     returning customer".
   - A lead that someone places by hand (Add lead with an owner, team or region chosen) keeps that
     placement. History imports are never given out this way.

### Same email, another phone number

When a new lead has no match by phone but has the **same email as an open lead of that brand**:

- It is marked as a **possible duplicate** (`duplicateOf`): a "Duplicate?" tag in the Leads list and
  "Possible duplicate" on the lead.
- It goes to **that lead's owner** (same rules as a returning customer), who gets a notice and an
  email ("Possible duplicate: {name}") and can merge the two.
- If that lead has no owner yet, the new lead goes to the rotation as usual.

### Same person, other brands

Leads for different brands stay separate (each brand has its own team). The lead shows a **Same
person** list: the person's other leads for any brand, found by phone or email, with brand, status,
owner and date. That way two callers from different brands know about each other. People can open the
leads they are allowed to see; for the rest they only see that the lead exists and who has it.

## Merge

On a lead, **Same person** shows **Merge into this lead** next to another open lead of the same brand
(found by phone or email). Needs `lead.update`, and both leads must be ones you can see.

- The other lead's timeline, notes, calls, WhatsApp chat, transfers, tickets and notifications move to
  this lead. Its enquiry count, IVR call count and unread WhatsApp messages are added up. Its phone
  number is kept as an extra number (`altPhones`), so a later enquiry from either number finds this
  lead. Empty fields here (email, city, pincode, interest…) are filled from the other lead.
- This lead keeps its owner and status. The other lead is then deleted. It can't be undone.
- Pending transfers of the other lead are cancelled.
- The timeline gets "Merged with another lead for {name}", and Activity logs get "Merged two leads".
- Refused: leads of different brands, a closed lead, or the same lead twice.

`POST /leads/:id/merge` with `{ otherId }` (`lead-merge.service.js`).

## One person, two brands

Everyone has one **main team** (`user.team`) and can also be in **other teams** (`user.otherTeams`), for
example one person for Durfi and Amore. Set it in Users → Edit → **Also takes leads for**, or in
Teams → **Add people** with **Keep their current team too**.

- **Distribution**: they take turns in each team, with a separate turn per team
  (`user.rotationPass` for the main one, `otherTeams.pass` for the others). Pausing stops all their
  teams, and the open-lead limit counts all their leads together.
- **My leads** shows their leads of every brand; filter by brand as usual. **Missed IVR** lists the
  missed calls of all their brands.
- **A lead belongs to its brand's team** (`placementFor` / `teamForBrand` in `user/user-teams.js`),
  however it reached them: distribution, by hand, a returning customer, a picked-up or answered call.
- **Transfers** work with teammates of any of their teams.
- **Managers** see them under each team, with only that team's leads. **Move leads** there moves only
  that team's leads (`teamId`).
- Other teams must be active sales teams (not the IVR desk), and **never widen what a role sees**: a
  Team Lead still sees their main team only. Taken out of the main team, the next other team becomes
  the main one. Joining the IVR desk clears them.
- Changing teams doesn't move leads someone already has.

## When someone leaves

When an account is **switched off** (Users → deactivate), all their **open** leads go back to the
queue straight away (team and region are kept) and are shared out again by distribution or the IVR
rotation. Their pending transfers are cancelled. Each lead's timeline says "Back in the queue", and
the Activity logs entry for the deactivation lists how many leads went back. Closed leads keep the
old owner's name, as a record.

## Fresh start

**Developer → Fresh start** (`lead.fresh_start`, the Developer role only) gives the CRM a clean start.
Pressing it:

- **Moves every lead to History** (`isHistory: true`, tagged `freshStartMovedAt`). History leads are
  out of every working list, queue, Distribution, the IVR desk and the dashboard, so they all start
  empty. They stay in the Leads → History view for managers and admins. Nothing is deleted.
- **A lead leaves History by itself** when the customer enquires or writes on WhatsApp again, or when
  someone gives it to a person (the normal History rules).
- Leads that were already History imports are left as they were (not tagged).

It also sets a start time. From then on:

- **Sales staff only see "fresh" leads**: a lead counts as fresh if, after the start time, it was
  received or enquired again (`lastEnquiryAt`), given to someone (`assignedAt`), handed over from the
  IVR desk (`handedOverAt`) or got a WhatsApp message (`whatsappAt`). So old customers who come back
  show up again, and a manager can bring an older lead back by assigning it.
- **Admin, Super Admin and Developer still see every lead**, through the role permission
  `lead.old.view` ("See leads from before the fresh start"). It can be given to other roles in Roles.
- **Distribution, the IVR desk, open-lead limits and follow-up reminders ignore older leads**, so
  people's old open leads don't count against their limit and aren't handed out again.
- **Undo** on the same page brings every lead it moved (and still in History) back to the working
  lists, clears the tags and shows every lead to everyone again. History imports stay in History.
- The page shows, before you press it, how many leads move to History (all, open, waiting for an
  owner, with how many people, and how many are already History imports) and how many staff are in
  the CRM right now. After, it shows how many moved, how many are still in History and how many came
  back. Pressing it tells every open
  screen to reload its leads (`leads_reset` on the notification stream).
- All of it goes through the central lead filters (`leadScopeFilter` and `leadAccessFilter` in
  `lead.access.js`), so the Leads tab, dashboard, teams, profile, Orbi, WhatsApp inbox, export and
  customers all follow it.
- Settings are in the `leadsettings` collection; each server process re-reads them every 30 seconds
  (`fresh-start.js`).
- **"Also send everyone the welcome email"** (ticked by default for people with `welcome.send`):
  starting also sends each active person their welcome email once (`docs/help.md`). The answer
  includes `welcome: { total }`.
- `GET / POST / DELETE /leads/fresh-start` (`POST` takes `{ sendWelcome? }`). Starting and undoing are in Activity logs ("Changed the
  leads fresh start"), with how many leads moved to History or came back.

## Orbi reassignment preview

People with lead view and assignment access can preview moving up to 100 open, non-history leads
received today (IST) from one active person to another eligible salesperson. Confirming uses the
existing assignment endpoint with the displayed lead IDs, `assigneeId`, `expectedOwnerId` and
`dayStart` (IST midnight as an ISO UTC timestamp). The preview expires at the next IST midnight.
The server checks scope, ownership and eligibility again at write time and reports skipped leads.
Only the selected leads change owner. Incoming routing stays unchanged and there is no automatic return.

## Sale details and My customers

- **Sale needs what was sold.** `LEAD_STATUS_INFO.sale.needsSale`: `POST /leads/:id/status` and
  `/calls` with `status: 'sale'` need `sale: { items: [{ productId?, name, size?, quantity, unitPrice }] }`
  (1–10 items, quantity 1–50, price up to ₹1 crore, `SALE_LIMITS`), else 400
  `SALE_DETAILS_REQUIRED`. `resolveSale` (`lead-sale.service.js`) uses the catalogue name for a
  chosen product (`PRODUCT_NOT_FOUND` if it is gone) and works out the total. Saved on the lead as
  `sale { items, total, at, by }`; the `status_changed` activity carries the items and total.
- **Corrections:** choosing Sale again with other details corrects it (`saleCorrected` in the
  activity; the sale date stays). The owner can do this for `SALE_CORRECTION_HOURS` (24) after the
  sale, or any time if no details were recorded yet (older sales); after that only people with
  `lead.assign` (`SALE_LOCKED`). Reopening a sold lead clears `sale`.
- **The buyer becomes a customer** (`linkSaleCustomer`, see `docs/account-management.md`);
  `lead.customer` links them.
- **The form** (`LeadProgress.jsx`, `SaleItemsField.jsx`, `saleFormat.js`): product from the brand's
  catalogue (`GET /leads/sale-products?brand=`, up to 400, with sizes and prices; a size fills in its
  price) or "Not in the list: type the name", size, quantity, price each, live total. The lead panel
  shows "Sold for ₹…" with the items and **Correct** / **Add details**.
- **My customers** (`/my-customers`, `MyCustomersPage.jsx`, `lead.view`, leads people only):
  `GET /leads/sales?search&from&to&ownerId&page&limit` lists sale leads in the person's lead scope
  (own for a sales executive, team or region for managers, the fresh-start rules included), newest
  sale first, with totals (`count`, `amount`, `pieces`, `withoutDetails` for older sales without
  products). Managers see "Customers & sales" with a Sold by column. A row opens the lead in place.
- **Sales Exec role** (since 2026-12-21): no `lead.create` (no Add lead), `customer.view` or
  `service.work` (no Tickets, Customers or Warranties); see `docs/account-management.md`.

## Sales Team Lead (all teams)

A role for someone who leads every sales team and also sells (`sales-team-lead`, created once by
`grant-2026-12-sales-team-lead`): scope `all`, `lead.view`, `lead.update`, `lead.assign`,
`lead.transfer`, `lead.phone.reveal`, `report.view`, `user.view`. With scope `all` they get the
**All teams** tab and the teams / people list under Leads (`useShowLeadTeams`); because they stay in
their own brand team they also get **My leads** (a tab on the Leads page and the first row under Leads in the menu) and stay in that team's lead rotation (a lead worker has
`lead.view` + `lead.update`). No Add lead, export, delete, distribution settings or user management.
An Admin can give the role (it holds nothing Admin lacks).

## Calling customers

Calling from the CRM through MyOperator (the Call button, the call bar, outgoing calls on the lead)
is described in `docs/calls.md`. Logging a call (Log call, call count, 6 calls → Junk) is unchanged.

## Changes

- **2027-01-02**: Calls with the AI on a lead, and callers the AI answered in Missed IVR
  (`docs/ai-calls.md`). Off until set up.
- **2027-01-01**: One person can take the leads of two or more brands: other teams besides the main
  one (see "One person, two brands").
- **2026-12-28**: Website forms whose phone field is labelled only "Contact" (Durfi's custom mattress
  page, Simmons contact and enquiry pages) become leads. They were kept in the queue as failed with
  "Phone is required". Counts only when the field holds a phone number.
  A website enquiry processed later (tried again) keeps the date it was sent.
- **2026-12-27**: A restart waits for lead distribution, IVR assignment, transfer expiry, notices and
  follow-up emails in progress; see "What happens during a restart" in `deploy/README.md`.
- **2026-12-22**: New lead status **Contacted** ("Spoke to the customer"), in place of
  **Interested**. Interested is retired, not deleted: it's no longer offered in Change status,
  the status filters or the pipeline charts, and the API refuses it as a new status. Its label
  stays so any old record still reads. No live lead or history entry used it.
- **2026-12-22**: The "Mine" tab is now called **My leads**. Managers who also work leads in a team
  (the Sales Team Lead) get a **My leads** row at the top of the Leads menu, above All teams.
- **2026-12-22**: The fresh start also marks every older notification as read and clears the
  WhatsApp unread count on the leads it moves to History; the WhatsApp menu badge leaves out
  History leads. (Staff saw 144 unread notifications and 176 unread chats they couldn't open.)
- **2026-12-21**: First version of this doc. Returning customers (after Sale or Junk) go back to
  their old owner with an email; owners get an email for repeat enquiries (at most one per lead per
  12 hours); same-email leads are flagged and sent to the owner; Same person list and Merge on the
  lead; open leads of a deactivated account go back to the queue; Developer → Fresh start.
- **2026-12-21**: Fresh start can send everyone the welcome email (checkbox, `sendWelcome`).
- **2026-12-21**: Fresh start moves every lead to History (Undo moves them back), so every list,
  queue and the dashboard start empty.
- **2026-12-21**: Orbi can preview moving today's open leads from one person to another; a click
  confirms it through the normal assign endpoint (see "Orbi reassignment preview").
- **2026-12-21**: Marking a lead Sale asks for the products, quantities and prices (total worked
  out), the buyer becomes a customer, and **My customers** lists sales in scope with totals. Sales
  Execs can no longer add leads by hand.
- **2026-12-21**: New role **Sales Team Lead (all teams)**: all teams' leads team-wise and
  person-wise, assign and transfer, plus their own leads (Mine) and their team's rotation.
- **2026-12-22**: Leads can be called from the CRM through MyOperator (`docs/calls.md`); the lead's
  Calls list shows calls out as well as calls in, and Log call opens filled in when a call ends.
