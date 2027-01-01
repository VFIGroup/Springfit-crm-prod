/**
 * Automatic lead distribution: the one place that shares waiting leads out to people.
 *
 * - Off by default. When a Super Admin switches it on with a start date, waiting leads that
 *   enquired on or after that date are distributed (older leads and History imports never are).
 * - Runs only inside office hours (IST). Leads arriving at night wait for the next shift.
 * - Each lead goes to its brand's team (active, auto-assign on), then to a member chosen by the
 *   team's method (see lead/round-robin.service.js): optionally only people who are online, and
 *   never people at the open-lead limit. A brand can also have a Hotel team: its hotel leads go
 *   there instead (without one, they go to the brand's team like any other lead).
 * - Leads that can't be placed stay waiting with a reason (no_team / no_members / nobody_online /
 *   all_at_cap) and are retried every cycle.
 * - Dry run (while switched off): each new lead is "routed" in memory and shown live, but nothing
 *   is assigned.
 *
 * A cycle runs right after a lead arrives, when settings change, and every 30 s (server.js).
 * Cycles never overlap in this process, and each assignment is an atomic "only if still
 * unassigned" update, so a lead is never given twice. With several API processes, add a lease
 * (e.g. a lockUntil field on the settings document) before running cycles in more than one.
 */
import { logger } from '#config/logger.js';
import { LEAD_BRANDS, LEAD_SOURCE_INFO, LEAD_SOURCES, LEAD_TYPES, notOnIvrDesk } from '#constants/leads.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { diffChanges, recordAudit } from '#modules/audit/audit.service.js';
import { IvrCall } from '#modules/ivr/ivr-call.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import {
  assignFromPool,
  leadWorkerRoleIds,
  loadTeamPool,
  openLeadCounts,
} from '#modules/lead/round-robin.service.js';
import { publishTopic } from '#modules/notification/notification.bus.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { isOnline } from '#modules/notification/presence.js';
import { Team } from '#modules/org/team.model.js';
import { inTeam } from '#modules/user/user-teams.js';
import { User } from '#modules/user/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { inBackground } from '#utils/background-work.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { DISTRIBUTION_OUTCOMES, DistributionEvent } from './distribution-event.model.js';
import { DistributionSettings } from './distribution-settings.model.js';
import { freshStartAt } from '#modules/lead/fresh-start.js';
import { HeldNotice } from './held-notice.model.js';
import { isWithinOfficeHours, nextShiftStart, startOfDayIST } from './office-hours.js';

export const DISTRIBUTION_TOPIC = 'distribution';

const BATCH_SIZE = 200; // leads per brand per cycle (a cycle runs again at once if more are waiting)
const LIVE_EVENTS_PER_CYCLE = 30; // beyond this, assignments are sent as one "burst" event
const QUEUE_MARK_LIMIT = 500;
const LATEST_LEADS = 8;

/** Replaceable clock, so tests can pretend it's night or a weekday morning. */
export const distributionClock = { now: () => new Date() };

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const sourceLabel = (key) => LEAD_SOURCE_INFO.find((source) => source.key === key)?.label ?? key;
const idOf = (value) => (value ? String(value._id ?? value) : null);
const teamRef = (team) => (team ? { id: idOf(team), name: team.name } : null);

