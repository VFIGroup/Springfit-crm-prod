# Field visits module

How field sales visits work in the CRM: dealers (shops), beat plans, travel plans, the field app
(My day), check-ins and the manager screens. Read this before changing anything under
`backend/src/modules/visit/` or `frontend/src/pages/visits/`, and update it in the same change.

## Who uses it

| Permission     | Who                                    | What they can do                                                                                     |
| -------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `visit.field`  | Field Sales Executive role             | My day: start/end the day, check in with a photo, feedback, check out. Add a shop where they stand. |
| `visit.view`   | Managers                               | Visits page, team map, dealers, beat plans, all within their scope.                                 |
| `visit.manage` | Managers who plan                      | Schedule visits, approve beat plans, add/edit/import dealers, upload travel plans.                  |

Super Admin has every permission. Scope works like leads: `own` (only themselves), `team`,
`region` or `all`. Visits, beat plans and travel plans carry `assignedTo`, `team` and `region`
copied from the executive. Dealers list several executives in `assignedTo` (an array), and
"own" means "I am one of them" (`dealerInScope`, `dealerScopeFilter` in `visit.helpers.js`).

## Data (MongoDB collections)

| Model           | File                     | What it is                                                                                                  |
| --------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `Dealer`        | `dealer.model.js`        | A shop. `type` partner / exclusive, `status` active / prospect ("New shop") / inactive, GeoJSON `location`, `aliases`. |
| `Visit`         | `visit.model.js`         | One visit to one shop on one day (`plannedDate` "YYYY-MM-DD", IST). planned → in_progress → completed; or missed / cancelled. The shop is a `dealer`, or a `store` that isn't a dealer yet (see below). |
| `WorkDay`       | `visit.model.js`         | An executive's working day (Start day → End day) with distance travelled.                                    |
| `LocationPing`  | `visit.model.js`         | GPS points while a day is running. Deleted after `LOCATION_KEEP_DAYS` (90).                                  |
| `VisitPhoto`    | `visit.model.js`         | Check-in and new-shop photos (file in disk/S3 storage; links are short-lived, after a scope check).         |
| `BeatPlan`      | `beat-plan.model.js`     | A weekly route (stops per weekday). draft → pending → active (or rejected); a new version supersedes.        |
| `TravelPlan`    | `travel-plan.model.js`   | One uploaded Excel travel plan for one executive; its visits point back to it (`Visit.travelPlan`).          |
| `VisitSettings` | `visit-settings.model.js`| Check-in radius (200 m) and "short visit" minutes (5).                                                     |
| `VisitCounter`  | `dealer.model.js`        | Sequences; `dealer` gives dealer codes `D-0001`, `D-0002`…                                                  |

### Visit sources and order

`Visit.source` says where a visit came from (`VISIT_SOURCES` in `constants/visits.js`):

- `plan`: made by an active beat plan (`generatePlanVisits`, for `PLAN_DAYS_AHEAD` = 7 days).
  A unique index stops one plan creating the same shop/day twice.
- `manual`: added by hand (Schedule visit dialog, or an executive adding a shop to today).
- `travel_plan`: from an uploaded Excel travel plan (see below).

`Visit.order` sorts a day: beat plan stops are 0, 1, 2…, travel plan stops 500 + their column
position, manual additions 1000.

### Days and times

All "days" are IST calendar days as strings (`istDay()`, `addDays()` in `visit.helpers.js`).
Never store or compare visit days as Date objects. Visits can be scheduled from today up to
`SCHEDULE_AHEAD_DAYS` (90) ahead.

## Background jobs (`visit-jobs.js`)

Started from `server.js`, run every 10 minutes, safe to repeat:

- beat plans → planned visits for the next 7 days;
- planned visits whose day has passed → `missed`;
- visits still "at the shop" after midnight → closed automatically (`checkOut.auto`);
- working days never ended → ended at the last GPS point.

## Emails to field executives

