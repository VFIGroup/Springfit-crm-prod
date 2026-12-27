/**
 * What WhatsApp messages cost: the one place every part of the CRM asks (templates sent from chats,
 * campaigns and their budgets, automations, analytics). docs/whatsapp-pricing.md.
 *
 * Four kinds of amount, never mixed up (COST_KINDS):
 *   estimate       rate × message, worked out by the CRM before or when it sends;
 *   calculated     the messages Meta's delivery reports call chargeable × the rate of their day;
 *   meta_reported  an amount Meta itself gives for an account and period (meta-costs.js), approximate;
 *   invoice        what Meta billed. Not available to the CRM: only Meta's billing pages have it.
 *
 * A rate for a category, market and moment is the first of:
 *   1. the rate the business set (Campaigns → Rates and limits), India only, from when it was set;
 *   2. WHATSAPP_TEMPLATE_RATES on the server, India only;
 *   3. Meta's rate card in force that day (rate-cards.js).
 * No rate is `null`, never 0: an amount that isn't known must not look free or fit in a budget.
 */
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { config } from '#config/env.js';
import { decryptField } from '#utils/field-encryption.js';
import { loadSettings } from '../campaign/campaign.settings.js';
import { MARKET_BY_COUNTRY, RATE_CARDS, RATE_COLUMNS, RATES_CHECKED_UNTIL } from './rate-cards.js';

export const CURRENCY = 'INR';
export const HOME_MARKET = 'India';
export const OTHER_MARKET = 'Other';
/** In counts per market: people whose country couldn't be told. They have no rate. */
export const UNKNOWN_MARKET = 'unknown';

export const COST_KINDS = Object.freeze({
  ESTIMATE: 'estimate',
  CALCULATED: 'calculated',
  META_REPORTED: 'meta_reported',
  INVOICE: 'invoice',
});

export const RATE_SOURCES = Object.freeze({
  MANUAL: 'manual',
  SERVER: 'server',
  RATE_CARD: 'meta_rate_card',
});

const MAX_RATE = 100;
/** A usable rate. 0 isn't one: Meta has no free template category, so a 0 is a mistake. */
export const isRate = (value) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_RATE;

const midnightIndia = (day) => new Date(`${day}T00:00:00+05:30`);

// ---- What is being priced ----

/** 'MARKETING', 'authentication-international', 'marketing_lite' → a rate column, or null. */
export function rateCategory(value) {
  const key = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (key === 'marketing_lite') return 'marketing';
  return RATE_COLUMNS.includes(key) ? key : null;
}

/** The rate card's market of an E.164 number, or null when it can't be told. */
export function marketOfPhone(e164) {
  const country = e164 ? parsePhoneNumberFromString(String(e164))?.country : null;
  if (!country) return null;
  return MARKET_BY_COUNTRY[country] ?? OTHER_MARKET;
}

/**
 * The market of someone the CRM keeps. The masked number is enough for India (nothing else is +91);
 * other codes can be shared by countries with different rates (+1, +7), so the number is read.
 */
export function marketOfContact({ phoneMasked, phoneEnc } = {}) {
  if (/^\+91(\s|$)/.test(String(phoneMasked ?? ''))) return HOME_MARKET;
  if (!phoneEnc) return null;
  try {
    return marketOfPhone(decryptField(phoneEnc));
  } catch {
    return null;
  }
}

// ---- Rates ----

let serverRatesCache = null;
/**
 * WHATSAPP_TEMPLATE_RATES: "marketing=0.9,utility=0.12", with an optional "from=2027-04-01" so the
 * rates of a new card don't touch messages sent before it. Anything unusable is left out.
 */
function serverRates() {
  if (serverRatesCache) return serverRatesCache;
  const rates = {};
  let from = null;
  for (const pair of String(config.whatsapp.templateRates ?? '').split(',')) {
    const [name, value] = pair.split('=').map((part) => part?.trim());
    if (name?.toLowerCase() === 'from') {
      if (/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) from = value;
      continue;
    }
    const category = rateCategory(name);
    if (category && value && isRate(Number(value))) rates[category] = Number(value);
  }
  serverRatesCache = Object.freeze({ rates, from });
  return serverRatesCache;
}

let cards = RATE_CARDS;

/** For tests: other rate cards (or none), and the server's setting read again. */
export function resetPricing({ rateCards = RATE_CARDS } = {}) {
  cards = rateCards;
  serverRatesCache = null;
}

/** Meta's card in force at `at`, or null before the first one the CRM knows. */
function cardAt(at) {
  let found = null;
  for (const card of cards) if (midnightIndia(card.effectiveFrom) <= at) found = card;
  return found;
}

function cardRate({ category, market, at }) {
  const card = cardAt(at);
  const inr = card?.markets[market]?.[RATE_COLUMNS.indexOf(rateCategory(category))] ?? null;
  if (!isRate(inr)) return null;
  return {
    inr,
    source: RATE_SOURCES.RATE_CARD,
    effectiveFrom: card.effectiveFrom,
    note: `Meta’s rate card from ${card.effectiveFrom}`,
    updatedAt: null,
  };
}

/**
 * The rate per message, or null when none is known:
 * { inr, source, effectiveFrom, note, updatedAt }. `settings` is loadSettings()'s value.
 */