/** "Priya S." */
export function shortName(name = '') {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'New lead';
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts.at(-1)[0].toUpperCase()}.`;
}

/** What the live view shows about a lead (Super Admin only). Never contact details. */
const leadLabel = (lead) => ({
  id: idOf(lead),
  name: lead.name,
  label: shortName(lead.name),
  city: lead.city || null,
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
    dryRun: Boolean(settings.dryRun),
    onlineOnly: settings.onlineOnly !== false,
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

/**
 * off | dry_run | live. Leads are assigned at any hour: office hours only decide when people are
 * notified. `nextShiftAt` is set while outside office hours (notifications are held until then).
 */
function statusOf(settings, now) {
  if (!settings.enabled) return { status: settings.dryRun ? 'dry_run' : 'off', nextShiftAt: null };
  return { status: 'live', nextShiftAt: nextShiftStart(settings.officeHours, now) };
}

/** Who can be picked, per the settings. */
const poolOptions = (settings) => ({
  maxOpenPerPerson: settings.maxOpenPerPerson ?? null,
  isOnline: settings.onlineOnly === false ? null : (userId) => isOnline(userId),
});

const auditable = (settings) => {
  const dto = toSettingsDTO(settings);
  return {
    enabled: dto.enabled,
    dryRun: dto.dryRun,
    onlineOnly: dto.onlineOnly,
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
  for (const key of [
    'enabled',
    'dryRun',
    'onlineOnly',
    'startFrom',
    'maxOpenPerPerson',
    'whenNobodyAvailable',
  ]) {
    if (key in changes) set[key] = changes[key];
  }
  if (changes.officeHours) {
    for (const [key, value] of Object.entries(changes.officeHours)) set[`officeHours.${key}`] = value;
  }
  if (turningOn) {
    set.enabledAt = now;
    set.enabledBy = actor.id;
    set.dryRun = false; // practice is over
  }

  await DistributionSettings.updateOne({ key: 'global' }, { $set: set });
  const updated = await getSettings();
  simulation.reset();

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

// IVR desk leads (desk: 'ivr') are shared out by the desk, never here; once handed over to sales
// they are ordinary waiting leads.
const WAITING = { assignedTo: null, isOpen: true, isHistory: false, ...notOnIvrDesk() };

/**
 * Leads waiting to be distributed: enquired on or after the start, or handed over from the IVR
 * desk since then (an older call that the desk qualified today still counts as new). After the
 * fresh start (lead/fresh-start.js), the start is never earlier than that moment.
 */
export const eligibleFilter = (startFrom) => {
  const fresh = freshStartAt();
  const from = fresh && new Date(fresh) > new Date(startFrom) ? fresh : startFrom;
  return {
    ...WAITING,
    $or: [{ lastEnquiryAt: { $gte: from } }, { handedOverAt: { $gte: from } }],
  };
};

const isHotel = (item) => item?.leadType === LEAD_TYPES.HOTEL;

/**
 * Who takes each brand's leads: brand -> { retail, hotel }, each the oldest active team of that
 * lead type with auto-assign on (or null).
 */
async function loadRoutes() {
  const teams = await Team.find({ autoAssign: true, isActive: true, brand: { $ne: null } })
    .sort({ createdAt: 1 })
    .lean();
  const routes = new Map();
  for (const team of teams) {
    const route = routes.get(team.brand) ?? { retail: null, hotel: null };
    const type = isHotel(team) ? 'hotel' : 'retail';
    if (!route[type]) route[type] = team;
    routes.set(team.brand, route);
  }
  return routes;
}

/** The team a lead goes to: its brand's Hotel team for a hotel lead (if there is one), else the brand's team. */
function teamFor(routes, lead) {
  const route = routes.get(lead.brand);
  if (!route) return null;
  return (isHotel(lead) && route.hotel) || route.retail;
}

/**
 * How a brand's waiting leads are shared out: one lane, or two when the brand has a Hotel team
 * (hotel leads to it, every other lead to the brand's team).
 */
function lanesFor(routes, brand, base) {
  const route = routes.get(brand) ?? { retail: null, hotel: null };
  const filter = { ...base, brand };
  if (!route.hotel) return [{ filter, team: route.retail, hotel: null }];
  return [
    { filter: { ...filter, leadType: LEAD_TYPES.HOTEL }, team: route.hotel, hotel: true },
    { filter: { ...filter, leadType: { $ne: LEAD_TYPES.HOTEL } }, team: route.retail, hotel: false },
  ];
}

/**
 * Marks waiting leads that can't be placed, logging only the ones whose reason is new
 * (so a lead waiting all night is logged once, not every 30 seconds).
 */
async function markQueued(filter, reason, team, settings, now) {
  const fresh = await Lead.find({ ...filter, queuedReason: { $ne: reason } })
    .sort({ lastEnquiryAt: 1 })
    .limit(QUEUE_MARK_LIMIT)
    .select('name city brand source')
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
    team: teamRef(team),
    count: fresh.length,
    leads: fresh.slice(0, 8).map(leadLabel),
    at: now,
  });
  return fresh.length;
}

/**
 * One notification per person per cycle. Outside office hours nothing is sent: the leads are
 * counted, and each person gets one summary when the office opens (releaseHeldNotices).
 */
async function notifyReceivers(received, settings, now) {
  const quiet = !isWithinOfficeHours(settings.officeHours, now);
  for (const { leads, team } of received.values()) {
    if (quiet) {
      await HeldNotice.updateOne(
        { user: leads[0].assignee },
        {
          $inc: { count: leads.length },
          $push: { leadIds: { $each: leads.map((lead) => lead.id), $slice: 20 } },
          $setOnInsert: { firstAt: now },
        },
        { upsert: true },
      );
      continue;
    }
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
 * During office hours: sends each person one summary of the leads they were given outside office
 * hours, then forgets them. Runs on the server's distribution timer. Each summary is claimed
 * atomically, so it's sent once even if two passes overlap.
 */
export async function releaseHeldNotices({ now = distributionClock.now() } = {}) {
  const settings = await getSettings();
  if (!isWithinOfficeHours(settings.officeHours, now)) return 0;
  let sent = 0;
  for (;;) {
    const held = await HeldNotice.findOneAndDelete({}, { sort: { firstAt: 1 } }).lean();
    if (!held) return sent;
    if (held.count <= 0) continue;
    const single = held.count === 1;
    await notify([held.user], {
      type: NOTIFICATION_TYPES.LEAD_ASSIGNED,
      title: single
        ? 'You got a new lead outside office hours'
        : `You got ${held.count} new leads outside office hours`,
      body: single ? 'It’s in your Leads list.' : 'They’re in your Leads list.',
      lead: single ? (held.leadIds[0] ?? null) : null,
      data: { count: held.count, leadIds: held.leadIds.map(String), auto: true, held: true },
    });
    sent += 1;
  }
}

/**
 * One pass over the waiting leads. Returns what happened; `more` means leads were left over
 * (batch full) and another pass should run.
 */
export async function runCycle({ now = distributionClock.now() } = {}) {
  const settings = await getSettings();
  if (!settings.enabled || !settings.startFrom) return { ran: false, why: 'off' };

  const routes = await loadRoutes();
  const base = eligibleFilter(settings.startFrom);
  const brandsWaiting = await Lead.distinct('brand', base);

  const received = new Map(); // userId -> { team, leads: [{ id, name, assignee }] }
  const liveAssignments = [];
  let assigned = 0;
  let queued = 0;
  let more = false;

  for (const brand of brandsWaiting) {
    for (const { filter, team } of lanesFor(routes, brand, base)) {
      if (!team) {
        queued += await markQueued(filter, 'no_team', null, settings, now);
        continue;
      }

      const pool = await loadTeamPool(team, poolOptions(settings));
      if (!pool.pick()) {
        queued += await markQueued(filter, pool.reason(), team, settings, now);
        continue;
      }

      const leads = await Lead.find(filter)
        .sort({ lastEnquiryAt: 1, _id: 1 })
        .limit(BATCH_SIZE)
        .select('name city brand source team lastEnquiryAt')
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
        const given = await assignFromPool(lead, entry, team, pool, {
          now,
          via: 'auto_distribution',
          where: notOnIvrDesk(),
        });
        if (!given) continue;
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
          team: teamRef(team),
          assignee: { id: String(entry.id), name: entry.name },
          method: pool.method,
          waitedMs,
          at: now,
        });
      }
      if (events.length > 0) await DistributionEvent.insertMany(events);
      if (blocked) {
        more = false; // the rest of this lane must wait; no point looping
        queued += await markQueued(filter, pool.reason(), team, settings, now);
      }
    }
  }

  // Live view: individual events, then one summary for big catch-ups.
  liveAssignments.slice(0, LIVE_EVENTS_PER_CYCLE).forEach(publish);
  if (liveAssignments.length > LIVE_EVENTS_PER_CYCLE) {
    const rest = liveAssignments.slice(LIVE_EVENTS_PER_CYCLE);
    const perTeam = new Map();
    for (const item of rest) {
      const current = perTeam.get(item.team.id) ?? { ...item.team, count: 0 };
      current.count += 1;
      perTeam.set(item.team.id, current);
    }
    publish({ type: 'burst', count: rest.length, teams: [...perTeam.values()], at: now });
  }
  await notifyReceivers(received, settings, now);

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
  running = inBackground(
    (async () => {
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
    })(),
  );
  return running;
}

// ---------------------------------------------------------------------------------------------
// Dry run
// ---------------------------------------------------------------------------------------------

/** Simulated turns (in memory only), so a dry run shows a believable rotation. */
const simulation = {
  passes: new Map(),
  reset() {
    this.passes.clear();
  },
};

/** Works out who would get `lead` and shows it live. Assigns nothing. */
async function simulate(lead, settings, now) {
  const base = { type: 'lead_simulated', lead: leadLabel(lead), at: now };
  const team = teamFor(await loadRoutes(), lead);
  if (!team) {
    publish({ ...base, reason: 'no_team' });
    return;
  }
  const pool = await loadTeamPool(team, { ...poolOptions(settings), dryRun: true });
  for (const entry of pool.entries) {
    const pass = simulation.passes.get(String(entry.id));
    if (pass !== undefined) entry.pass = pass;
  }
  const entry = pool.pick();
  if (!entry) {
    publish({ ...base, team: teamRef(team), reason: pool.reason() });
    return;
  }
  simulation.passes.set(String(entry.id), entry.pass + 1 / entry.weight);
  publish({
    ...base,
    team: teamRef(team),
    assignee: { id: String(entry.id), name: entry.name },
    method: pool.method,
  });
}

// ---------------------------------------------------------------------------------------------
// Arrivals
// ---------------------------------------------------------------------------------------------

const arrivals = new Set();

async function handleArrival(lead, { reEnquiry }) {
  const settings = await getSettings();
  const now = distributionClock.now();
  const { status, nextShiftAt } = statusOf(settings, now);
  publish({
    type: 'lead_received',
    lead: leadLabel(lead),
    reEnquiry,
    assigned: Boolean(lead.assignedTo),
    status,
    nextShiftAt,
    at: now,
  });
  if (lead.assignedTo) return;
  if (status === 'dry_run') await simulate(lead, settings, now);
  else if (status === 'live') await triggerDistribution();
}

/** Called by lead intake for every new (or re-enquiring) live lead. Never throws. */
export function onLeadReceived(lead, { reEnquiry = false } = {}) {
  const work = handleArrival(lead, { reEnquiry })
    .catch((error) => logger.error({ err: error }, 'Lead distribution arrival failed'))
    .finally(() => arrivals.delete(work));
  arrivals.add(work);
}

/** Resolves once arrivals and cycles in progress have finished (tests). */
export async function distributionIdle() {
  while (arrivals.size > 0 || running) {
    await Promise.all([...arrivals]);
    if (running) await running;
  }
}

// ---------------------------------------------------------------------------------------------
// What the Studio shows
// ---------------------------------------------------------------------------------------------

/** A team's members with their rotation position, presence, load and today's count. */
async function describeTeam(team, settings, assignedToday) {
  const [members, workerRoles, pool] = await Promise.all([
    User.find({ ...inTeam(team._id), isActive: true })
      .sort({ name: 1 })
      .select('name title role inRotation distributionWeight lastAutoAssignedAt otherTeams')
      .populate('role', 'name')
      .lean(),
    leadWorkerRoleIds(),
    loadTeamPool(team, { ...poolOptions(settings), dryRun: true }),
  ]);
  const workers = new Set(workerRoles.map(String));
  const open = await openLeadCounts(members.map((member) => member._id));
  const order = pool.order().map((entry) => String(entry.id));
  const capped = new Set(pool.entries.filter(pool.isAtCap).map((entry) => String(entry.id)));
  const onlineInRotation = pool.entries.filter((entry) => isOnline(entry.id));
  const cap = settings.maxOpenPerPerson ?? null;
  // Someone in several teams: only what they got as part of this one.
  const todayOf = (member) =>
    assignedToday.get(member.otherTeams?.length > 0 ? `${idOf(member)}:${idOf(team)}` : String(member._id)) ??
    0;

  return {
    id: idOf(team),
    name: team.name,
    brand: team.brand,
    leadType: team.leadType ?? LEAD_TYPES.RETAIL,
    autoAssign: Boolean(team.autoAssign),
    isActive: team.isActive,
    method: team.distributionMethod ?? 'round_robin',
    rotationSize: pool.size,
    available: order.length,
    online: onlineInRotation.length,
    // Team load: open leads held by the people online now, against their combined limit.
    openOnline: onlineInRotation.reduce((sum, entry) => sum + (open.get(String(entry.id)) ?? 0), 0),
    capacity: cap ? cap * onlineInRotation.length : null,
    assignedToday: members.reduce((sum, member) => sum + todayOf(member), 0),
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
        online: isOnline(member._id),
        weight: member.distributionWeight ?? 1,
        open: open.get(id) ?? 0,
        assignedToday: todayOf(member),
        position: position === -1 ? null : position + 1,
        isNext: position === 0,
        atCap: capped.has(id),
        lastAutoAssignedAt: member.lastAutoAssignedAt ?? null,
      };
    }),
  };
}

/** Where a recent lead stands now, for the Live activity list. */
function arrivalState(lead, settings, status) {
  if (lead.assignedTo) {
    return {
      state: 'assigned',
      assignee: { id: idOf(lead.assignedTo), name: lead.assignedTo.name },
      team: teamRef(lead.team),
      auto: !lead.assignedBy,
    };
  }
  const team = teamRef(lead.team);
  if (status === 'off' || status === 'dry_run') return { state: 'held', reason: 'off', team };
  const newest = Math.max(new Date(lead.lastEnquiryAt).getTime(), new Date(lead.handedOverAt ?? 0).getTime());
  if (settings.startFrom && newest < new Date(settings.startFrom).getTime()) {
    return { state: 'held', reason: 'before_start', team };
  }
  if (status === 'outside_hours') return { state: 'held', reason: 'outside_hours', team };
  if (lead.queuedReason) return { state: 'waiting', reason: lead.queuedReason, team };
  return { state: 'routing', team };
}

/** Light status for the sidebar badge and the Leads banner. */
export async function getStatus() {
  const settings = await getSettings();
  return { settings: toSettingsDTO(settings), ...statusOf(settings, distributionClock.now()) };
}

/** Everything the Studio needs, in one request. */
export async function getOverview() {
  const now = distributionClock.now();
  const settings = await getSettings();
  const { status, nextShiftAt } = statusOf(settings, now);
  const today = startOfDayIST(now);
  const startFrom = settings.startFrom ?? null;

  const [
    teams,
    routes,
    receivedBySource,
    waitingTotal,
    oldestWaiting,
    newHeld,
    reasonRows,
    assignedRows,
    latest,
    ivrCallsToday,
  ] = await Promise.all([
    Team.find({ brand: { $ne: null }, isActive: true })
      .sort({ createdAt: 1 })
      .lean(),
    loadRoutes(),
    Lead.aggregate([
      // IVR calls are counted on the IVR desk (handed-over ones too), not as incoming here.
      {
        $match: {
          isHistory: false,
          source: { $ne: LEAD_SOURCES.IVR },
          receivedAt: { $gte: today },
        },
      },
      { $group: { _id: '$source', count: { $sum: 1 } } },
    ]),
    Lead.countDocuments(WAITING),
    Lead.findOne(WAITING).sort({ lastEnquiryAt: 1 }).select('lastEnquiryAt').lean(),
    startFrom ? Lead.countDocuments(eligibleFilter(startFrom)) : 0,
    Lead.aggregate([
      { $match: { ...(startFrom ? eligibleFilter(startFrom) : WAITING), queuedReason: { $ne: null } } },
      { $group: { _id: { brand: '$brand', reason: '$queuedReason' }, count: { $sum: 1 } } },
    ]),
    DistributionEvent.aggregate([
      { $match: { outcome: DISTRIBUTION_OUTCOMES.ASSIGNED, at: { $gte: today } } },
      {
        $group: {
          _id: { assignee: '$assignee', brand: '$brand', team: '$team' },
          count: { $sum: 1 },
          waited: { $sum: '$waitedMs' },
        },
      },
    ]),
    Lead.find({ isHistory: false, ...notOnIvrDesk() })
      .sort({ lastEnquiryAt: -1, _id: -1 })
      .limit(LATEST_LEADS)
      .select('name city brand source lastEnquiryAt handedOverAt assignedTo assignedBy team queuedReason')
      .populate([
        { path: 'assignedTo', select: 'name' },
        { path: 'team', select: 'name' },
      ])
      .lean(),
    IvrCall.countDocuments({ startedAt: { $gte: today } }), // they go to the IVR desk, not the router
  ]);

  const assignedToday = new Map(); // by person, and by "person:team"
  const assignedByBrand = new Map();
  let assignedTotal = 0;
  let waitedTotal = 0;
  for (const row of assignedRows) {
    const user = String(row._id.assignee);
    for (const key of [user, `${user}:${String(row._id.team)}`]) {
      assignedToday.set(key, (assignedToday.get(key) ?? 0) + row.count);
    }
    assignedByBrand.set(row._id.brand, (assignedByBrand.get(row._id.brand) ?? 0) + row.count);
    assignedTotal += row.count;
    waitedTotal += row.waited ?? 0;
  }

  const reasonsByBrand = new Map();
  const reasons = {};
  for (const row of reasonRows) {
    const entry = reasonsByBrand.get(row._id.brand) ?? {};
    entry[row._id.reason] = (entry[row._id.reason] ?? 0) + row.count;
    reasonsByBrand.set(row._id.brand, entry);
    reasons[row._id.reason] = (reasons[row._id.reason] ?? 0) + row.count;
  }

  const describedTeams = await Promise.all(teams.map((team) => describeTeam(team, settings, assignedToday)));
  const routed = new Set([...routes.values()].flatMap((route) => [idOf(route.retail), idOf(route.hotel)]));
  const participating = describedTeams.filter((team) => routed.has(team.id));
  const received = new Map(receivedBySource.map((row) => [row._id, row.count]));

  return {
    settings: toSettingsDTO(settings),
    status,
    nextShiftAt,
    serverTime: now,
    today: {
      received: [...received.values()].reduce((sum, count) => sum + count, 0),
      assigned: assignedTotal,
      avgAssignMs: assignedTotal > 0 ? Math.round(waitedTotal / assignedTotal) : null,
    },
    waiting: {
      total: waitingTotal,
      oldestAt: oldestWaiting?.lastEnquiryAt ?? null,
      // Unassigned leads the router would take (from the start date) vs older ones it never will.
      newHeld,
      older: startFrom ? waitingTotal - newHeld : waitingTotal,
      reasons,
    },
    agents: {
      online: participating.reduce((sum, team) => sum + team.online, 0),
      total: participating.reduce((sum, team) => sum + team.rotationSize, 0),
    },
    ivrDesk: { callsToday: ivrCallsToday },
    sources: LEAD_SOURCE_INFO.map((source) => ({
      key: source.key,
      label: sourceLabel(source.key),
      receivedToday: received.get(source.key) ?? 0,
    })),
    brands: LEAD_BRANDS.map((brand) => ({
      key: brand.key,
      label: brand.label,
      teamId: idOf(routes.get(brand.key)?.retail),
      // The brand's Hotel team, if it has one: takes the brand's hotel leads.
      hotelTeamId: idOf(routes.get(brand.key)?.hotel),
      waitingReasons: reasonsByBrand.get(brand.key) ?? {},
      assignedToday: assignedByBrand.get(brand.key) ?? 0,
    })),
    teams: describedTeams,
    latest: latest.map((lead) => ({
      ...leadLabel(lead),
      at: lead.lastEnquiryAt,
      ...arrivalState(lead, settings, status),
    })),
  };
}

/** What switching on from `startFrom` would do right now: one row per lane (see lanesFor). */
export async function previewDistribution({ startFrom }) {
  const settings = await getSettings();
  const filter = eligibleFilter(startFrom);
  const [rows, routes, olderUntouched] = await Promise.all([
    Lead.aggregate([
      { $match: filter },
      {
        $group: {
          _id: { brand: '$brand', hotel: { $eq: ['$leadType', LEAD_TYPES.HOTEL] } },
          count: { $sum: 1 },
        },
      },
    ]),
    loadRoutes(),
    Lead.countDocuments({
      ...WAITING,
      lastEnquiryAt: { $lt: startFrom },
      $or: [{ handedOverAt: null }, { handedOverAt: { $lt: startFrom } }],
    }),
  ]);
  // brand -> { hotel, other }
  const waiting = new Map();
  for (const row of rows) {
    const entry = waiting.get(row._id.brand) ?? { hotel: 0, other: 0 };
    entry[row._id.hotel ? 'hotel' : 'other'] += row.count;
    waiting.set(row._id.brand, entry);
  }

  const describeLane = async ({ key, label, count, team }) => {
    if (!team) {
      return {
        key,
        label,
        waiting: count,
        team: null,
        people: 0,
        online: 0,
        available: 0,
        warning: `No team takes ${label} leads, so they'll wait in the queue.`,
      };
    }
    const pool = await loadTeamPool(team, { ...poolOptions(settings), dryRun: true });
    const available = pool.order().length;
    const online = pool.entries.filter((entry) => entry.online).length;
    let warning = null;
    if (pool.size === 0) warning = `${team.name} has nobody in its rotation, so these leads will wait.`;
    else if (online === 0)
      warning = `Nobody in ${team.name} is online right now. Leads wait until someone opens the CRM.`;
    else if (available === 0) warning = `Everyone online in ${team.name} is at the open-lead limit.`;
    return {
      key,
      label,
      waiting: count,
      team: { id: idOf(team), name: team.name, method: team.distributionMethod ?? 'round_robin' },
      people: pool.size,
      online,
      available,
      warning,
    };
  };

  const lanes = LEAD_BRANDS.flatMap((brand) => {
    const counts = waiting.get(brand.key) ?? { hotel: 0, other: 0 };
    return lanesFor(routes, brand.key, filter).map(({ team, hotel }) => {
      if (hotel === null)
        return { key: brand.key, label: brand.label, count: counts.hotel + counts.other, team };
      return hotel
        ? { key: `${brand.key}:hotel`, label: `${brand.label} hotel`, count: counts.hotel, team }
        : { key: brand.key, label: brand.label, count: counts.other, team };
    });
  });
  const brands = await Promise.all(lanes.map(describeLane));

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