Field staff live on their phones and email, so schedules reach them there too. Shop names, places
and purposes only: dealer phone numbers and contacts stay in the CRM. Addresses that can't
receive mail (`.local`, `.test`…) are skipped (`canReceiveEmail`).

- **When a manager changes their visits**, the in-app notification also goes by email
  (`notification/notification.email.js`): a visit added for them, moved to another day, cancelled,
  a travel plan withdrawn, a beat plan approved or sent back. Nothing is sent when people change
  their own visits.
- **A travel plan** email lists every scheduled visit, day by day in route order, with "New store"
  tags. The schedule code passes the list as `notify(..., { email: scheduleEmail(rows) })`; that
  `email` part is used for the email only and never stored with the notification.
- **The morning list** (`visit-emails.js`): at 8 am IST everyone with planned visits today gets
  "You have 5 visits today" with their shops in order. Once a day (`claimDailyJob`), from 8 to
  11 am, so a restart sends it late rather than twice. Production only: a local copy shares the
  database and would email real people.
- Template: `visitScheduleTemplate` in `services/email/email.templates.js` (one column per shop so
  names fit on a phone; tag, place and purpose on the line under the name).

## Check-in rules

- A live photo is required. The server records GPS position, accuracy and the phone's clock.
- Further than the check-in radius from the shop's saved location → `checkIn.far` (flagged to
  managers, not blocked).
- A shop with no saved location gets the check-in position (`setShopLocation`), unless the GPS
  reading is worse than `MAX_USABLE_ACCURACY_M` (150 m). This is how new shops get their pin.
- A shop with only a rough spot from its address (`locationSource: 'address'`, see below) counts as
  having no location here: no distance, never `far`, and the check-in position replaces the spot.
- Only today's visits can be checked into; one open visit at a time.
- A visit to a new store (not a dealer) has nothing to measure against: no distance, no `far`,
  and no pin is saved anywhere. The photo is still required.

### New stores (visits to shops that aren't dealers)

Executives also visit stores that aren't our dealers, to pitch them. Such a visit has
`dealer: null` and `store: { name, city, state, key }`: the name exactly as written in the
travel plan, and `key` = `"NAME|CITY"` for spotting the same store again. A visit must have one
or the other (validation hook in `visit.model.js`). Nothing is added to Dealers; if the store
joins, it's added as a dealer the normal way (Dealers page, or "Add a shop" in My day), and later
plans match that dealer by name.

The API sends a store in the visit's `dealer` field with `id: null`, `code: ''`, no contact or
pin, and `newStore: true`, so screens that show `visit.dealer.name` work unchanged. Screens show a
"New store" tag (`NewStoreTag` in `VisitBits.jsx`) and hide the purpose "New shop" next to it
(`showPurpose`). Anything that links to a dealer (`visit.dealer.id`) must check for `null`.
Duplicates (same person, same day) compare `store.key`; check-out doesn't touch Dealers.

## Travel plans (bulk scheduling from Excel)

Field managers email a monthly Excel plan per executive. A manager (`visit.manage`) uploads
them on **Visits → Upload travel plans** (`/visits/travel-plans`), reviews, and schedules all
the visits at once.

### The sheet format

```
TOUR PLAN FOR THE MONTH OF DECEMBER 2026
S.NO | EMPLOYEE NAME | BASE LOCATION | STATE | VISIT MONTH | VISIT DATE | VISIT CITY |
     NAME OF STORE 1 | NEW/ROUTINE VISIT | … | NAME OF STORE 6 | NEW/ROUTINE VISIT | TOTAL STORE VISIT
1    | ARUN KM       | BANGALORE     | KARNATAKA | DECEMBER | 01.12.2026 | BANGALORE |
     LOTUS FURNITURE | NEW | MAPLE DECOR | ROUTINE | …
```

Columns are found by their **headings** (`columnRole` / `findColumns` in
`travel-plan.parse.js`), in the first 15 rows, so the order and the number of store columns can
change. The header row needs a date column and at least one store column.

