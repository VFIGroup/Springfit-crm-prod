/**
 * AI usage: tokens and estimated cost of every run of the WhatsApp assistant, for the Usage and
 * credit page. Read from WhatsAppAiRun (one record per run, written by ai.service.js). Costs are
 * estimates from the providers' price lists (constants/ai.js), in dollars and rupees. No message
 * text or phone number is ever in a run record.
 */
import { LEAD_BRANDS } from '#constants/leads.js';
import { USD_TO_INR, aiModel } from '#constants/ai.js';
import { User } from '#modules/user/user.model.js';
import { WhatsAppAiRun } from './ai.model.js';

const DAY = 24 * 60 * 60 * 1000;
const TIME_ZONE = 'Asia/Kolkata';
const RECENT_RUNS = 30;

const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;
const istDay = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE });

const PURPOSES = {
  auto: 'Auto-replies',
  suggest: 'Suggested replies (staff)',
  test: 'Tests (Test & compare)',
  orbi: 'Orbi (CRM helper)',
  summary: 'Take-over summaries',
};

/** The sums every group reports. */
const SUMS = {
  runs: { $sum: 1 },
  replies: { $sum: { $cond: ['$replied', 1, 0] } },
  errors: { $sum: { $cond: [{ $ifNull: ['$error', false] }, 1, 0] } },
  costUsd: { $sum: '$costUsd' },
  input: { $sum: { $ifNull: ['$usage.input', 0] } },
  cachedInput: { $sum: { $ifNull: ['$usage.cachedInput', 0] } },
  cacheWrite: { $sum: { $ifNull: ['$usage.cacheWrite', 0] } },
  output: { $sum: { $ifNull: ['$usage.output', 0] } },
};

/** A group's sums as the page shows them. Tokens in = new + cached + cache writes. */
function shape(row = {}) {
  const tokensIn = (row.input ?? 0) + (row.cachedInput ?? 0) + (row.cacheWrite ?? 0);
  const costUsd = row.costUsd ?? 0;
  return {
    runs: row.runs ?? 0,
    replies: row.replies ?? 0,
    errors: row.errors ?? 0,
    tokensIn,
    tokensOut: row.output ?? 0,
    // The share of what the AI read that came from the cache (billed at a fraction of the price).
    cachedShare: tokensIn > 0 ? round((row.cachedInput ?? 0) / tokensIn, 3) : 0,
    costUsd: round(costUsd, 4),
    costInr: round(costUsd * USD_TO_INR),
  };
}

const add = (a, b) => ({
  runs: a.runs + b.runs,
  replies: a.replies + b.replies,
  errors: a.errors + b.errors,
  costUsd: a.costUsd + b.costUsd,
  input: a.input + b.input,
  cachedInput: a.cachedInput + b.cachedInput,
  cacheWrite: a.cacheWrite + b.cacheWrite,
  output: a.output + b.output,
});
const zero = () => ({
  runs: 0,
  replies: 0,
  errors: 0,
  costUsd: 0,
  input: 0,
  cachedInput: 0,
  cacheWrite: 0,
  output: 0,
});

const group = (match, by) => WhatsAppAiRun.aggregate([{ $match: match }, { $group: { _id: by, ...SUMS } }]);

/**
 * @param {object} options
 * @param {number} options.days  the period: the last 7, 30 or 90 days (today included)
 */
export async function usageReport({ days }, now = Date.now()) {
  const lookback = Math.max(days, 7);
  const since = new Date(now - lookback * DAY);
  const periodSince = new Date(now - days * DAY);

  const [daily, purposes, brands, models, people, recent] = await Promise.all([
    group(
      { createdAt: { $gte: since } },
      { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: TIME_ZONE } },
    ),
    group({ createdAt: { $gte: periodSince } }, '$kind'),
    group({ createdAt: { $gte: periodSince } }, '$brand'),
    group({ createdAt: { $gte: periodSince } }, '$model'),
    group({ createdAt: { $gte: periodSince } }, '$by'),
    WhatsAppAiRun.find({}).sort({ createdAt: -1 }).limit(RECENT_RUNS).populate('by', 'name').lean(),
  ]);

  // Every day of the lookback, oldest first, empty days included (a gap is a day with no use).
  const dayRows = new Map(daily.map((row) => [row._id, row]));
  const byDay = Array.from({ length: lookback }, (_, index) => {
    const day = istDay.format(new Date(now - (lookback - 1 - index) * DAY));
    return { day, sums: dayRows.get(day) ?? {} };
  });
  const sum = (rows) => rows.reduce((total, row) => add(total, { ...zero(), ...row.sums }), zero());

  const names = new Map(
    (
      await User.find({ _id: { $in: people.map((row) => row._id).filter(Boolean) } })
        .select('name')
        .lean()
    ).map((user) => [String(user._id), user.name]),
  );

  const labelled = (rows, label) =>
    rows
      .map((row) => ({ key: String(row._id ?? ''), label: label(row._id), ...shape(row) }))
      .sort((a, b) => b.costUsd - a.costUsd);

  return {
    days,
    usdToInr: USD_TO_INR,
    totals: {
      today: shape(byDay.at(-1).sums),
      week: shape(sum(byDay.slice(-7))),
      period: shape(sum(byDay.slice(-days))),
    },
    byDay: byDay.slice(-days).map(({ day, sums }) => ({
      day,
      ...shape(sums),
      tokens: shape(sums).tokensIn + shape(sums).tokensOut,
    })),
    byPurpose: labelled(purposes, (key) => PURPOSES[key] ?? key),
    // Orbi questions belong to no brand.
    byBrand: labelled(brands, (key) =>
      key ? (LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key) : 'No brand (Orbi)',
    ),
    byModel: labelled(models, (key) => aiModel(key)?.label ?? key),
    // Who started the run: a person for suggested replies and tests; nobody for automatic replies.
    byPerson: labelled(people, (id) =>
      id ? (names.get(String(id)) ?? 'Someone who has left') : 'Automatic (no person)',
    ),
    recent: recent.map((run) => {
      const costUsd = run.costUsd ?? 0;
      return {
        id: String(run._id),
        at: run.createdAt,
        purpose: PURPOSES[run.kind] ?? run.kind,
        kind: run.kind,
        brand: run.brand ? (LEAD_BRANDS.find((brand) => brand.key === run.brand)?.label ?? run.brand) : '—',
        model: aiModel(run.model)?.label ?? run.model,
        by: run.by?.name ?? null,
        replied: Boolean(run.replied),
        handedOver: Boolean(run.handedOver),
        error: run.error ? String(run.error).slice(0, 120) : null,
        tokensIn: (run.usage?.input ?? 0) + (run.usage?.cachedInput ?? 0) + (run.usage?.cacheWrite ?? 0),
        tokensOut: run.usage?.output ?? 0,
        costUsd: round(costUsd, 4),
        costInr: round(costUsd * USD_TO_INR, 3),
        seconds: run.durationMs ? round(run.durationMs / 1000, 1) : null,
      };
    }),
  };
}
