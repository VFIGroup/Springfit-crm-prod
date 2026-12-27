/**
 * Costs as Meta itself reports them (its pricing analytics, a read-only call): per brand, for the
 * brand's own Messaging account. Meta calls these amounts approximate; its invoice is the final word.
 *
 * They cover everything charged to the account (replies and tests too), whoever sent it, so they are
 * shown next to the CRM's own sums and never spread over templates or campaigns. An amount Meta
 * doesn't give (an account on a partner's credit line, a failed call) is null, never 0.
 */
import { logger } from '#config/logger.js';
import { LEAD_BRANDS } from '#constants/leads.js';
import { graphGet } from '#modules/integration/meta/meta.graph.js';
import { templateSourceForBrand } from '../whatsapp.service.js';
import { chargeOf, COST_KINDS, CURRENCY, rateCategory, roundInr } from './pricing.service.js';

const CACHE_MS = 10 * 60 * 1000;
const MAX_CACHED = 200;
const cache = new Map();

/** For tests. */
export const resetMetaCosts = () => cache.clear();

const unavailable = (reason) => ({ available: false, reason, total: null, categories: [] });

function read(answer) {
  if (answer?.currency && answer.currency !== CURRENCY) return unavailable('currency');
  const analytics = answer?.pricing_analytics;
  if (!analytics) return unavailable('not_reported');
  const points = (analytics.data ?? []).flatMap((item) => item?.data_points ?? []);
  const categories = new Map();
  let missing = false;
  for (const point of points) {
    const name = rateCategory(point.pricing_category) ?? 'other';
    const row = categories.get(name) ?? { category: name, messages: 0, charged: 0, cost: 0 };
    const volume = Number(point.volume) || 0;
    row.messages += volume;
    if (chargeOf({ type: point.pricing_type }) === 'charged') row.charged += volume;
    if (typeof point.cost === 'number' && Number.isFinite(point.cost)) row.cost += point.cost;
    else {
      row.cost = NaN;
      missing = true;
    }
    categories.set(name, row);
  }
  const rows = [...categories.values()];
  return {
    available: !missing,
    reason: missing ? 'not_reported' : null,
    total: missing
      ? null
      : roundInr(
          rows.reduce((sum, row) => sum + row.cost, 0),
          4,
        ),
    categories: rows.map((row) => ({ ...row, cost: Number.isNaN(row.cost) ? null : roundInr(row.cost, 4) })),
  };
}

async function costsOfAccount(source, start, end) {
  const key = `${source.accountId}:${start}:${end}`;
  const kept = cache.get(key);
  if (kept && Date.now() - kept.at < CACHE_MS) return kept.value;
  const answer = await graphGet(source.accountId, {
    ...source.credentials,
    params: {
      fields:
        `currency,pricing_analytics.start(${start}).end(${end}).granularity(DAILY)` +
        '.metric_types(["COST","VOLUME"]).dimensions(["PRICING_CATEGORY","PRICING_TYPE"])',
    },
  });
  const value = read(answer);
  if (cache.size >= MAX_CACHED) cache.clear();
  cache.set(key, { at: Date.now(), value });
  return value;
}

/**
 * { kind, currency, from, to, total, brands: [{ brand, brandLabel, available, reason, total,
 * categories }] } for `from`..`to` (YYYY-MM-DD, whole days in India, the accounts' own time zone).
 * `total` is null unless every brand asked for has an amount. Never throws for a brand that fails.
 */
export async function metaReportedCosts({ brand = null, from, to }) {
  const start = Math.floor(Date.parse(`${from}T00:00:00+05:30`) / 1000);
  // Up to now at most, in steps of the cache's age (so a second look reuses the first answer).
  const now = Math.floor(Date.now() / CACHE_MS) * (CACHE_MS / 1000);
  const end = Math.max(
    start + 1,
    Math.min(Math.floor(Date.parse(`${to}T00:00:00+05:30`) / 1000) + 24 * 60 * 60, now),
  );
  const wanted = LEAD_BRANDS.filter((item) => !brand || item.key === brand);
  const seen = new Set();
  const brands = [];
  for (const item of wanted) {
    let result;
    try {
      const source = await templateSourceForBrand(item.key);
      if (!source?.accountId) {
        if (!brand) continue; // a brand without WhatsApp has nothing to add to "all brands"
        result = unavailable('not_configured');
      } else if (seen.has(String(source.accountId))) continue;
      else {
        seen.add(String(source.accountId));
        result = await costsOfAccount(source, start, end);
      }
    } catch (error) {
      logger.warn({ brand: item.key, code: error.code ?? null }, 'Meta’s own cost report could not be read');
      result = unavailable('failed');
    }
    brands.push({ brand: item.key, brandLabel: item.label, ...result });
  }
  const complete = brands.length > 0 && brands.every((item) => item.available);
  return {
    kind: COST_KINDS.META_REPORTED,
    currency: CURRENCY,
    from,
    to,
    total: complete
      ? roundInr(
          brands.reduce((sum, item) => sum + item.total, 0),
          4,
        )
      : null,
    brands,
  };
}
