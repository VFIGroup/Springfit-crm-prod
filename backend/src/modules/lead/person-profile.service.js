/**
 * One salesperson's page: who they are, how today is going, their open pipeline, and how they did
 * over the last week, month or year (with the period before for comparison).
 *
 * Who can open it: the person themself, and anyone whose user scope covers them (team, region or
 * all). Lead numbers are always limited to the viewer's lead scope as well.
 *
 * "Handled" means the person did something on the lead: logged a call, changed its status or added
 * a note. Times are bucketed by India time (IST, no daylight saving).
 */
import mongoose from 'mongoose';
import { LEAD_STATUS_INFO, LEAD_STATUSES } from '#constants/leads.js';
import { startOfDayIST } from '#modules/distribution/office-hours.js';
import { isOnline } from '#modules/notification/presence.js';
import { User } from '#modules/user/user.model.js';
import { scopeFilter } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from './lead-activity.model.js';
import { LEAD_LIST_POPULATE, leadScopeFilter } from './lead.access.js';
import { Lead } from './lead.model.js';
import { toLeadDTO } from './lead.serializer.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60 * 1000;
const TZ = 'Asia/Kolkata';
const LIST_LIMIT = 25;

/** Activity that counts as working a lead (also used by the dashboard). */
export const HANDLED_TYPES = [
  LEAD_ACTIVITY_TYPES.CALL_LOGGED,
  LEAD_ACTIVITY_TYPES.STATUS_CHANGED,
  LEAD_ACTIVITY_TYPES.NOTE,
];
const TIMELINE_TYPES = [
  ...HANDLED_TYPES,
  LEAD_ACTIVITY_TYPES.TRANSFERRED,
  LEAD_ACTIVITY_TYPES.TRANSFER_REQUESTED,
];

export const PROFILE_PERIODS = Object.freeze(['week', 'month', 'year']);

const idOf = (value) => String(value?._id ?? value);
export const istKey = (date, unit) =>
  new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, unit === 'month' ? 7 : 10);

/** Start of the IST month `back` months before the one `now` is in. */
function startOfMonthIST(now, back = 0) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - back, 1) - IST_OFFSET_MS);
}

/** The buckets for a period, oldest first, plus the period's bounds and the one before it. */
export function periodBuckets(period, now = new Date()) {
  if (period === 'year') {
    const buckets = [];
    for (let back = 11; back >= 0; back -= 1) {
      const start = startOfMonthIST(now, back);
      buckets.push({ key: istKey(start, 'month'), start });
    }
    const from = buckets[0].start;
    return { unit: 'month', buckets, from, to: now, previousFrom: startOfMonthIST(now, 23) };
  }
  const days = period === 'month' ? 30 : 7;
  const today = startOfDayIST(now);
  const buckets = [];
  for (let back = days - 1; back >= 0; back -= 1) {
    const start = new Date(today.getTime() - back * DAY_MS);
    buckets.push({ key: istKey(start, 'day'), start });
  }
  const from = buckets[0].start;
  return { unit: 'day', buckets, from, to: now, previousFrom: new Date(from.getTime() - days * DAY_MS) };
}

async function findPerson(actor, userId) {
  if (!mongoose.isValidObjectId(userId)) throw ApiError.notFound('Person not found');
  const self = idOf(userId) === idOf(actor.id);
  const user = await User.findOne(
    self ? { _id: userId } : { $and: [{ _id: userId }, scopeFilter(actor, { ownerField: '_id' })] },
  )
    .select('name title email role team otherTeams region isActive inRotation lastLoginAt createdAt')
    .populate([
      { path: 'role', select: 'name' },
      { path: 'team', select: 'name brand kind' },
      { path: 'otherTeams.team', select: 'name brand' },
      { path: 'region', select: 'name' },
    ])
    .lean();
  if (!user) throw ApiError.notFound('Person not found');
  return user;
}

const KEY_FORMATS = { month: '%Y-%m', day: '%Y-%m-%d', hour: '%H' };

/** Groups a date field into IST buckets: month "2026-12", day "2026-12-19" or hour "09". */
export const dateKeyExpr = (field, unit) => ({
  $dateToString: { date: `$${field}`, format: KEY_FORMATS[unit] ?? KEY_FORMATS.day, timezone: TZ },
});

/** Activity counts per bucket: handled leads (distinct) and calls. */
async function activitySeries(userId, from, unit) {
  const rows = await LeadActivity.aggregate([
    { $match: { actor: userId, createdAt: { $gte: from }, type: { $in: HANDLED_TYPES } } },
    {
      $group: {
        _id: dateKeyExpr('createdAt', unit),
        leads: { $addToSet: '$lead' },
        calls: { $sum: { $cond: [{ $eq: ['$type', LEAD_ACTIVITY_TYPES.CALL_LOGGED] }, 1, 0] } },
      },
    },
  ]);
  return new Map(rows.map((row) => [row._id, { handled: row.leads.length, calls: row.calls }]));
}

