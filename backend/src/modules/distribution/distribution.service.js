/**
 * Automatic lead distribution: the one place that shares waiting leads out to people.
 *
 * - Off by default. When a Super Admin switches it on with a start date, waiting leads that
 *   enquired on or after that date are distributed (older leads and History imports never are).
 * - Runs only inside office hours (IST). Leads arriving at night wait for the next shift.
 * - Each lead goes to its brand's team (active, auto-assign on), then to a member chosen by the
 *   team's method (see lead/round-robin.service.js), skipping people at the open-lead limit.
 * - Leads that can't be placed stay waiting with a reason (no_team / no_members / all_at_cap)
 *   and are retried every cycle.
 *
 * A cycle runs right after a lead arrives, when settings change, and every 30 s (server.js).
 * Cycles never overlap in this process, and each assignment is an atomic "only if still
 * unassigned" update, so a lead is never given twice. With several API processes, add a lease
 * (e.g. a lockUntil field on the settings document) before running cycles in more than one.
 */
import { LEAD_BRANDS, LEAD_SOURCE_INFO } from '#constants/leads.js';
import { logger } from '#config/logger.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { diffChanges, recordAudit } from '#modules/audit/audit.service.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from '#modules/lead/lead-activity.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import { leadWorkerRoleIds, loadTeamPool, openLeadCounts } from '#modules/lead/round-robin.service.js';
import { publishTopic } from '#modules/notification/notification.bus.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { Team } from '#modules/org/team.model.js';
import { User } from '#modules/user/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { DISTRIBUTION_OUTCOMES, DistributionEvent } from './distribution-event.model.js';
import { DistributionSettings } from './distribution-settings.model.js';
import { isWithinOfficeHours, nextShiftStart, startOfDayIST } from './office-hours.js';

export const DISTRIBUTION_TOPIC = 'distribution';

const BATCH_SIZE = 200; // leads per brand per cycle (a cycle runs again at once if more are waiting)
const LIVE_EVENTS_PER_CYCLE = 30; // beyond this, assignments are sent as one "burst" event
const QUEUE_MARK_LIMIT = 500;
const RECENT_EVENTS = 30;

/** Replaceable clock, so tests can pretend it's night or a weekday morning. */
export const distributionClock = { now: () => new Date() };

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const sourceLabel = (key) => LEAD_SOURCE_INFO.find((source) => source.key === key)?.label ?? key;
const idOf = (value) => (value ? String(value._id ?? value) : null);

