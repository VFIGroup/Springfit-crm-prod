/**
 * The Lead dashboard: headline numbers, charts and short lists for a time range and brand.
 *
 * Everything is limited to the viewer's lead scope (leadScopeFilter): a sales exec sees their own
 * leads, a team lead their team, a sales manager their region, admins everything. History leads
 * (old imports) are left out. Times are bucketed by India time (IST): hours for "today", days for
 * the longer ranges. "Previous" is the same length of time just before, for the change pills.
 *
 *   New leads   leads received in the range (receivedAt)
 *   Calls       calls logged in the range, by people in the viewer's scope
 *   Sales       leads closed as sale in the range (closedAt)
 *   Conversion  sales / (sales + junk) closed in the range, as on the person profile
 *
 * No phone numbers or emails are returned: the lists carry names and lead ids only.
 */
import { LEAD_STATUS_INFO, LEAD_STATUSES } from '#constants/leads.js';
import { SCOPES } from '#constants/scopes.js';
import { startOfDayIST } from '#modules/distribution/office-hours.js';
import { User } from '#modules/user/user.model.js';
import { effectiveScope, scopeFilter } from '#utils/access-control.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from './lead-activity.model.js';
import { leadScopeFilter } from './lead.access.js';
import { Lead } from './lead.model.js';
import { HANDLED_TYPES, dateKeyExpr, istKey } from './person-profile.service.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const RANGE_DAYS = { '7d': 7, '30d': 30, '90d': 90 };
const LIST_LIMIT = 6;
const TEAM_LIMIT = 8;
const CLOSED = [LEAD_STATUSES.SALE, LEAD_STATUSES.JUNK];

const idOf = (value) => String(value?._id ?? value);
const isSale = { $cond: [{ $eq: ['$status', LEAD_STATUSES.SALE] }, 1, 0] };
const isJunk = { $cond: [{ $eq: ['$status', LEAD_STATUSES.JUNK] }, 1, 0] };
const isCall = { $cond: [{ $eq: ['$type', LEAD_ACTIVITY_TYPES.CALL_LOGGED] }, 1, 0] };
const conversionOf = (sales, junk) =>
  sales + junk > 0 ? Math.round((sales / (sales + junk)) * 1000) / 10 : null;

/**
 * Buckets for a range, oldest first, with its bounds and the period before it.
 * "today": one bucket per hour so far (IST). Longer ranges: one per day, ending today.
 */
export function rangeBuckets(range, now = new Date()) {
  const today = startOfDayIST(now);
  if (range === 'today') {
    const hours = Math.floor((now.getTime() - today.getTime()) / HOUR_MS) + 1;
    const buckets = Array.from({ length: hours }, (_, hour) => ({
      key: String(hour).padStart(2, '0'),
      start: new Date(today.getTime() + hour * HOUR_MS),
    }));
    return {
      unit: 'hour',
      buckets,
      from: today,
      to: now,
      previousFrom: new Date(today.getTime() - DAY_MS),
      previousTo: new Date(now.getTime() - DAY_MS),
    };
  }
  const days = RANGE_DAYS[range] ?? RANGE_DAYS['7d'];
  const buckets = [];
  for (let back = days - 1; back >= 0; back -= 1) {
    const start = new Date(today.getTime() - back * DAY_MS);
    buckets.push({ key: istKey(start, 'day'), start });
  }
  const from = buckets[0].start;
  return {
    unit: 'day',
    buckets,
    from,
    to: now,
    previousFrom: new Date(from.getTime() - days * DAY_MS),
    previousTo: from,
  };
}

/** Ids of the people whose calls count: null means everyone (scope "all"). */
async function peopleInScope(actor) {
  if (effectiveScope(actor) === SCOPES.ALL) return null;
  const people = await User.find(scopeFilter(actor, { ownerField: '_id' }))
    .select('_id')
    .lean();
  return people.map((person) => person._id);
}

/** Received leads: per bucket, by source and brand, plus the previous period's total. */
async function receivedStats(leads, range) {
  const [result] = await Lead.aggregate([
    { $match: { $and: [leads, { receivedAt: { $gte: range.previousFrom } }] } },
    {
      $facet: {
        buckets: [
          { $match: { receivedAt: { $gte: range.from } } },
          { $group: { _id: dateKeyExpr('receivedAt', range.unit), count: { $sum: 1 } } },
        ],
        sources: [
          { $match: { receivedAt: { $gte: range.from } } },
          { $group: { _id: '$source', count: { $sum: 1 } } },
          { $sort: { count: -1 } },
        ],
        brands: [
          { $match: { receivedAt: { $gte: range.from } } },
          { $group: { _id: '$brand', count: { $sum: 1 } } },
          { $sort: { count: -1 } },
        ],
        previous: [{ $match: { receivedAt: { $lt: range.previousTo } } }, { $count: 'count' }],
      },
    },
  ]);
  return {
    byBucket: new Map(result.buckets.map((row) => [row._id, row.count])),
    sources: result.sources.map((row) => ({ key: row._id, count: row.count })),
    brands: result.brands.map((row) => ({ key: row._id, count: row.count })),
    previous: result.previous[0]?.count ?? 0,
  };
}