/** Per bucket: leads they received, and leads closed as sale / junk. */
async function leadSeries(scope, userId, from, unit) {
  const [received, closed] = await Promise.all([
    Lead.aggregate([
      { $match: { $and: [scope, { assignedTo: userId, assignedAt: { $gte: from } }] } },
      { $group: { _id: dateKeyExpr('assignedAt', unit), count: { $sum: 1 } } },
    ]),
    Lead.aggregate([
      {
        $match: {
          $and: [
            scope,
            {
              assignedTo: userId,
              closedAt: { $gte: from },
              status: { $in: [LEAD_STATUSES.SALE, LEAD_STATUSES.JUNK] },
            },
          ],
        },
      },
      {
        $group: {
          _id: dateKeyExpr('closedAt', unit),
          sales: { $sum: { $cond: [{ $eq: ['$status', LEAD_STATUSES.SALE] }, 1, 0] } },
          junk: { $sum: { $cond: [{ $eq: ['$status', LEAD_STATUSES.JUNK] }, 1, 0] } },
        },
      },
    ]),
  ]);
  return {
    received: new Map(received.map((row) => [row._id, row.count])),
    closed: new Map(closed.map((row) => [row._id, row])),
  };
}

/** Totals for [from, to): what the stat tiles and their "vs before" deltas show. */
async function totals(scope, userId, from, to) {
  const range = { $gte: from, $lt: to };
  const [received, closed, activity] = await Promise.all([
    Lead.countDocuments({ $and: [scope, { assignedTo: userId, assignedAt: range }] }),
    Lead.aggregate([
      {
        $match: {
          $and: [
            scope,
            {
              assignedTo: userId,
              closedAt: range,
              status: { $in: [LEAD_STATUSES.SALE, LEAD_STATUSES.JUNK] },
            },
          ],
        },
      },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    LeadActivity.aggregate([
      { $match: { actor: userId, createdAt: range, type: { $in: HANDLED_TYPES } } },
      {
        $group: {
          _id: null,
          leads: { $addToSet: '$lead' },
          calls: { $sum: { $cond: [{ $eq: ['$type', LEAD_ACTIVITY_TYPES.CALL_LOGGED] }, 1, 0] } },
        },
      },
    ]),
  ]);
  const byStatus = new Map(closed.map((row) => [row._id, row.count]));
  const sales = byStatus.get(LEAD_STATUSES.SALE) ?? 0;
  const junk = byStatus.get(LEAD_STATUSES.JUNK) ?? 0;
  return {
    received,
    handled: activity[0]?.leads.length ?? 0,
    calls: activity[0]?.calls ?? 0,
    sales,
    junk,
    conversion: sales + junk > 0 ? Math.round((sales / (sales + junk)) * 1000) / 10 : null,
  };
}

function describeActivity(activity) {
  const data = activity.data ?? {};
  switch (activity.type) {
    case LEAD_ACTIVITY_TYPES.CALL_LOGGED:
      return { kind: 'call', outcome: data.outcome ?? null, attempt: data.attempt ?? null };
    case LEAD_ACTIVITY_TYPES.STATUS_CHANGED:
      return { kind: 'status', from: data.from ?? null, to: data.to ?? null };
    case LEAD_ACTIVITY_TYPES.NOTE:
      return { kind: 'note' };
    case LEAD_ACTIVITY_TYPES.TRANSFERRED:
      return { kind: 'transfer', to: data.to?.name ?? null };
    default:
      return { kind: 'transfer_request', to: data.to?.name ?? null };
  }
}

/** Everything the profile page shows, for `period` = week | month | year. */
export async function personProfile(actor, userId, { period = 'week' } = {}, now = new Date()) {
  const person = await findPerson(actor, userId);
  const personId = person._id;
  // Cast once: aggregate() does not turn the scope's string ids into ObjectIds.
  const scope = Lead.find().cast(Lead, leadScopeFilter(actor));
  // Same shape as the Leads list, so the profile shows them in the same table.
  const toLead = (lead) => toLeadDTO(lead, actor);
  const mine = (extra) => ({ $and: [scope, { assignedTo: personId }, extra] });

  const today = startOfDayIST(now);
  const tomorrow = new Date(today.getTime() + DAY_MS);
  const { unit, buckets, from, previousFrom } = periodBuckets(period, now);

  const [
    todayActivity,
    receivedToday,
    salesToday,
    pipelineRows,
    overdue,
    dueTodayCount,
    dueToday,
    current,
    previous,
    activityByBucket,
    leadsByBucket,
    sourceMix,
    brandMix,
    recent,
  ] = await Promise.all([
    LeadActivity.find({ actor: personId, createdAt: { $gte: today }, type: { $in: HANDLED_TYPES } })
      .sort({ createdAt: -1 })
      .select('lead type')
      .lean(),
    Lead.countDocuments(mine({ assignedAt: { $gte: today } })),
    Lead.countDocuments(mine({ status: LEAD_STATUSES.SALE, closedAt: { $gte: today } })),
    Lead.aggregate([
      { $match: mine({ isOpen: true, isHistory: { $ne: true } }) },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    Lead.countDocuments(mine({ isOpen: true, nextFollowUpAt: { $ne: null, $lt: today } })),
    Lead.countDocuments(mine({ isOpen: true, nextFollowUpAt: { $gte: today, $lt: tomorrow } })),
    Lead.find(mine({ isOpen: true, nextFollowUpAt: { $ne: null, $lt: tomorrow } }))
      .sort({ nextFollowUpAt: 1 })
      .limit(LIST_LIMIT)
      .populate(LEAD_LIST_POPULATE)
      .lean(),
    totals(scope, personId, from, now),
    totals(scope, personId, previousFrom, from),
    activitySeries(personId, from, unit),
    leadSeries(scope, personId, from, unit),
    Lead.aggregate([
      { $match: mine({ assignedAt: { $gte: from } }) },
      { $group: { _id: '$source', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    Lead.aggregate([
      { $match: mine({ assignedAt: { $gte: from } }) },
      { $group: { _id: '$brand', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    LeadActivity.find({ actor: personId, type: { $in: TIMELINE_TYPES } })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
  ]);

  // Leads handled today, newest first, limited to ones the viewer may see.
  const handledIds = [...new Set(todayActivity.map((activity) => idOf(activity.lead)))];
  const recentLeadIds = [...new Set(recent.map((activity) => idOf(activity.lead)))];
  const visible = await Lead.find({ $and: [scope, { _id: { $in: [...handledIds, ...recentLeadIds] } }] })
    .populate(LEAD_LIST_POPULATE)
    .lean();
  const visibleById = new Map(visible.map((lead) => [idOf(lead), lead]));

  const pipelineCounts = new Map(pipelineRows.map((row) => [row._id, row.count]));
  const pipeline = LEAD_STATUS_INFO.filter((info) => info.isOpen && !info.retired).map((info) => ({
    status: info.key,
    label: info.label,
    count: pipelineCounts.get(info.key) ?? 0,
  }));

  return {
    person: {
      id: idOf(person),
      name: person.name,
      title: person.title ?? null,
      email: person.email,
      role: person.role?.name ?? null,
      team: person.team
        ? { id: idOf(person.team), name: person.team.name, brand: person.team.brand ?? null }
        : null,
      otherTeams: (person.otherTeams ?? [])
        .filter((entry) => entry.team)
        .map(({ team }) => ({ id: idOf(team), name: team.name, brand: team.brand ?? null })),
      region: person.region ? { id: idOf(person.region), name: person.region.name } : null,
      isActive: person.isActive !== false,
      online: isOnline(personId),
      inRotation: person.inRotation !== false,
      lastLoginAt: person.lastLoginAt ?? null,
      joinedAt: person.createdAt ?? null,
      avatarUrl: null,
      isMe: idOf(person) === idOf(actor.id),
    },
    today: {
      handled: handledIds.length,
      calls: todayActivity.filter((activity) => activity.type === LEAD_ACTIVITY_TYPES.CALL_LOGGED).length,
      received: receivedToday,
      sales: salesToday,
      dueToday: dueTodayCount,
      overdue,
    },
    pipeline: { open: pipeline.reduce((sum, row) => sum + row.count, 0), statuses: pipeline },
    period: {
      key: period,
      unit,
      from,
      totals: current,
      previous,
      series: buckets.map(({ key, start }) => {
        const activity = activityByBucket.get(key) ?? {};
        const closed = leadsByBucket.closed.get(key) ?? {};
        return {
          key,
          start,
          received: leadsByBucket.received.get(key) ?? 0,
          handled: activity.handled ?? 0,
          calls: activity.calls ?? 0,
          sales: closed.sales ?? 0,
          junk: closed.junk ?? 0,
        };
      }),
      sources: sourceMix.map((row) => ({ key: row._id, count: row.count })),
      brands: brandMix.map((row) => ({ key: row._id, count: row.count })),
    },
    lists: {
      handledToday: handledIds
        .map((id) => visibleById.get(id))
        .filter(Boolean)
        .slice(0, LIST_LIMIT)
        .map(toLead),
      dueToday: dueToday.map(toLead),
    },
    activity: recent
      .filter((activity) => visibleById.has(idOf(activity.lead)))
      .map((activity) => ({
        id: idOf(activity),
        at: activity.createdAt,
        lead: { id: idOf(activity.lead), name: visibleById.get(idOf(activity.lead)).name },
        ...describeActivity(activity),
      })),
  };
}