/** "Priya S.": enough to follow the live view without showing full customer details. */
export function shortName(name = '') {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'New lead';
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts.at(-1)[0].toUpperCase()}.`;
}

const leadLabel = (lead) => ({
  id: idOf(lead),
  label: shortName(lead.name),
  brand: lead.brand,
  source: lead.source ?? null,
});

const publish = (event) => publishTopic(DISTRIBUTION_TOPIC, { ...event, at: event.at ?? new Date() });

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

export async function getSettings() {
  return DistributionSettings.findOneAndUpdate(
    { key: 'global' },
    { $setOnInsert: { key: 'global' } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  )
    .populate([
      { path: 'enabledBy', select: 'name' },
      { path: 'updatedBy', select: 'name' },
    ])
    .lean();
}

export function toSettingsDTO(settings) {
  return {
    enabled: Boolean(settings.enabled),
    startFrom: settings.startFrom ?? null,
    officeHours: {
      enabled: settings.officeHours?.enabled ?? true,
      days: settings.officeHours?.days ?? [],
      start: settings.officeHours?.start ?? '10:00',
      end: settings.officeHours?.end ?? '19:00',
    },
    maxOpenPerPerson: settings.maxOpenPerPerson ?? null,
    whenNobodyAvailable: settings.whenNobodyAvailable ?? 'central_queue',
    enabledAt: settings.enabledAt ?? null,
    enabledBy: settings.enabledBy?._id
      ? { id: idOf(settings.enabledBy), name: settings.enabledBy.name }
      : null,
    updatedAt: settings.updatedAt ?? null,
    updatedBy: settings.updatedBy?._id
      ? { id: idOf(settings.updatedBy), name: settings.updatedBy.name }
      : null,
  };
}

/** off | live | outside_hours, and when the next shift starts. */
function statusOf(settings, now) {
  if (!settings.enabled) return { status: 'off', nextShiftAt: null };
  if (!isWithinOfficeHours(settings.officeHours, now)) {
    return { status: 'outside_hours', nextShiftAt: nextShiftStart(settings.officeHours, now) };
  }
  return { status: 'live', nextShiftAt: null };
}

const auditable = (settings) => {
  const dto = toSettingsDTO(settings);
  return {
    enabled: dto.enabled,
    startFrom: dto.startFrom ? new Date(dto.startFrom).toISOString() : null,
    officeHours: JSON.stringify(dto.officeHours),
    maxOpenPerPerson: dto.maxOpenPerPerson,
    whenNobodyAvailable: dto.whenNobodyAvailable,
  };
};

export async function updateSettings(actor, changes, requestInfo) {
  const current = await getSettings();
  const turningOn = changes.enabled === true && !current.enabled;
  const startFrom = 'startFrom' in changes ? changes.startFrom : current.startFrom;
  if ((changes.enabled ?? current.enabled) && !startFrom) {
    throw ApiError.badRequest('Pick the date to start distributing from.', { code: 'START_DATE_REQUIRED' });
  }

  const now = distributionClock.now();
  const set = { updatedBy: actor.id };
  for (const key of ['enabled', 'startFrom', 'maxOpenPerPerson', 'whenNobodyAvailable']) {
    if (key in changes) set[key] = changes[key];
  }
  if (changes.officeHours) {
    for (const [key, value] of Object.entries(changes.officeHours)) set[`officeHours.${key}`] = value;
  }
  if (turningOn) {
    set.enabledAt = now;
    set.enabledBy = actor.id;
  }

  await DistributionSettings.updateOne({ key: 'global' }, { $set: set });
  const updated = await getSettings();

  // Starting fresh: waiting leads get their reasons worked out (and shown) again.
  if (turningOn) await Lead.updateMany({ queuedReason: { $ne: null } }, { $set: { queuedReason: null } });

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.DISTRIBUTION_UPDATE,
    target: { type: 'distribution', id: updated._id },
    changes: diffChanges(auditable(current), auditable(updated)),
    requestInfo,
  });

  const dto = toSettingsDTO(updated);
  publish({ type: 'settings_changed', settings: dto, ...statusOf(updated, now) });
  triggerDistribution();
  return dto;
}

// ---------------------------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------------------------

/** Leads waiting to be distributed. */
export const eligibleFilter = (startFrom) => ({
  assignedTo: null,
  isOpen: true,
  isHistory: false,
  lastEnquiryAt: { $gte: startFrom },
});

/** The team that takes each brand's leads: the oldest active team with auto-assign on. */
async function teamsByBrand() {
  const teams = await Team.find({ autoAssign: true, isActive: true, brand: { $ne: null } })
    .sort({ createdAt: 1 })
    .lean();
  const map = new Map();
  for (const team of teams) if (!map.has(team.brand)) map.set(team.brand, team);
  return map;
}

/**
 * Marks waiting leads that can't be placed, logging only the ones whose reason is new
 * (so a lead waiting all night is logged once, not every 30 seconds).
 */
async function markQueued(filter, reason, team, settings, now) {
  const fresh = await Lead.find({ ...filter, queuedReason: { $ne: reason } })
    .sort({ lastEnquiryAt: 1 })
    .limit(QUEUE_MARK_LIMIT)
    .select('name brand source')
    .lean();
  if (fresh.length === 0) return 0;

  const set = { queuedReason: reason };
  if (team && settings.whenNobodyAvailable === 'team_queue') {
    set.team = team._id;
    set.region = team.region ?? null;
  }
  await Lead.updateMany({ _id: { $in: fresh.map((lead) => lead._id) }, assignedTo: null }, { $set: set });
  await DistributionEvent.insertMany(
    fresh.map((lead) => ({
      lead: lead._id,
      brand: lead.brand,
      source: lead.source,
      team: team?._id ?? null,
      outcome: DISTRIBUTION_OUTCOMES.QUEUED,
      reason,
      at: now,
    })),
  );
  publish({
    type: 'lead_queued',
    reason,
    brand: fresh[0].brand,
    team: team ? { id: idOf(team), name: team.name } : null,
    count: fresh.length,
    leads: fresh.slice(0, 8).map(leadLabel),
    at: now,
  });
  return fresh.length;
}

/** Gives one waiting lead to `entry`, if nobody else took it meanwhile. */
async function assignOne(lead, entry, team, pool, now) {
  const result = await Lead.updateOne(
    { _id: lead._id, assignedTo: null, isOpen: true },
    {
      $set: {
        assignedTo: entry.id,
        team: team._id,
        region: entry.region ?? team.region ?? null,
        assignedAt: now,
        assignedBy: null,
        queuedReason: null,
        lastActivityAt: now,
      },
    },
  );
  if (result.modifiedCount === 0) return false;
  await pool.commit(entry, now);
  await LeadActivity.create({
    lead: lead._id,
    type: LEAD_ACTIVITY_TYPES.ASSIGNED,
    actor: null,
    data: {
      from: { user: null, team: lead.team && !sameTeam(lead.team, team) ? { id: idOf(lead.team) } : null },
      to: { user: { id: String(entry.id), name: entry.name }, team: { id: idOf(team), name: team.name } },
      via: 'auto_distribution',
      method: pool.method,
    },
  });
  return true;
}

const sameTeam = (a, b) => idOf(a) === idOf(b);

/** One notification per person per cycle. */
async function notifyReceivers(received) {
  for (const { leads, team } of received.values()) {
    const single = leads.length === 1;
    await notify([leads[0].assignee], {
      type: NOTIFICATION_TYPES.LEAD_ASSIGNED,
      title: single ? `New lead assigned: ${leads[0].name}` : `${leads.length} new leads assigned to you`,
      body: `${brandLabel(team.brand)} · your turn in the ${team.name} rotation`,
      lead: single ? leads[0].id : null,
      data: { count: leads.length, leadIds: leads.slice(0, 20).map((lead) => String(lead.id)), auto: true },
    });
  }
}

/**
 * One pass over the waiting leads. Returns what happened; `more` means leads were left over
 * (batch full) and another pass should run.
 */
export async function runCycle({ now = distributionClock.now() } = {}) {
  const settings = await getSettings();
  if (!settings.enabled || !settings.startFrom) return { ran: false, why: 'off' };
  if (!isWithinOfficeHours(settings.officeHours, now)) return { ran: false, why: 'outside_hours' };

  const teams = await teamsByBrand();
  const base = eligibleFilter(settings.startFrom);
  const brandsWaiting = await Lead.distinct('brand', base);

  const received = new Map(); // userId -> { team, leads: [{ id, name, assignee }] }
  const liveAssignments = [];
  let assigned = 0;
  let queued = 0;
  let more = false;

  for (const brand of brandsWaiting) {
    const filter = { ...base, brand };
    const team = teams.get(brand);
    if (!team) {
      queued += await markQueued(filter, 'no_team', null, settings, now);
      continue;
    }

    const pool = await loadTeamPool(team, { maxOpenPerPerson: settings.maxOpenPerPerson });
    if (!pool.pick()) {
      queued += await markQueued(filter, pool.reason(), team, settings, now);
      continue;
    }

    const leads = await Lead.find(filter)
      .sort({ lastEnquiryAt: 1, _id: 1 })
      .limit(BATCH_SIZE)
      .select('name brand source team lastEnquiryAt')
      .lean();
    if (leads.length === BATCH_SIZE) more = true;

    const events = [];
    let blocked = false;
    for (const lead of leads) {
      const entry = pool.pick();
      if (!entry) {
        blocked = true; // everyone reached the limit during this batch
        break;
      }
      if (!(await assignOne(lead, entry, team, pool, now))) continue;
      assigned += 1;

      const waitedMs = Math.max(0, now - new Date(lead.lastEnquiryAt));
      events.push({
        lead: lead._id,
        brand,
        source: lead.source,
        team: team._id,
        assignee: entry.id,
        outcome: DISTRIBUTION_OUTCOMES.ASSIGNED,
        method: pool.method,
        waitedMs,
        at: now,
      });
      const key = String(entry.id);
      if (!received.has(key)) received.set(key, { team, leads: [] });
      received.get(key).leads.push({ id: lead._id, name: lead.name, assignee: entry.id });
      liveAssignments.push({
        type: 'lead_assigned',
        lead: leadLabel(lead),
        team: { id: idOf(team), name: team.name },
        assignee: { id: String(entry.id), name: entry.name },
        method: pool.method,
        waitedMs,
        at: now,
      });
    }
    if (events.length > 0) await DistributionEvent.insertMany(events);
    if (blocked) {
      more = false; // the rest of this brand must wait; no point looping
      queued += await markQueued(filter, 'all_at_cap', team, settings, now);
    }
  }

  // Live view: individual events, then one summary for big catch-ups.
  liveAssignments.slice(0, LIVE_EVENTS_PER_CYCLE).forEach(publish);
  if (liveAssignments.length > LIVE_EVENTS_PER_CYCLE) {
    const rest = liveAssignments.slice(LIVE_EVENTS_PER_CYCLE);
    const perPerson = new Map();
    for (const item of rest) {
      const current = perPerson.get(item.assignee.id) ?? { ...item.assignee, team: item.team, count: 0 };
      current.count += 1;
      perPerson.set(item.assignee.id, current);
    }
    publish({ type: 'burst', count: rest.length, people: [...perPerson.values()], at: now });
  }
  await notifyReceivers(received);

  if (assigned > 0 || queued > 0) publish({ type: 'cycle', assigned, queued, at: now });
  return { ran: true, assigned, queued, more };
}

let running = null;
let again = false;

/**
 * Runs a cycle soon, without ever running two at once. Returns a promise that settles when
 * the current run (and any run requested meanwhile) has finished. Never rejects.
 */
export function triggerDistribution() {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      let passes = 0;
      do {
        again = false;
        const result = await runCycle();
        if (result.more) again = true;
        passes += 1;
      } while (again && passes < 20);
    } catch (error) {
      logger.error({ err: error }, 'Lead distribution cycle failed');
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Resolves when no cycle is running (tests). */
export const distributionIdle = () => running ?? Promise.resolve();

/** Called by lead intake for every new (or re-enquiring) live lead. */
export function onLeadReceived(lead, { reEnquiry = false } = {}) {
  publish({ type: 'lead_received', lead: leadLabel(lead), reEnquiry });
  if (!lead.assignedTo) triggerDistribution();
}

// ---------------------------------------------------------------------------------------------
// What the Studio shows
// ---------------------------------------------------------------------------------------------

/** A team's members with their rotation position, load and today's count. */
async function describeTeam(team, settings, assignedToday) {
  const [members, workerRoles, pool] = await Promise.all([
    User.find({ team: team._id, isActive: true })
      .sort({ name: 1 })
      .select('name title role inRotation distributionWeight lastAutoAssignedAt')
      .populate('role', 'name')
      .lean(),
    leadWorkerRoleIds(),
    loadTeamPool(team, { maxOpenPerPerson: settings.maxOpenPerPerson, dryRun: true }),
  ]);
  const workers = new Set(workerRoles.map(String));
  const open = await openLeadCounts(members.map((member) => member._id));
  const order = pool.order().map((entry) => String(entry.id));
  const capped = new Set(pool.entries.filter(pool.isAtCap).map((entry) => String(entry.id)));

  return {
    id: idOf(team),
    name: team.name,
    brand: team.brand,
    autoAssign: Boolean(team.autoAssign),
    isActive: team.isActive,
    method: team.distributionMethod ?? 'round_robin',
    rotationSize: pool.size,
    available: order.length,
    members: members.map((member) => {
      const id = String(member._id);
      const position = order.indexOf(id);
      return {
        id,
        name: member.name,
        title: member.title ?? null,
        role: member.role ? { id: idOf(member.role), name: member.role.name } : null,
        canTakeLeads: Boolean(member.role && workers.has(String(member.role._id))),
        inRotation: member.inRotation !== false,
        weight: member.distributionWeight ?? 1,
        open: open.get(id) ?? 0,
        assignedToday: assignedToday.get(id) ?? 0,
        position: position === -1 ? null : position + 1,
        isNext: position === 0,
        atCap: capped.has(id),
        lastAutoAssignedAt: member.lastAutoAssignedAt ?? null,
      };
    }),
  };
}

const populateEvent = [
  { path: 'lead', select: 'name' },
  { path: 'assignee', select: 'name' },
  { path: 'team', select: 'name' },
];

function toEventDTO(event) {
  return {
    id: idOf(event),
    outcome: event.outcome,
    reason: event.reason ?? null,
    brand: event.brand,
    source: event.source ?? null,
    method: event.method ?? null,
    waitedMs: event.waitedMs ?? null,
    lead: event.lead?._id
      ? { id: idOf(event.lead), label: shortName(event.lead.name), name: event.lead.name }
      : null,
    assignee: event.assignee?._id ? { id: idOf(event.assignee), name: event.assignee.name } : null,
    team: event.team?._id ? { id: idOf(event.team), name: event.team.name } : null,
    at: event.at,
  };
}

/** Everything the Studio and the Leads header need, in one request. */
export async function getOverview() {
  const now = distributionClock.now();
  const settings = await getSettings();
  const today = startOfDayIST(now);
  const waitingFrom = settings.enabled && settings.startFrom ? settings.startFrom : today;
  const waitingFilter = {
    assignedTo: null,
    isOpen: true,
    isHistory: false,
    lastEnquiryAt: { $gte: waitingFrom },
  };

  const [teams, routing, receivedBySource, waitingRows, assignedRows, recent] = await Promise.all([
    Team.find({ brand: { $ne: null } })
      .sort({ createdAt: 1 })
      .lean(),
    teamsByBrand(),
    Lead.aggregate([
      { $match: { isHistory: false, receivedAt: { $gte: today } } },
      { $group: { _id: '$source', count: { $sum: 1 } } },
    ]),
    Lead.aggregate([
      { $match: waitingFilter },
      { $group: { _id: { brand: '$brand', reason: '$queuedReason' }, count: { $sum: 1 } } },
    ]),
    DistributionEvent.aggregate([
      { $match: { outcome: DISTRIBUTION_OUTCOMES.ASSIGNED, at: { $gte: today } } },
      {
        $group: {
          _id: { assignee: '$assignee', brand: '$brand' },
          count: { $sum: 1 },
          waited: { $sum: '$waitedMs' },
        },
      },
    ]),
    DistributionEvent.find().sort({ at: -1, _id: -1 }).limit(RECENT_EVENTS).populate(populateEvent).lean(),
  ]);

  const assignedToday = new Map();
  const assignedByBrand = new Map();
  let assignedTotal = 0;
  let waitedTotal = 0;
  for (const row of assignedRows) {
    const user = String(row._id.assignee);
    assignedToday.set(user, (assignedToday.get(user) ?? 0) + row.count);
    assignedByBrand.set(row._id.brand, (assignedByBrand.get(row._id.brand) ?? 0) + row.count);
    assignedTotal += row.count;
    waitedTotal += row.waited ?? 0;
  }

  const waitingByBrand = new Map();
  let waitingTotal = 0;
  for (const row of waitingRows) {
    const entry = waitingByBrand.get(row._id.brand) ?? { total: 0, reasons: {} };
    entry.total += row.count;
    if (row._id.reason) entry.reasons[row._id.reason] = (entry.reasons[row._id.reason] ?? 0) + row.count;
    waitingByBrand.set(row._id.brand, entry);
    waitingTotal += row.count;
  }

  const describedTeams = await Promise.all(
    teams.filter((team) => team.isActive).map((team) => describeTeam(team, settings, assignedToday)),
  );
  const received = new Map(receivedBySource.map((row) => [row._id, row.count]));

  return {
    settings: toSettingsDTO(settings),
    ...statusOf(settings, now),
    serverTime: now,
    today: {
      received: [...received.values()].reduce((sum, count) => sum + count, 0),
      assigned: assignedTotal,
      waiting: waitingTotal,
      waitingSince: waitingFrom,
      avgAssignMs: assignedTotal > 0 ? Math.round(waitedTotal / assignedTotal) : null,
    },
    sources: LEAD_SOURCE_INFO.map((source) => ({
      key: source.key,
      label: sourceLabel(source.key),
      receivedToday: received.get(source.key) ?? 0,
    })),
    brands: LEAD_BRANDS.map((brand) => {
      const team = routing.get(brand.key);
      const waiting = waitingByBrand.get(brand.key) ?? { total: 0, reasons: {} };
      return {
        key: brand.key,
        label: brand.label,
        teamId: team ? idOf(team) : null,
        waiting: waiting.total,
        waitingReasons: waiting.reasons,
        assignedToday: assignedByBrand.get(brand.key) ?? 0,
      };
    }),
    teams: describedTeams,
    recent: recent.map(toEventDTO),
  };
}

/** What switching on from `startFrom` would do right now. */
export async function previewDistribution({ startFrom }) {
  const settings = await getSettings();
  const filter = eligibleFilter(startFrom);
  const [rows, routing, olderUntouched] = await Promise.all([
    Lead.aggregate([{ $match: filter }, { $group: { _id: '$brand', count: { $sum: 1 } } }]),
    teamsByBrand(),
    Lead.countDocuments({
      assignedTo: null,
      isOpen: true,
      isHistory: false,
      lastEnquiryAt: { $lt: startFrom },
    }),
  ]);
  const waiting = new Map(rows.map((row) => [row._id, row.count]));

  const brands = await Promise.all(
    LEAD_BRANDS.map(async (brand) => {
      const count = waiting.get(brand.key) ?? 0;
      const team = routing.get(brand.key);
      if (!team) {
        return {
          key: brand.key,
          label: brand.label,
          waiting: count,
          team: null,
          people: 0,
          available: 0,
          warning: `No team takes ${brand.label} leads, so they'll wait in the queue.`,
        };
      }
      const pool = await loadTeamPool(team, { maxOpenPerPerson: settings.maxOpenPerPerson, dryRun: true });
      const available = pool.order().length;
      let warning = null;
      if (pool.size === 0) warning = `${team.name} has nobody in its rotation, so these leads will wait.`;
      else if (available === 0) warning = `Everyone in ${team.name} is at the open-lead limit.`;
      return {
        key: brand.key,
        label: brand.label,
        waiting: count,
        team: { id: idOf(team), name: team.name, method: team.distributionMethod ?? 'round_robin' },
        people: pool.size,
        available,
        warning,
      };
    }),
  );

  const now = distributionClock.now();
  return {
    startFrom,
    total: brands.reduce((sum, brand) => sum + brand.waiting, 0),
    olderUntouched,
    brands,
    withinOfficeHours: isWithinOfficeHours(settings.officeHours, now),
    nextShiftAt: nextShiftStart(settings.officeHours, now),
  };
}

/** The activity log, newest first. */
export async function listEvents({ page, limit, outcome, brand, teamId, from, to }) {
  const filter = {
    ...(outcome && { outcome }),
    ...(brand && { brand }),
    ...(teamId && { team: teamId }),
    ...((from || to) && { at: { ...(from && { $gte: from }), ...(to && { $lte: to }) } }),
  };
  const [events, total] = await Promise.all([
    DistributionEvent.find(filter)
      .sort({ at: -1, _id: -1 })
      .skip(skipFor({ page, limit }))
      .limit(limit)
      .populate(populateEvent)
      .lean(),
    DistributionEvent.countDocuments(filter),
  ]);
  return { events: events.map(toEventDTO), pagination: paginationMeta({ page, limit }, total) };
}
