/**
 * Template analytics (WhatsApp → Templates → Analytics): what the CRM's own template messages did.
 * Counted from the CRM's messages and their ticks (status webhooks), never from Meta's analytics
 * (which needs an opt-in the business hasn't given). docs/whatsapp-templates.md, "Analytics".
 *
 * - Only templates the CRM sent: messages copied from another app (ConvertWay) are left out.
 * - Sent = every template the CRM tried; Delivered includes Read; Failed = refused or undelivered.
 * - Costs here are the CRM's own sums (pricing.service.js): `estimated`, kept with each message when
 *   it was sent, and `recorded`, the delivered messages Meta's reports call chargeable × the rate they
 *   were sent at. Messages without a rate are counted apart, never added as 0. What Meta itself reports
 *   for the account is a separate call (pricing/meta-costs.js); what it billed is only on its invoice.
 */
import { LEAD_BRANDS } from '#constants/leads.js';
import { decryptField } from '#utils/field-encryption.js';
import { loadSettings } from './campaign/campaign.settings.js';
import { metaReportedCosts } from './pricing/meta-costs.js';
import { calculatedCost, chargeOf, CURRENCY, marketOfPhone } from './pricing/pricing.service.js';
import { WhatsAppConversation, WhatsAppMessage } from './whatsapp.model.js';

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const DAY = 24 * 60 * 60 * 1000;
const MAX_DAYS = 400;
const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
const rate = (part, whole) => (whole > 0 ? round((part / whole) * 100, 1) : null);

/** The period asked for (default: the last 30 days), whole days in UTC, at most 400 days. */
export function analyticsPeriod({ from, to } = {}) {
  const end = to ? new Date(`${to}T23:59:59.999Z`) : new Date();
  let start = from ? new Date(`${from}T00:00:00.000Z`) : new Date(end.getTime() - 29 * DAY);
  if (Number.isNaN(end.getTime()) || Number.isNaN(start.getTime())) throw new RangeError('Invalid date');
  if (start > end) start = new Date(end.getTime() - 29 * DAY);
  if (end - start > MAX_DAYS * DAY) start = new Date(end.getTime() - MAX_DAYS * DAY);
  start.setUTCHours(0, 0, 0, 0);
  return { start, end };
}

const outcome = {
  delivered: { $cond: [{ $in: ['$status', ['delivered', 'read']] }, 1, 0] },
  read: { $cond: [{ $eq: ['$status', 'read'] }, 1, 0] },
  failed: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] },
  pending: { $cond: [{ $in: ['$status', ['pending', 'sent']] }, 1, 0] },
};

const noEstimate = { $sum: { $cond: [{ $eq: [{ $ifNull: ['$template.estimate', null] }, null] }, 1, 0] } };
const hasPrice = { $ne: [{ $ifNull: ['$template.market', null] }, null] };

async function matchFor({ brand, template, origin }, { start, end }) {
  const match = {
    direction: 'out',
    type: 'template',
    origin: { $ne: 'other_app' },
    at: { $gte: start, $lte: end },
  };
  if (brand) {
    const conversations = await WhatsAppConversation.find({ brand }, '_id').lean();
    match.conversation = { $in: conversations.map((item) => item._id) };
  }
  if (template) match['template.name'] = template;
  if (origin) match['template.origin'] = origin;
  return match;
}

/**
 * The market of each chat whose messages were sent before the CRM kept their price: Map<id, market>.
 */
async function marketsOfChats(ids) {
  const markets = new Map();
  if (!ids.length) return markets;
  const chats = await WhatsAppConversation.find({ _id: { $in: ids } }, 'phoneEnc').lean();
  for (const chat of chats) {
    try {
      markets.set(String(chat._id), marketOfPhone(decryptField(chat.phoneEnc)));
    } catch {
      // Unreadable: no market, so no rate (counted as unknown).
    }
  }
  return markets;
}

/** Delivered messages, grouped by what Meta said and the price kept → the calculated cost. */
function costOf(groups, markets, settings) {
  let amount = 0;
  let reported = 0;
  let unreported = 0;
  let unknown = 0;
  for (const { _id: key, count, at } of groups) {
    const pricing = { type: key.type, billable: key.billable, category: key.charged };
    if (chargeOf(pricing) === null) {
      unreported += count;
      continue;
    }
    reported += count;
    const market = key.market ?? markets.get(String(key.chat)) ?? null;
    const cost = calculatedCost({ pricing, category: key.category, rate: key.rate, market, at }, settings);
    if (cost === null) unknown += count;
    else amount += cost * count;
  }
  return { amount: round(amount), reported, unreported, unknown };
}