- Store columns: headings with STORE, SHOP, DEALER, OUTLET, PARTY, COUNTER, RETAILER or CUSTOMER.
  A NEW/ROUTINE (or VISIT TYPE / PURPOSE) column right after a store column is its flag.
- TOTAL…, S.NO, CODE and BASE LOCATION / HQ columns are ignored. VISIT CITY (or CITY, PLACE,
  AREA, ROUTE…) is the city; STATE, MONTH and EMPLOYEE / EXECUTIVE / NAME are read too.
- A blank employee cell takes the name above (merged cells). Without an employee column, the
  sheet's name is used ("arun k m"), unless it is a generic name like "Sheet1".
- One file can hold several sheets; one sheet can hold several employees. Each (sheet, employee)
  becomes one plan. `.xlsx` and `.csv` are read; old `.xls` files must be saved as `.xlsx`.

Dates (`parseDay`), always day-first (Indian style): `01.12.2026`, `1/12/26`, `2026-12-01`,
`1 Dec 2026`, `Dec 1`, `1st Dec`, `Mon 1 Dec`, an Excel date number (`46357`), or just `5` with the month
taken from the title or the month column. Weekday words are ignored.

Not shops (skipped, shown struck through): `NEW DEALER SEARCH`, `MONTH END CLOSING`, meetings,
training, leave, `SUNDAY`, a lone `NEW`/`ROUTINE`, and similar (`NOT_A_SHOP`). A day whose city
is `SUNDAY`, `HOLIDAY`, `LEAVE` or `WEEK OFF` is a day off. Text in brackets is taken off the
name and kept as the visit note: `A K TRADERS [DISTRIBUTOR PLACE]` → shop "A K TRADERS",
note "Distributor place". A flag containing NEW → purpose `new_shop`, otherwise `routine`.

### How it works

1. **Browser** (`frontend/src/lib/spreadsheet.js`) unzips the .xlsx with the browser's
   `DecompressionStream` and reads the XML with `DOMParser`. No spreadsheet library. It sends
   plain rows of text, keeping Excel row positions. Date cells arrive as serial numbers.
2. **Check** `POST /visits/travel-plans/check` (`checkTravelPlans`): reads the plans, matches the
   executive and every shop name, and returns days, stops and shops. **Saves nothing.**
3. **Review page**: the manager fixes the executive if needed. Every shop defaults to the name as
   written (or its matched dealer); names that only look like a dealer can be linked to it with
   one click, but nothing has to be picked. Counting rules live in
   `frontend/src/pages/visits/travelPlanLogic.js` (`initialDecision`).
4. **Schedule** `POST /visits/travel-plans` (`scheduleTravelPlans`): creates the visits (to
   dealers, or to new stores by the name written that day) and one `TravelPlan` record per
   executive, notifies each executive, and remembers the dealer picks. **No dealers are added.**
5. **Withdraw** `POST /visits/travel-plans/:id/withdraw`: cancels that upload's visits that are
   still planned for today or later. Done and missed visits stay.
   `GET /visits/travel-plans` lists the latest 50 uploads with live visit counts.

### Matching

**Executive** (`matchPerson`): field executives in the manager's scope. Same name ignoring
spaces and case ("ARUN K M" = "Arun KM") matches; otherwise close names are offered as
guesses and the manager picks. People outside the manager's scope are never matched.

**Shop** (`matchShop`, `nameScore`): every shop name is compared with the dealers in scope.

- Names are tidied: uppercase, accents off, punctuation off, single letters joined
  (`A K TRADERS` → `AK TRADERS`). Cities use one spelling (`BANGALORE` → `BENGALURU`,
  `MYSORE` → `MYSURU`… see `CITY_ALIASES`).
- Words allow a slip or a cut-off ending (`VELVIT`≈`VELVET`, `INTERIO`≈`INTERIOR`,
  `HOMES`≈`HOME`). Common words (furniture, home, enterprises, sri…) count for little.
