# WhatsApp costs

What a WhatsApp message costs, and where the CRM gets it from. Everything that shows or limits a cost
(templates from chats, campaigns and budgets, automations, analytics) asks one service:
`backend/src/modules/whatsapp/pricing/pricing.service.js`. No other file works out a price.

## Four kinds of amount

| Kind | What it is | Where |
| --- | --- | --- |
| **Estimated** (`estimate`) | rate × message, worked out by the CRM when it sends (or for a list, before) | send window, campaigns, automations, analytics |
| **Calculated** (`calculated`) | delivered messages that Meta's delivery reports call chargeable × the rate they were sent at | campaigns, automations, analytics |
| **Reported by Meta** (`meta_reported`) | the amount Meta itself gives for a brand's account and period. Meta calls it approximate | Templates → Analytics |
| **Invoice** (`invoice`) | what Meta billed. **Not in the CRM:** only Meta's billing pages have it | nowhere; the screens say so |

- They are never added together, and none of the first three is called "billed".
- An amount nobody knows is shown as "Unknown" or "—" with the number of messages left out, never as ₹0
  or "Free".
- All amounts are INR before tax.

## Meta's rules (checked 2026-12-27)

From [Meta's pricing page](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing)
(updated 2026-12-15) and its INR files.

| India, ₹ per delivered message | From 1 Oct 2026 | From 1 Jan 2027 |
| --- | --- | --- |
| Marketing | 0.8631 | 0.8631 |
| Utility | 0.115 | 0.115 |
| Authentication | 0.115 | 0.115 |
| Service (free-form replies) | 0.115 | 0.115 |

- **Only delivered messages are charged.** The country of the customer's number and the template's
  category decide the rate. Other countries differ a lot, and several rise on 1 January 2027.
- **Utility templates are charged inside the 24-hour window too**, since 1 October 2026.
- **Free:** messages in the free entry point window (the customer came from a click-to-WhatsApp ad; up to
  7 days), and the first 1,000 service messages a month per number.
- **Rates change only on 1 January, April, July and October**, with a month's notice.
- Volume discounts for India start above 25 million utility messages a month, so the CRM ignores them.
- Accounts billed in India must be billed in INR from 31 December 2026.

## Which rate counts

For a category, a country and a moment, the first one that exists:

1. **The rate set in Campaigns → Rates and limits**: India only, from the moment it was set.
2. **`WHATSAPP_TEMPLATE_RATES`** on the server: India only, from `from=YYYY-MM-DD` when given.
3. **Meta's rate card in force that day** (`rate-cards.js`: 47 markets, copied from Meta's files).

Normally the first two are empty. Rates and limits shows which one is used, and warns when it isn't
Meta's, or when Meta may have changed its card since the last check.

- **No rate is `null`, never 0.** A rate of 0 is refused: Meta has no free template category.
- A number whose country can't be told has no rate.
- Each message keeps its rate, source and country (`template.rate`, `rateSource`, `market`), so a later
  change never rewrites it.

## Budgets

- A campaign's people are counted per country, each at its own rate.
- **One person without a known rate means no estimate, and the campaign can't have a budget.** Without a
  budget, launching still asks to confirm sending without an estimate.
- The engine reserves each message's rupees in the same database update that checks the budget. If the
  next person's rate isn't known, a campaign with a budget pauses (`cost_unknown`).
- Rates are fixed at launch. Resuming a paused campaign prices only those still waiting, at the rates of
  that moment.
- If Meta changed the template's category since approval, the campaign stops (`template_changed`).

## Messages from before 2026-12-27

- Nothing stored is changed. Old estimates stay as they were worked out: marketing at ₹0.7846 (Meta's
  2025 rate, out of date since 1 January 2026) and utility at ₹0 inside the window.
- Their calculated cost uses the rate of their own day, so estimate and calculation can differ.
- Messages from before 1 October 2026 have no rate card in the CRM: their cost is unknown, not zero.

## Reported by Meta

`GET /whatsapp/templates/analytics/meta-costs?brand&from&to` (needs `whatsapp.templates`) reads
`pricing_analytics` of the brand's own account. It only reads, and an answer is kept for 10 minutes.

- It covers everything on the account, replies and tests too, so it's never split over templates.
- Days are Indian days.
- Meta gives no amount for an account on a partner's credit line: "Not available", not ₹0.

## When Meta publishes a new card

1. Download the INR file from Meta's pricing page (the ".csv" files are Excel files).
2. Add a card with its `effectiveFrom` date to `rate-cards.js`. **Never edit an old one.**
3. Move `RATES_CHECKED_UNTIL` to the next date Meta may change rates (now 2027-04-01).
4. Update the table above and run `tests/whatsapp-pricing.test.js`.

## Tests

`backend/tests/whatsapp-pricing.test.js`: rate order and dates, countries, unknown rates, delivery
reports, Meta's own amounts, and the three Durfi test messages of 2026-12-27 (Meta reported ₹0.115 +
₹0.8631 = ₹0.9781). Budgets: `whatsapp-marketing.test.js` and `whatsapp-campaigns.test.js`.

## Changes

- **2026-12-27**: One pricing service instead of three sets of rates (branch `fix/whatsapp-pricing`, not
  deployed). Fixes utility templates shown as free inside the window, and marketing about 10% too low.
  Rates per country, unknown costs kept apart, budgets in rupees, "Reported by Meta".