/** Sales and junk closed: per bucket and for the previous period. */
async function closedStats(leads, range) {
  const [result] = await Lead.aggregate([
    { $match: { $and: [leads, { status: { $in: CLOSED }, closedAt: { $gte: range.previousFrom } }] } },
    {
      $facet: {
        buckets: [
          { $match: { closedAt: { $gte: range.from } } },
          {
            $group: {
              _id: dateKeyExpr('closedAt', range.unit),
              sales: { $sum: isSale },
              junk: { $sum: isJunk },
            },
          },
        ],
        previous: [
          { $match: { closedAt: { $lt: range.previousTo } } },
          { $group: { _id: null, sales: { $sum: isSale }, junk: { $sum: isJunk } } },
        ],
      },
    },
  ]);
  return {
    byBucket: new Map(result.buckets.map((row) => [row._id, row])),
    previous: { sales: result.previous[0]?.sales ?? 0, junk: result.previous[0]?.junk ?? 0 },
  };
}

/**
 * Calls (and leads worked) by people in scope. With a brand chosen, only activity on that
 * brand's leads counts.
 */
async function activityStats(people, brand, range) {
  const match = { createdAt: { $gte: range.previousFrom }, type: { $in: HANDLED_TYPES } };
  if (people) match.actor = { $in: people };
  const pipeline = [{ $match: match }];
  if (brand) {
    pipeline.push(
      {
        $lookup: {
          from: Lead.collection.name,
          localField: 'lead',
          foreignField: '_id',
          as: 'leadDoc',
          pipeline: [{ $project: { brand: 1 } }],
        },
      },
      { $match: { 'leadDoc.brand': brand } },
    );
  }
  pipeline.push({
    $facet: {
      buckets: [
        { $match: { createdAt: { $gte: range.from } } },
        { $group: { _id: dateKeyExpr('createdAt', range.unit), calls: { $sum: isCall } } },
      ],
      people: [
        { $match: { createdAt: { $gte: range.from }, actor: { $ne: null } } },
        { $group: { _id: '$actor', calls: { $sum: isCall }, leads: { $addToSet: '$lead' } } },
        { $project: { calls: 1, handled: { $size: '$leads' } } },
      ],
      previous: [
        { $match: { createdAt: { $lt: range.previousTo } } },
        { $group: { _id: null, calls: { $sum: isCall } } },
      ],
    },
  });
  const [result] = await LeadActivity.aggregate(pipeline);
  return {
    byBucket: new Map(result.buckets.map((row) => [row._id, row.calls])),
    byPerson: new Map(result.people.map((row) => [idOf(row._id), row])),
    previous: result.previous[0]?.calls ?? 0,
  };
}

/** Per owner in scope: received, sales and junk in the range (joined with their calls later). */
async function ownerStats(leads, range) {
  const [received, closed] = await Promise.all([
    Lead.aggregate([
      { $match: { $and: [leads, { assignedTo: { $ne: null }, receivedAt: { $gte: range.from } }] } },
      { $group: { _id: '$assignedTo', received: { $sum: 1 } } },
    ]),
    Lead.aggregate([
      {
        $match: {
          $and: [
            leads,
            { assignedTo: { $ne: null }, status: { $in: CLOSED }, closedAt: { $gte: range.from } },
          ],
        },
      },
      { $group: { _id: '$assignedTo', sales: { $sum: isSale }, junk: { $sum: isJunk } } },
    ]),
  ]);
  const rows = new Map();
  const row = (id) => rows.get(id) ?? rows.set(id, { received: 0, sales: 0, junk: 0 }).get(id);
  for (const item of received) row(idOf(item._id)).received = item.received;
  for (const item of closed) Object.assign(row(idOf(item._id)), { sales: item.sales, junk: item.junk });
  return rows;
}

/** The team table: people in scope with the most sales, then the most leads. */
async function teamTable(owners, activity) {
  const ids = new Set([...owners.keys(), ...activity.byPerson.keys()]);
  if (ids.size === 0) return [];
  const users = await User.find({ _id: { $in: [...ids] } })
    .select('name')
    .lean();
  return users
    .map((user) => {
      const id = idOf(user);
      const own = owners.get(id) ?? { received: 0, sales: 0, junk: 0 };
      const work = activity.byPerson.get(id) ?? { calls: 0, handled: 0 };
      return {
        id,
        name: user.name,
        received: own.received,
        handled: work.handled,
        calls: work.calls,
        sales: own.sales,
        conversion: conversionOf(own.sales, own.junk),
      };
    })
    .sort(
      (a, b) =>
        b.sales - a.sales || b.received - a.received || b.calls - a.calls || a.name.localeCompare(b.name),
    )
    .slice(0, TEAM_LIMIT);
}