export function rateAt({ category, market, at = new Date() }, settings = null) {
  const key = rateCategory(category);
  if (!key || !market) return null;
  if (market === HOME_MARKET) {
    const manual = settings?.rates?.[key.toUpperCase()];
    if (isRate(manual?.inr) && (!manual.updatedAt || new Date(manual.updatedAt) <= at)) {
      return {
        inr: manual.inr,
        source: RATE_SOURCES.MANUAL,
        effectiveFrom: null,
        note: manual.note || 'Set in Rates and limits',
        updatedAt: manual.updatedAt ?? null,
      };
    }
    const server = serverRates();
    if (isRate(server.rates[key]) && (!server.from || midnightIndia(server.from) <= at)) {
      return {
        inr: server.rates[key],
        source: RATE_SOURCES.SERVER,
        effectiveFrom: server.from,
        note: 'Set on the server (WHATSAPP_TEMPLATE_RATES)',
        updatedAt: null,
      };
    }
  }
  return cardRate({ category: key, market, at });
}

/** rateAt with the settings as they are now. */
export async function currentRate(query) {
  return rateAt(query, await loadSettings());
}

/**
 * For the Rates and limits screen: the rate used now for India per category, and what to look at:
 * `differs` (the business's own rate isn't Meta's), `needsCheck` (Meta may have changed its card).
 */
export function rateOverview(settings, { at = new Date() } = {}) {
  const describe = (category) => {
    const used = rateAt({ category, market: HOME_MARKET, at }, settings);
    const card = cardRate({ category, market: HOME_MARKET, at });
    return {
      inr: used?.inr ?? null,
      source: used?.source ?? null,
      card: card?.inr ?? null,
      differs: Boolean(used && card && used.inr !== card.inr),
    };
  };
  return {
    rates: Object.fromEntries(
      ['MARKETING', 'UTILITY', 'AUTHENTICATION'].map((category) => [category, describe(category)]),
    ),
    cardFrom: cardAt(at)?.effectiveFrom ?? null,
    checkedUntil: RATES_CHECKED_UNTIL,
    needsCheck: at >= midnightIndia(RATES_CHECKED_UNTIL),
  };
}

// ---- Amounts ----

export const roundInr = (amount, places = 2) =>
  Math.round((amount + Number.EPSILON) * 10 ** places) / 10 ** places;

/**
 * The estimated cost of one template message: { amount, currency, kind, rate, source, market, note }.
 * `amount` is null when there is no rate. An open 24-hour window makes no difference to a template:
 * Meta has charged utility templates in it since 1 October 2026. Two things can still make a message
 * free, and only Meta's delivery report tells: the customer came from a click-to-WhatsApp ad, or the
 * message isn't delivered. So the estimate is the most the message can cost at this rate.
 */
export function estimateMessage({ category, market, at = new Date() }, settings = null) {
  const rate = rateAt({ category, market, at }, settings);
  const missing = !rateCategory(category)
    ? 'No rate for this kind of message'
    : market
      ? `No rate for ${market}`
      : 'No rate: the number’s country isn’t known';
  return {
    amount: rate?.inr ?? null,
    currency: CURRENCY,
    kind: COST_KINDS.ESTIMATE,
    rate: rate?.inr ?? null,
    source: rate?.source ?? null,
    market: market ?? null,
    note: rate ? null : missing,
  };
}

/** What a message record keeps of its price, so a later rate change never rewrites the past. */
export const priceRecord = (estimate) => ({
  estimate: estimate.amount,
  rate: estimate.rate,
  rateSource: estimate.source,
  market: estimate.market,
});

/**
 * The cost of a list of people: { rates: [{ market, count, inr, source, note, updatedAt }], estimate,
 * unpriced }. `counts` is { market: people }; people whose market isn't known are under UNKNOWN_MARKET.
 * The estimate is null as soon as one person has no rate: a sum that leaves people out looks complete.
 */
export function estimateAudience({ counts, category, at = new Date() }, settings = null) {
  const rates = Object.entries(counts ?? {})
    .filter(([, count]) => count > 0)
    .map(([key, count]) => {
      const market = key === UNKNOWN_MARKET ? null : key;
      const rate = rateAt({ category, market, at }, settings);
      return {
        market,
        count,
        inr: rate?.inr ?? null,
        source: rate?.source ?? null,
        note: rate?.note ?? null,
        updatedAt: rate?.updatedAt ?? null,
      };
    })
    .sort((a, b) => b.count - a.count);
  const unpriced = rates.filter((row) => row.inr === null).reduce((sum, row) => sum + row.count, 0);
  const total = rates.reduce((sum, row) => sum + row.count * (row.inr ?? 0), 0);
  return { rates, unpriced, estimate: unpriced || rates.length === 0 ? null : roundInr(total) };
}

const FREE_TYPES = new Set(['free_customer_service', 'free_entry_point']);

/**
 * What a delivery report's "pricing" says: 'charged', 'free', or null (says nothing usable). `type`
 * comes first: Meta is retiring `billable`.
 */
export function chargeOf(pricing) {
  const type = String(pricing?.type ?? '').toLowerCase();
  if (type === 'regular') return 'charged';
  if (FREE_TYPES.has(type)) return 'free';
  if (typeof pricing?.billable === 'boolean') return pricing.billable ? 'charged' : 'free';
  return null;
}

/**
 * The calculated cost of one delivered message Meta reported on: 0 when it says free, else the rate.
 * Null when it hasn't said, or no rate is known. `rate` is the one kept with the message; it only
 * counts when Meta charged the category the message was sent as. Otherwise the rate of the category
 * Meta names, on the day of the message.
 */
export function calculatedCost({ pricing, category, rate = null, market, at }, settings = null) {
  const charge = chargeOf(pricing);
  if (charge === null) return null;
  if (charge === 'free') return 0;
  const sentAs = rateCategory(category);
  const chargedAs = pricing.category ? rateCategory(pricing.category) : sentAs;
  if (chargedAs && chargedAs === sentAs && isRate(rate)) return rate;
  return rateAt({ category: chargedAs, market, at }, settings)?.inr ?? null;
}