- Scores: same name = 1; one name wholly inside the other ("BANSAL FURNITURE" in "Bansal
  furniture rajajinagar") ≈ 0.9; nothing telling in common ≤ 0.4. A leftover word that is the dealer's area
  adds 0.05 (to pick the right branch).
- **matched** (used without asking): a dealer in the same city with score ≥ 0.85 and 0.1 ahead
  of the next one; or the only same-city dealer with exactly that name; or a dealer this name
  was picked for before (`Dealer.aliases`).
- **choose** ("Look like a dealer"): a same-city dealer scoring ≥ 0.6, or a dealer in another
  city with the same name (≥ 0.95), or two dealers with the same name. Visited as a new store
  by the name written in the sheet unless the manager links one of the suggested dealers (the
  user asked on 2026-12-14 not to be made to pick).
- **new** ("New store", not a dealer): anything else. Its visits are store visits (see "New
  stores" above). In the page, "Not a dealer" is the choice for this; the body sends
  `shops[key] = { store: { name, city, state } }` and each visit's own written `name`.
- New names that are the same shop spelled two ways in one city (score ≥ 0.95, e.g. `ORCHID
  FURNISHING` / `ORCHID FURNISHINGS`) become one shop ("also written …").
- A dealer code typed as the name (`D-0042`) matches that dealer.

**Remembered picks**: when visits are scheduled, every existing dealer used stores the plan's
`"NAME|CITY"` key in `Dealer.aliases` (latest 30). Next month the same name matches on its own.
A wrong pick is fixed by picking the right shop next time (two remembered dealers → it asks
again). An unclear name (**choose**) that was already scheduled as a new store (a store visit
with that key exists in scope) comes back as **new**: the manager already said it isn't a dealer.

### Safety rules (checked again on schedule; never trust the page)

- Executives and dealers must be in the actor's scope (400 `ASSIGNEE_OUT_OF_SCOPE`, 404).
- Every shop used needs a decision (400 `SHOP_NOT_CHOSEN`).
- Past days, days beyond 90 days, inactive dealers, and a visit the person already has (same
  dealer or same store key, same day, not cancelled) are skipped and counted. Uploading the same
  plan twice adds nothing.
- Limits (`TRAVEL_PLAN_LIMITS`): 20 files, 30 sheets per file, 500 rows, 60 columns, 50 plans,
  400 visits per person, 3000 per upload. Express accepts 3 MB for `/visits/travel-plans`
  (`LARGER_JSON_BODIES` in `app.js`), but the proxy in front of it stops bodies over 1 MB, so the
  page refuses to send more than about 900 KB ("upload fewer files"). A monthly plan is ~10 KB.
- Shop keys are `NAME|CITY` with only A–Z, 0–9 and spaces, because the body sanitizer drops
  object keys containing `.` or starting with `$`.

## Updating dealers from the store lists (Springfit, Serta, Simmons)

The brands keep their offline stores in Google Business Profile sheets. `dealer-sheet-sync.js`
brings the dealers in line with a sheet; the tool is `npm run dealer-sheets` (counts first, saves
only with `--apply`). Fields added to `Dealer`: `storeKind` (MBO, Lounge, Studio, Distributor, My
Sleep Store, Foam Dealer), `sheetCodes` (the store code each brand's list gives the shop) and
`sheetSyncedAt`.

- **Finding the shop:** by the store code saved on an earlier run, else by name and city with the
  same matcher the travel plans use (`matchShop`). A close name is a **check** row: a person decides
  (`{ "<sheet row>": "D-0042" | "new" | "skip" }`); until then it is left alone. The same distinctive
  name (two or more telling words) in another city is taken as the same shop, with a note, because
  the sheets sometimes name an area where the CRM has the city.
- **What the sheet sets:** address, pincode, city (not when it is only "Bangalore" vs "Bengaluru"),
  state, store kind, the brand (added to `brands`), `Exclusive partner` (green row, or category
  Exclusive; never downgraded) and `Inactive` (red row; never deleted: it may come back). A phone is
  only filled in when the CRM has none; a different one is reported and the CRM's kept.
- **What stays:** executives, visits, map location, notes, aliases, and the area the field team set.
- **New shops** are added unassigned (no team), with the next `D-xxxx` code, brand set, status
  Inactive if red.
- **Cleaning:** Serta's city column often holds a street, so its city comes from the Google name
  ("Serta Mattress Store | Locality, City"); a Simmons shop name is the part after " - "; "560085.0"
  becomes 560085; a store code on several shops (Simmons' "SIMMONS") and a phone on three or more
  rows (the company's) are ignored; offices and warehouses are skipped; a row repeated in the sheet is
  ignored.
- **Unclear rows** (`--resolve-checks`): a same-city name that is close (0.8+) is linked; anything
  else is added as a new shop. Then a second pass links a row that would be added as new to a shop no
  row claimed when the name is the same and has a telling word (not just "The Furnishing Store"), the
  states don't disagree, and only one row fits: the sheet writes "Rajahmundry" where the CRM had
  "Rajamahendravaram". Such rows say "Linked by name" in the report, and the city is updated.
- **Shops on no list** (`--retire-missing`, run after all three brands): shops no sync touched
  (`sheetSyncedAt` empty) become Inactive with a note. Nothing is deleted; executives, visits and
  locations stay, and setting a shop Active again brings it back.
- **Order:** Springfit first, then Serta and Simmons, so a shop on two lists is found, not added twice.
- New shops have no map location (the lists have only addresses). `npm run dealer-locations` gives
  them a rough spot (next section). When the sheet changes a shop's PIN code, address or city, a
  rough spot is dropped so the next run places it again. A real location always stays.
- **The AI** (`find_stores`) searches these dealers: by pincode (now filled), then city; Exclusive
  partners first; it shows the shop kind.
- Keep the sheet exports out of the repository: they hold dealer phone numbers.

## Shops placed from their address (`dealer-locations.js`)

Shops with no map location are put on the map from their PIN code, using OpenStreetMap's free place
search (Nominatim). It runs as a command, never by itself:

    npm run dealer-locations                  # how many shops would be placed (no look-ups)
    npm run dealer-locations -- --apply       # place them, about one shop a second
    npm run dealer-locations -- --apply --limit 20

- **Where the spot is:** the centre of the shop's PIN code area, or its locality (the shop's area)
  when OpenStreetMap knows it within 5 km of the PIN code. Usually 1 to 3 km from the real shop.
  OpenStreetMap does not know most Indian street addresses, so street addresses are not tried.
  Shops without a 6-digit PIN code, or whose PIN code it doesn't know, stay "Not on map".
- **Saved as** `locationSource: 'address'`; the API adds `locationApprox: true` to the dealer.
- **What a rough spot is used for:** the dealer map, the Team map, beat plan ordering and
  "away" distances (shown as "≈ 2.1 km"). **Not** for the check-in distance (see Check-in rules) or
  turn-by-turn directions: "Find on Google Maps" searches the shop's name and address instead.
- **What is sent:** only the area, city, state and PIN code. Never the name, phone or street.
  Requests go one a second, with a generic User-Agent, as Nominatim asks. A refused request stops
  the run; what was placed stays, and running again carries on.
- A real location (check-in, set in the office, added in the field, import) is never touched.
- **Screens:** a shop with no location at all shows **"Not on map"** in the Dealers list (this is not
  about the PIN code), and the filter is **"Not on map yet"**. The dealer drawer says when the spot is
  only rough.

## Ticket visits (inspections at a customer's home)

The service team sends a field executive to a customer to check a ticket's issue (the code is
`backend/src/modules/service/ticket-visit.service.js`).

- **The visit:** a `Visit` with `kind: 'ticket'`, `ticket` and `customer` (no dealer or store),
  `source: 'ticket'`, order 2000 (after the day's shops). It goes through the usual check-in: live
  photo and GPS, but with no distance rule (homes have no saved pin). Instead of dealer feedback,
  the executive fills `inspection`:
  - an **outcome**: Issue confirmed, No issue found, Customer not available, or Other;
  - **findings** (autosaved);
  - **photos**, saved as `ServiceFile`s attached to the **ticket**.
  Finishing (check-out) needs an outcome and findings, and a photo when the issue is confirmed.
- **Who:**
  - Service managers send, move or cancel the visit from the ticket (ticket action `inspect`).
    Only one open visit per ticket.
  - The executive works only their own ticket visits, through `/visits`, and still has no access
    to `/tickets`.
  - Shop routes (`/visits/:id/cancel`, `/reschedule`) refuse ticket visits with 409
    `TICKET_VISIT`.
- **Contacts:** the customer's address is shown on the visit while it is planned or under way, so
  the executive can find the home. The phone comes from **Call customer**, which is audited
  (`customer.contact_reveal` plus a `contact_revealed` event on the ticket). Lists, the team map,
  emails and notifications carry only the ticket number and the customer's name and city.
- **Updates:**
  - the ticket's timeline gets `visit_scheduled`, `visit_changed`, `visit_cancelled`,
    `visit_checked_in`, `visit_reported` and `visit_missed`;
  - the executive gets `ticket_visit_assigned` and `ticket_visit_changed` (by email too), and
    `ticket_visit_update` (in the app) for every note or status change while the visit is open;
  - the ticket's assignee and the service managers get `ticket_visit_reported`, and
    `ticket_visit_missed` (from `closePastDays`).
- **Closing the ticket** cancels a visit that hasn't started.
- **Morning email:** lists a ticket visit as "Ticket T-… · Name, City".
- **Field app:**
  - My day has tabs **Shops | Ticket visits**;
  - **Ticket visits** (`/field/tickets`) shows Today, Coming up, and Done and past;
  - `/field/tickets/:visitId` is the visit itself: the customer, Directions, Call customer, the
    ticket, check-in, the report, and the ticket's updates;
  - `/field/visits/:id` redirects there for a ticket visit.

## API

All under `/api/v1`. `field` = `visit.field`; `viewers` = view or manage; `managers` = `visit.manage`.

| Method and path                          | Who          | What                                     |
| ---------------------------------------- | ------------ | ---------------------------------------- |
| GET `/visits/config`                     | any visit    | Labels, purposes, settings, today        |
| GET `/visits/ticket-visits`              | field        | My ticket visits: today, upcoming, done  |
| GET `/visits/:id/ticket`                 | field (own)  | The ticket, address, updates, report     |
| POST `/visits/:id/contact`               | field (own)  | The customer's phone (audited)           |
| PATCH `/visits/:id/inspection`           | field (own)  | Outcome and findings (after check-in)    |
| POST `/visits/:id/inspection/photos`     | field (own)  | A photo (raw JPEG/WebP), on the ticket   |
| GET `/visits/:id/inspection/photos/:fileId` | field (own) | Short-lived link to one photo          |
| GET `/visits/people`                     | viewers      | Field executives in scope                |
| GET/PATCH `/visits/settings`             | any / Super Admin | Check-in radius, short-visit minutes |
| GET `/visits/my-day`, POST `/my-day/start`, `/my-day/end`, `/my-day/pings` | field | The field app |
| POST `/visits/photos` / GET `/visits/photos/:id` | field or manager / any visit | Upload a JPEG/WebP (max 4 MB); get a short-lived link (scope checked) |
| GET `/visits/team-map`                   | viewers      | Where everyone is on a day               |
| GET `/visits/travel-plans`               | managers     | Latest uploads with visit counts         |
| POST `/visits/travel-plans/check`        | managers     | Read and match uploaded sheets (no save) |
| POST `/visits/travel-plans`              | managers     | Schedule the confirmed visits            |
| POST `/visits/travel-plans/:id/withdraw` | managers     | Cancel an upload's planned visits        |
| GET `/visits`, POST `/visits`            | any / field or manager | List a day or range; add a visit |
| GET `/visits/:id`, POST `/:id/check-in`, `/:id/check-out`, PATCH `/:id/feedback` | field | One visit |
| POST `/visits/:id/cancel`, `/:id/reschedule` | field or manager | Cancel or move a visit         |
| GET/POST `/dealers`, POST `/dealers/import`, GET/PATCH `/dealers/:id` | see routes | Dealers |
| `/beat-plans` (list, people, create, update, submit, withdraw, approve, reject, delete) | see routes | Beat plans |

Routes with a fixed path (`/travel-plans`, `/team-map`, `/people`…) must stay **above**
`/visits/:id` in `visit.routes.js`, or Express treats the word as an id.

## Frontend

| Page / file                                    | Route                  | Notes                                                    |
| ---------------------------------------------- | ---------------------- | -------------------------------------------------------- |
| `MyDayPage.jsx`, `FieldVisitPage.jsx`          | `/field`, `/field/visits/:id` | Field app: day, map, check-in (camera), feedback |
| `VisitsPage.jsx`                               | `/visits`              | Managers: day by person, week grid, custom dates (up to 62 days, `view=range&from&to`), tiles, filters |
| `TravelPlansPage.jsx`, `TravelPlanHistory.jsx`, `travelPlanLogic.js` | `/visits/travel-plans` | Upload, review, schedule, withdraw |
| `TeamMapPage.jsx`                              | `/visits/map`          | Live map of the team                                     |
| `DealersPage.jsx`, `DealerDialog.jsx`, `DealerDrawer.jsx`, `ImportDealersDialog.jsx` | `/dealers` | Table (only the table scrolls), map, import CSV |
| `BeatPlansPage.jsx`, `BeatPlanEditorPage.jsx`  | `/beat-plans`          | Weekly routes and approvals                              |
| `api/visits.js`                                | –                      | TanStack Query hooks; every change refreshes `['visits']` |
| `lib/spreadsheet.js`                           | –                      | `.xlsx`/`.csv` reader (also used by the dealer import)   |

Long pickers use `components/ui/SearchSelect.jsx` (searchable, works inside dialogs).

### Home page and Dashboard for field staff

`HomeRedirect.jsx` picks the home page, using the rule in `frontend/src/auth/home.js`. Someone
with no lead work (`lead.view`, `ivr.desk.work`, `ivr.desk.manage`, or `report.view` without any
Account management permission) never sees the Dashboard: the menu item is `leadsOnly`, and `/` or
`/dashboard` sends them to `/field` (with `visit.field`), `/visits` (managers) or `/customers`
(service staff). "Back to home" links point at `/` so they land in the right place.

On the Visits page, people with `own` scope (field executives) don't get the Team map button or
the "whose visits" filter; they only ever see their own visits.

### Open tabs pick up new versions

Phones keep the CRM open for days. `hooks/useAppUpdate.js` (in `AppLayout`) compares the running
build with the one in `index.html` when the tab comes back into view and every 10 minutes. On a
list page with nothing open (`/`, `/dashboard`, `/field`, `/visits`, `/dealers`, `/beat-plans`,
`/notifications`) it reloads at once; elsewhere (a visit being checked in, a travel plan being
reviewed, an open dialog) it waits for the next move to another page. `index.html` is served with
`Cache-Control: no-cache`, so a reload always gets the new build.

### Phones (mobile first)

The field team uses the CRM on phones, so check every change at 390 px wide:

- The page must not scroll sideways. Grids that hold cards use `grid-cols-1` (`minmax(0, 1fr)`)
  so long shop names truncate instead of widening the card.
- Put the shop name on its own line; tags ("New store") go on the line under it.
- `index.css` sets `touch-action: manipulation` (no double-tap zoom) and 16 px text in inputs on
  touch screens (`pointer: coarse`), because iPhones zoom the page into smaller inputs.
- Maps (`MapView.jsx`) don't take over page scrolling. `cooperative` (default `true`):
  - On computers, a plain mouse wheel scrolls the page and shows "Hold Ctrl/⌘ and scroll to
    zoom the map"; Ctrl/⌘ + wheel or pinch zooms.
  - On phones, one finger scrolls the page and two fingers move the map ("Use two fingers").
  - `cooperative="touch"` (Dealers map, beat plan editor) only applies the phone rule, so the
    mouse wheel zooms on computers.
  - `cooperative={false}` (Team map, pin-drop in the dealer dialog) is a normal full map.

## Tests

`backend/tests/visits.test.js` (dealers, visits, beat plans, photos, jobs) and
`backend/tests/travel-plans.test.js` (sheet reading, matching, check/schedule/withdraw, scope) and
`backend/tests/visit-emails.test.js` (the morning list) and
`backend/tests/ticket-visits.test.js` (sending, the executive's view and report, contacts,
updates, missed and cancelled visits, the email row).
They run on an in-memory MongoDB: `cd backend && npm test`.

Use made-up names and numbers in tests and examples (`example.com`, `demo.test`). This repo is
public: never commit real dealer contacts, staff lists or uploaded plans.

## Changes

- **2026-12-27**: A restart waits for visit jobs and morning emails in progress (`fix/graceful-shutdown`, not deployed).
- **2026-12-19**: Dealers can be brought in line with the brands' store lists
  (`npm run dealer-sheets`): pincodes, addresses, store kind, brands, exclusive and inactive shops;
  `Dealer` gained `storeKind`, `sheetCodes`, `sheetSyncedAt`. The WhatsApp AI's store search shows the
  kind and lists Exclusive partners first.

- **2026-12-15**: Ticket visits: the service team sends a field executive to a customer to
  check a ticket's issue; My day tabs Shops | Ticket visits, `/field/tickets`, inspection report
  with photos on the ticket.
- **2026-12-15**: Visits page has a Custom view: pick any From and To dates (up to 62 days,
  the same limit as the API), with 7 days / 30 days / This month shortcuts. Visits are listed by
  person with the date on each row. The dates are kept in the link, so a view can be shared.
- **2026-12-15**: The home page rule moved to `auth/home.js` and now knows Account management
  staff (see `docs/account-management.md`). No change for field staff.
- **2026-12-14**: Emails to field executives: travel plan schedules (day by day), visits added,
  moved or cancelled by a manager, beat plans approved or sent back, and an 8 am "visits today"
  list. Open tabs reload into a new deploy by themselves (`useAppUpdate`).
- **2026-12-14**: Field app on phones: no Dashboard for field staff (home is My day), maps no
  longer zoom while scrolling the page (`MapView` `cooperative`), no zoom into inputs, Visits page
  hides Team map and the person filter for `own` scope, list rows keep names on their own line.
- **2026-12-14**: Names that only look like a dealer no longer block scheduling: they default to
  the name as written, with the similar dealers offered as optional links.
- **2026-12-14**: Travel plans no longer add unknown shops as dealers. Names not in the dealer
  list are visited as written (`Visit.store`, "New store" tag); `TravelPlan.newShopCount` became
  `newStoreCount`; the schedule body's `{ create }` became `{ store }`.
- **2026-12-14**: Travel plans: upload managers' monthly Excel plans and schedule them in bulk;
  remembered shop names (`Dealer.aliases`); `Visit.source = 'travel_plan'`; `TravelPlan` model.
- **2026-12-14**: Dealer types are Partner / Exclusive partner; distributors removed. 469 dealers
  imported. Searchable dropdowns (`SearchSelect`).
- **2026-12-13**: Field visits module: dealers, beat plans, My day with photo check-ins, team map.
- **2026-12-16**: Sending a ticket for a visit moves the ticket to the **Assigned** stage, and the
  report moves it to **Visited**. The field app shows the ticket's stage, product size, quantity,
  purchase date and serial. The "Send for a visit" person picker is searchable, the day is limited
  to 90 days ahead, and errors show under each field.
- **2026-12-21**: The "No pin" tag is now **"Not on map"** (it was mistaken for the PIN code), and
  the filter "Not on map yet". Shops with no location can be placed on the map from their PIN code
  (`npm run dealer-locations`) as a rough spot. The first check-in replaces it and is never flagged
  far because of it. Directions to a rough spot become a Google Maps search for the shop.
