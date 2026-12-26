/**
 * Estimated cost of template messages, in INR. Always a calculation: Meta bills by its own rate card
 * and the recipient's country, and never tells the CRM an amount. What Meta does report per message
 * ("pricing": billable or not, and the category) is counted and priced with the same rates; that is
 * "billable x rate", not what was billed.
 *
 * Rates, first that is set: WhatsApp → Campaigns → Settings (what the business checked on Meta's
 * rate card), WHATSAPP_TEMPLATE_RATES (category=INR), Meta's India rate card below.
 */
import { config } from '#config/env.js';
import { loadSettings } from './campaign/campaign.settings.js';

const DEFAULT_RATES = Object.freeze({ marketing: 0.7846, utility: 0.115, authentication: 0.115 });

let cache = null;
/** INR per message, by lower-case category. */
export function templateRates() {
  if (cache) return cache;
  const rates = { ...DEFAULT_RATES };
  for (const pair of String(config.whatsapp.templateRates ?? '').split(',')) {
    const [key, value] = pair.split('=').map((part) => part?.trim().toLowerCase());
    const amount = Number(value);
    if (key in rates && Number.isFinite(amount) && amount >= 0 && amount < 100) rates[key] = amount;
  }
  cache = Object.freeze(rates);
  return cache;
}

/** The rates to use now: the ones set in Campaign settings, else templateRates(). */
export async function loadTemplateRates() {
  const { rates: set } = await loadSettings();
  const rates = { ...templateRates() };
  for (const key of Object.keys(rates)) {
    const inr = set?.[key.toUpperCase()]?.inr;
    if (Number.isFinite(inr)) rates[key] = inr;
  }
  return rates;
}

/** For tests. */
export function resetTemplateRates() {
  cache = null;
}

/**
 * The estimated cost of one template message: utility templates sent while the customer's
 * 24-hour window is open are free (Meta's pricing since July 2025); everything else is the rate.
 */
export function estimateTemplateCost(category, { windowOpen = false, rates = templateRates() } = {}) {
  const key = String(category ?? '').toLowerCase();
  const rate = rates[key] ?? null;
  if (rate === null) return { amount: null, currency: 'INR', note: 'No rate for this category' };
  if (key === 'utility' && windowOpen) {
    return { amount: 0, currency: 'INR', note: 'Free: the customer wrote in the last 24 hours' };
  }
  return { amount: rate, currency: 'INR', note: null };
}

/** One message Meta reported on, priced (billable x its category's rate), or null without a rate. */
export function recordedCost(pricing, rates = templateRates()) {
  if (!pricing || typeof pricing.billable !== 'boolean') return null;
  if (pricing.billable === false) return 0;
  const key = String(pricing.category ?? '')
    .toLowerCase()
    .replace(/_.*$/, '');
  return rates[key] ?? null;
}