/** A lead for the short lists: no contact details. */
const listLead = (lead) => ({
  id: idOf(lead),
  name: lead.name,
  brand: lead.brand,
  source: lead.source,
  status: lead.status,
  city: lead.city || null,
  receivedAt: lead.receivedAt,
  nextFollowUpAt: lead.nextFollowUpAt ?? null,
  owner: lead.assignedTo ? { id: idOf(lead.assignedTo), name: lead.assignedTo.name } : null,
});

const LIST_FIELDS = 'name brand source status city receivedAt nextFollowUpAt assignedTo';

/** Everything the dashboard shows, for `range` (today | 7d | 30d | 90d) and an optional brand. */
export async function leadDashboard(actor, { range: rangeKey = '7d', brand } = {}, now = new Date()) {
  const range = rangeBuckets(rangeKey, now);
  // Cast once: aggregate() does not turn the scope's string ids into ObjectIds.
  const scope = Lead.find().cast(Lead, leadScopeFilter(actor));
  const leads = { $and: [scope, { isHistory: { $ne: true } }, ...(brand ? [{ brand }] : [])] };
  const ownScope = effectiveScope(actor) === SCOPES.OWN;
  const today = startOfDayIST(now);
  const tomorrow = new Date(today.getTime() + DAY_MS);
  const openLeads = { $and: [leads, { isOpen: true }] };
  const dueFilter = { $and: [openLeads, { nextFollowUpAt: { $ne: null, $lt: tomorrow } }] };

  const people = await peopleInScope(actor);
  const [received, closed, activity, owners, pipelineRows, dueLeads, overdue, dueToday, recent] =
    await Promise.all([
      receivedStats(leads, range),
      closedStats(leads, range),
      activityStats(people, brand, range),
      ownScope ? null : ownerStats(leads, range),
      Lead.aggregate([{ $match: openLeads }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
      Lead.find(dueFilter)
        .sort({ nextFollowUpAt: 1 })
        .limit(LIST_LIMIT)
        .select(LIST_FIELDS)
        .populate({ path: 'assignedTo', select: 'name' })
        .lean(),
      Lead.countDocuments({ $and: [openLeads, { nextFollowUpAt: { $ne: null, $lt: today } }] }),
      Lead.countDocuments({ $and: [openLeads, { nextFollowUpAt: { $gte: today, $lt: tomorrow } }] }),
      Lead.find(leads)
        .sort({ receivedAt: -1, _id: -1 })
        .limit(LIST_LIMIT)
        .select(LIST_FIELDS)
        .populate({ path: 'assignedTo', select: 'name' })
        .lean(),
    ]);

  const series = range.buckets.map(({ key, start }) => {
    const shut = closed.byBucket.get(key) ?? { sales: 0, junk: 0 };
    return {
      key,
      start,
      received: received.byBucket.get(key) ?? 0,
      calls: activity.byBucket.get(key) ?? 0,
      sales: shut.sales,
      junk: shut.junk,
    };
  });
  const sum = (field) => series.reduce((total, row) => total + row[field], 0);
  const current = { received: sum('received'), calls: sum('calls'), sales: sum('sales'), junk: sum('junk') };

  const pipelineCounts = new Map(pipelineRows.map((row) => [row._id, row.count]));
  const pipeline = LEAD_STATUS_INFO.filter((info) => info.isOpen && !info.retired).map((info) => ({
    status: info.key,
    label: info.label,
    count: pipelineCounts.get(info.key) ?? 0,
  }));

  return {
    range: { key: rangeKey, unit: range.unit, from: range.from, to: range.to },
    brand: brand ?? null,
    scope: effectiveScope(actor),
    kpis: {
      received: { value: current.received, previous: received.previous },
      calls: { value: current.calls, previous: activity.previous },
      sales: { value: current.sales, previous: closed.previous.sales },
      conversion: {
        value: conversionOf(current.sales, current.junk),
        previous: conversionOf(closed.previous.sales, closed.previous.junk),
        closed: current.sales + current.junk,
      },
    },
    series,
    pipeline: { open: pipeline.reduce((total, row) => total + row.count, 0), statuses: pipeline },
    sources: received.sources,
    brands: received.brands,
    team: ownScope ? null : await teamTable(owners, activity),
    followUps: { overdue, dueToday, leads: dueLeads.map(listLead) },
    recent: recent.map(listLead),
  };
}
