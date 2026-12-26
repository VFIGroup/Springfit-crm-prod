/**
 * Estimated cost of template messages, in INR. Estimates only: Meta bills by its own rate card and
 * the recipient's country; the CRM records what Meta reports per message ("pricing": billable and
 * category, no amount) and prices that with the same rates.
 *
 * Rates: WHATSAPP_TEMPLATE_RATES (category=INR), else Meta's India rate card below.
 */
import { config } from '#config/env.js';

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

/** For tests. */
export function resetTemplateRates() {
  cache = null;
}

/**
 * The estimated cost of one template message: utility templates sent while the customer's
 * 24-hour window is open are free (Meta's pricing since July 2025); everything else is the rate.
 */
export function estimateTemplateCost(category, { windowOpen = false } = {}) {
  const key = String(category ?? '').toLowerCase();
  const rate = templateRates()[key] ?? null;
  if (rate === null) return { amount: null, currency: 'INR', note: 'No rate for this category' };
  if (key === 'utility' && windowOpen) {
    return { amount: 0, currency: 'INR', note: 'Free: the customer wrote in the last 24 hours' };
  }
  return { amount: rate, currency: 'INR', note: null };
}

/** The recorded cost of one message from Meta's pricing report (billable + category), or null. */
export function recordedCost(pricing) {
  if (!pricing || typeof pricing.billable !== 'boolean') return null;
  if (pricing.billable === false) return 0;
  const key = String(pricing.category ?? '')
    .toLowerCase()
    .replace(/_.*$/, '');
  return templateRates()[key] ?? null;
}