/**
 * Totals, per template, per day, failure reasons and costs for one brand (or every brand) and
 * period. Filters: brand, from, to (YYYY-MM-DD), template (name), origin (chat, campaign,
 * automation).
 */
export async function templateAnalytics(filters = {}) {
  const period = analyticsPeriod(filters);
  const match = await matchFor(filters, period);
  const [result] = await WhatsAppMessage.aggregate([
    { $match: match },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              sent: { $sum: 1 },
              delivered: { $sum: outcome.delivered },
              read: { $sum: outcome.read },
              failed: { $sum: outcome.failed },
              pending: { $sum: outcome.pending },
              estimated: { $sum: { $ifNull: ['$template.estimate', 0] } },
              unestimated: noEstimate,
            },
          },
        ],
        templates: [
          {
            $group: {
              _id: { name: '$template.name', language: '$template.language' },
              category: { $last: '$template.category' },
              sent: { $sum: 1 },
              delivered: { $sum: outcome.delivered },
              read: { $sum: outcome.read },
              failed: { $sum: outcome.failed },
              pending: { $sum: outcome.pending },
              estimated: { $sum: { $ifNull: ['$template.estimate', 0] } },
              unestimated: noEstimate,
              lastSentAt: { $max: '$at' },
            },
          },
          { $sort: { sent: -1, '_id.name': 1 } },
          { $limit: 500 },
        ],
        pricing: [
          // Meta charges for delivered messages only.
          { $match: { status: { $in: ['delivered', 'read'] } } },
          {
            $group: {
              _id: {
                name: '$template.name',
                language: '$template.language',
                category: '$template.category',
                type: '$pricing.type',
                billable: '$pricing.billable',
                charged: '$pricing.category',
                rate: '$template.rate',
                market: '$template.market',
                // Sent before the CRM kept prices: priced by its chat's number and its day.
                chat: { $cond: [hasPrice, null, '$conversation'] },
                day: { $cond: [hasPrice, null, { $dateToString: { format: '%Y-%m-%d', date: '$at' } }] },
              },
              count: { $sum: 1 },
              at: { $max: '$at' },
            },
          },
        ],
        days: [
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m-%d', date: '$at' } },
              sent: { $sum: 1 },
              delivered: { $sum: outcome.delivered },
              read: { $sum: outcome.read },
              failed: { $sum: outcome.failed },
            },
          },
          { $sort: { _id: 1 } },
        ],
        failures: [
          { $match: { status: 'failed' } },
          {
            $group: {
              _id: { code: '$error.code', title: '$error.title' },
              count: { $sum: 1 },
              templates: { $addToSet: '$template.name' },
              lastAt: { $max: '$at' },
            },
          },
          { $sort: { count: -1, '_id.code': 1 } },
          { $limit: 50 },
        ],
        origins: [{ $group: { _id: { $ifNull: ['$template.origin', 'chat'] }, sent: { $sum: 1 } } }],
      },
    },
  ]);

  const totals = result.totals[0] ?? {
    sent: 0,
    delivered: 0,
    read: 0,
    failed: 0,
    pending: 0,
    estimated: 0,
    unestimated: 0,
  };
  const pricingFor = (name, language) =>
    result.pricing.filter((group) => group._id.name === name && group._id.language === language);
  const [settings, markets] = await Promise.all([
    loadSettings(),
    marketsOfChats([
      ...new Set(
        result.pricing
          .map((group) => group._id.chat)
          .filter(Boolean)
          .map(String),
      ),
    ]),
  ]);
  const recorded = costOf(result.pricing, markets, settings);

  // Fill the days without messages, so the chart's days are evenly spaced.
  const byDay = new Map(result.days.map((day) => [day._id, day]));
  const days = [];
  for (let at = period.start.getTime(); at <= period.end.getTime(); at += DAY) {
    const key = new Date(at).toISOString().slice(0, 10);
    const day = byDay.get(key);
    days.push({
      date: key,
      sent: day?.sent ?? 0,
      delivered: day?.delivered ?? 0,
      read: day?.read ?? 0,
      failed: day?.failed ?? 0,
    });
  }

  return {
    brand: filters.brand ?? null,
    brandLabel: filters.brand ? brandLabel(filters.brand) : 'All brands',
    from: period.start.toISOString().slice(0, 10),
    to: period.end.toISOString().slice(0, 10),
    totals: {
      sent: totals.sent,
      delivered: totals.delivered,
      read: totals.read,
      failed: totals.failed,
      pending: totals.pending,
      deliveredRate: rate(totals.delivered, totals.sent),
      readRate: rate(totals.read, totals.delivered),
      failedRate: rate(totals.failed, totals.sent),
    },
    costs: {
      currency: CURRENCY,
      estimated: round(totals.estimated),
      // Sent without a known rate: not in `estimated`.
      estimatedUnknown: totals.unestimated,
      recorded: recorded.amount,
      // Chargeable per Meta, but no rate is known: not in `recorded`.
      recordedUnknown: recorded.unknown,
      // Delivered messages Meta has said "charged" or "free" about, and those it hasn't yet.
      reported: recorded.reported,
      unreported: recorded.unreported,
    },
    templates: result.templates.map((item) => {
      const cost = costOf(pricingFor(item._id.name, item._id.language), markets, settings);
      return {
        name: item._id.name,
        language: item._id.language,
        category: item.category ?? null,
        sent: item.sent,
        delivered: item.delivered,
        read: item.read,
        failed: item.failed,
        pending: item.pending,
        deliveredRate: rate(item.delivered, item.sent),
        readRate: rate(item.read, item.delivered),
        estimated: round(item.estimated),
        estimatedUnknown: item.unestimated,
        recorded: cost.amount,
        recordedUnknown: cost.unknown,
        lastSentAt: item.lastSentAt,
      };
    }),
    days,
    failures: result.failures.map((item) => ({
      code: item._id.code ?? null,
      reason: item._id.title ?? 'Unknown',
      count: item.count,
      templates: item.templates.filter(Boolean).slice(0, 10),
      lastAt: item.lastAt,
    })),
    origins: Object.fromEntries(result.origins.map((item) => [item._id, item.sent])),
  };
}

