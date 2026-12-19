# Lead dashboard and top bar

The first screen for people who work leads (`/dashboard`), and the bar across the top of every
signed-in screen. Read this before changing either.

## Who uses it

Everyone who works leads lands on the dashboard (`auth/home.js` decides). What it covers follows
their role's data scope, through the same `leadScopeFilter` as the Leads list:

| Scope | Sees |
|---|---|
| Own (Sales Exec / Telecaller) | their own leads; no team table |
| Team (Team Lead) | their team's leads and people |
| Region (Sales Manager) | their region |
| All (Admin, Super Admin, …) | everything |

History leads (old imports) and leads still on the IVR desk are never counted.

## What it shows

Filters: brand chips (All, then every brand) and a range (Today, 7, 30 or 90 days). Both live in the
URL (`?range=30d&brand=serta`), so refresh and shared links keep them. 7 days is the default.

- **Today's focus:** new leads nobody has called yet, from `GET /leads/summary` (people who assign
  see the unassigned queue, everyone else their own new leads). Hidden when nothing waits.
- **New leads:** leads received in the range (`receivedAt`).
- **Calls made:** calls logged in the range by people in the viewer's scope (with a brand chosen,
  only calls on that brand's leads).
- **Sales:** leads closed as sale in the range (`closedAt`).
- **Conversion:** sales ÷ (sales + junk) closed in the range, the same rule as the person profile.
- Each number has a change against the same length of time just before ("Today" compares with
  yesterday up to the same hour; conversion changes are in percentage points) and a trend line.
- **Pipeline:** open leads by status right now (not limited to the range).
- **Leads over time:** new leads and sales per hour (Today) or per day, India time.
- **Leads by source**, **Leads by brand** (hidden when one brand is picked, and for own scope).
- **Team performance:** up to 8 people with the most sales, then the most leads: leads, worked
  (leads they called, noted or changed), calls, sales, conversion. Not shown for own scope.
- **Follow-ups due:** call-backs due today or overdue, oldest first; opens the lead.
- **Recent leads:** the 6 newest; opens the lead.

No phone numbers or emails are sent to the dashboard: lists carry names, brand, city and ids only.

## Motion and colour

- Charts are Recharts (`recharts`), animated on load and when a filter changes (old numbers stay
  on screen while new ones load, then animate across). Numbers count up (`components/ui/AnimatedNumber.jsx`).
  Cards rise in one after another (`animate-card-in` in `index.css`).
- Everything is still for people who turned on "reduce motion" on their device.
- Chart colours are theme tokens `--color-chart-1` … `--color-chart-5` (every theme in
  `styles/themes.css`), picked with the dataviz palette validator for each theme's surface,
  colour-blind simulation included. `npm run check:themes` checks they keep 3:1 against the surface.
  The pipeline gives each status a fixed slot, so a status keeps its colour.

## Top bar

`components/AppHeader.jsx`, above the content area in `layouts/AppLayout.jsx`:

- Lead search (people with `lead.view`): Enter opens Leads with the text (`/leads?q=`); Ctrl/⌘ + K
  jumps to it from anywhere (not "/", which the Leads page uses for its own search box).
- Messages and Notifications buttons with live unread badges (same queries the live stream updates).
- The signed-in user: opens the Account window (profile, appearance, password, sign out).
- On phones: the menu button and the logo as well.

It sits outside `<main>`, so it never scrolls; only `<main>` does. `npm run check:layout` fails if
it moves inside `<main>`. It has no z-index on purpose: the sidebar's collapse button overlaps it.

## API

- `GET /api/v1/leads/dashboard?range=today|7d|30d|90d&brand=<key>` (needs `lead.view`):
  `{ range, brand, scope, kpis, series, pipeline, sources, brands, team, followUps, recent }`.

## Code

- Backend: `backend/src/modules/lead/lead-dashboard.service.js` (reuses `dateKeyExpr`, `istKey` and
  `HANDLED_TYPES` from `person-profile.service.js`).
- Frontend: `frontend/src/pages/dashboard/*`, `frontend/src/api/dashboard.js`.

## Tests

`backend/tests/lead-dashboard.test.js`: numbers for an admin, a sales exec and a team lead, the
brand filter (calls included), hour and day buckets in IST, no contact details, bad input.

## Changes

- **2026-12-19**: Top bar added: search, Messages, Notifications and the account moved out of the
  sidebar. The dashboard now shows real numbers (it was sample data) with animated charts.