const csvCell = (value) => {
  const text = value === null || value === undefined ? '' : String(value);
  // Spreadsheets run cells that start with = + - @ as formulas.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** The report as CSV (per template, the costs by kind, the failure reasons). No customer data. */
export async function templateAnalyticsCsv(filters = {}) {
  const report = await templateAnalytics(filters);
  const meta = await metaReportedCosts({ brand: report.brand, from: report.from, to: report.to });
  const rows = [
    ['WhatsApp template report', report.brandLabel, `${report.from} to ${report.to}`],
    [],
    [
      'Template',
      'Language',
      'Category',
      'Sent',
      'Delivered',
      'Read',
      'Failed',
      'Waiting',
      'Delivered %',
      'Read %',
      'Estimated cost (INR)',
      'Calculated cost (INR)',
      'Messages without a rate',
      'Last sent',
    ],
    ...report.templates.map((item) => [
      item.name,
      item.language,
      item.category,
      item.sent,
      item.delivered,
      item.read,
      item.failed,
      item.pending,
      item.deliveredRate,
      item.readRate,
      item.estimated,
      item.recorded,
      Math.max(item.estimatedUnknown, item.recordedUnknown),
      item.lastSentAt ? new Date(item.lastSentAt).toISOString() : '',
    ]),
    [
      'Total',
      '',
      '',
      report.totals.sent,
      report.totals.delivered,
      report.totals.read,
      report.totals.failed,
      report.totals.pending,
      report.totals.deliveredRate,
      report.totals.readRate,
      report.costs.estimated,
      report.costs.recorded,
      Math.max(report.costs.estimatedUnknown, report.costs.recordedUnknown),
      '',
    ],
    [],
    ['Cost (INR, before tax)', 'Amount', 'What it is'],
    ['Estimated', report.costs.estimated, 'The CRM’s sum when sending: rate x messages'],
    ['Calculated', report.costs.recorded, 'The CRM’s sum: delivered messages Meta calls chargeable x rate'],
    ...meta.brands.map((item) => [
      `Reported by Meta: ${item.brandLabel}`,
      item.total ?? 'Not available',
      'Meta’s approximate total for the whole account (all messages, not only these templates)',
    ]),
    ['Invoice', 'Not in the CRM', 'Only Meta’s billing pages have the billed amount'],
    [],
    ['Failure reason', 'Meta code', 'Messages', 'Templates', 'Last'],
    ...report.failures.map((item) => [
      item.reason,
      item.code,
      item.count,
      item.templates.join(' '),
      item.lastAt ? new Date(item.lastAt).toISOString() : '',
    ]),
  ];
  return {
    filename: `whatsapp-templates-${report.brand ?? 'all'}-${report.from}-to-${report.to}.csv`,
    csv: `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`,
  };
}
