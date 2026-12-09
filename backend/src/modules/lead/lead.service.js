/**
 * Leads: listing, views, details, timeline, notes, assignment and phone reveal.
 *
 * Every function that touches leads limits itself to the actor's scope (leadScopeFilter),
 * and every lead is serialized with toLeadDTO, which applies phone/email masking.
 */
import { config } from '#config/env.js';
import {
  COUNT_CAP,
  IVR_CALL_RESULTS,
  LEAD_SOURCES,
  LEAD_STATUSES,
  LEAD_VIEWS,
  REENQUIRED_WINDOW_DAYS,
} from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { SCOPES } from '#constants/scopes.js';
import { AUDIT_ACTIONS, AuditLog } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { Team } from '#modules/org/team.model.js';
import { getCachedRole } from '#modules/role/role.cache.js';
import { Role } from '#modules/role/role.model.js';
import { User } from '#modules/user/user.model.js';
import { hasPermission, isInScope, scopeFilter } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { decryptField } from '#utils/field-encryption.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { formatPhone, normalizePhone } from '#utils/phone.js';
import { escapeRegex } from '#utils/string.js';
import { phoneHashFor } from './lead-intake.service.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from './lead-activity.model.js';
import { LEAD_DETAIL_POPULATE, LEAD_LIST_POPULATE, findLeadInScope, leadScopeFilter } from './lead.access.js';
import { Lead } from './lead.model.js';
import { toActivityDTO, toLeadDTO } from './lead.serializer.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const USER_SCOPE_FIELDS = { ownerField: '_id' };
const MAX_UPDATES_COUNT = 99;

const sameId = (a, b) => String(a ?? '') === String(b ?? '');

// ---------------------------------------------------------------------------
// Filters

// Leads being worked on: everything except History (older leads imported once). Leads saved
// before History existed have no isHistory field, hence $ne rather than false.
const ACTIVE = { isHistory: { $ne: true } };

/** Conditions for a named view (the tabs on the Leads page). */
function viewCondition(actor, view) {
  switch (view) {
    case LEAD_VIEWS.HISTORY:
      return { isHistory: true };
    case LEAD_VIEWS.MINE:
      return { ...ACTIVE, assignedTo: actor.id };
    case LEAD_VIEWS.UNASSIGNED:
      return { ...ACTIVE, assignedTo: null };
    case LEAD_VIEWS.NEW:
      return { ...ACTIVE, status: LEAD_STATUSES.NEW };
    case LEAD_VIEWS.REENQUIRED:
      return {
        ...ACTIVE,
        enquiryCount: { $gt: 1 },
        lastEnquiryAt: { $gte: new Date(Date.now() - REENQUIRED_WINDOW_DAYS * DAY_MS) },
      };
    default:
      return ACTIVE;
  }
}

/**
 * Search: a full phone number (exact, via the blind index) or the start of any word of the name.
 * Partial phone numbers can't be searched: numbers are encrypted at rest.
 */
function searchCondition(search) {
  const looksLikePhone = /^[+\d][\d\s()-]{5,}$/.test(search);
  if (looksLikePhone) {
    const phone = normalizePhone(search);
    // An incomplete number matches nothing rather than leaking partial matches.
    return phone ? { phoneHash: phoneHashFor(phone) } : { _id: null };
  }
  return { nameKeys: new RegExp(`^${escapeRegex(search.toLowerCase().replace(/\s+/g, ' '))}`) };
}

/** MyOperator departments seen on IVR leads, for the Department filter. */
export async function ivrDepartments() {
  const names = await Lead.distinct('campaign.name', { source: LEAD_SOURCES.IVR });
  return names.filter(Boolean).sort((a, b) => a.localeCompare(b));
}

/** Full Mongo filter for list/export queries. Always starts with the scope filter. */
export function buildLeadFilter(actor, filters) {
  const conditions = [leadScopeFilter(actor)];
  // Searching "All" also finds History leads: someone calling back should be found either way.
  const searchingAll = filters.search && (filters.view ?? LEAD_VIEWS.ALL) === LEAD_VIEWS.ALL;
  if (!searchingAll) conditions.push(viewCondition(actor, filters.view));
  if (filters.leadIds?.length) conditions.push({ _id: { $in: filters.leadIds } });
  if (filters.search) conditions.push(searchCondition(filters.search));
  if (filters.source) conditions.push({ source: filters.source });
  if (filters.brand) conditions.push({ brand: filters.brand });
  if (filters.status) conditions.push({ status: filters.status });
  if (filters.call) {
    const result = IVR_CALL_RESULTS.find((item) => item.key === filters.call);
    conditions.push({ source: LEAD_SOURCES.IVR, 'campaign.formName': result.formName });
  }
  if (filters.department) conditions.push({ source: LEAD_SOURCES.IVR, 'campaign.name': filters.department });
  if (filters.ownerId) conditions.push({ assignedTo: filters.ownerId });
  if (filters.teamId) conditions.push({ team: filters.teamId });
  if (filters.from || filters.to) {
    const range = {};
    if (filters.from) range.$gte = filters.from;
    if (filters.to) range.$lte = filters.to;
    conditions.push({ receivedAt: range });
  }
  return { $and: conditions };
}

export const sortFor = (sort) =>
  sort === 'oldest' ? { receivedAt: 1, _id: 1 } : { receivedAt: -1, _id: -1 };

/** Exact count up to COUNT_CAP; beyond that the UI shows "10,000+". */
async function cappedCount(filter) {
  const count = await Lead.countDocuments(filter, { limit: COUNT_CAP + 1 });
  return { count: Math.min(count, COUNT_CAP), capped: count > COUNT_CAP };
}

// ---------------------------------------------------------------------------
// Reading

export async function listLeads(actor, query) {
  const { page, limit, sort } = query;
  if (skipFor({ page, limit }) >= COUNT_CAP) {
    throw ApiError.badRequest('That page is too far back. Narrow the filters or search instead.', {
      code: 'PAGE_TOO_DEEP',
    });
  }

  const filter = buildLeadFilter(actor, query);
  const [leads, total] = await Promise.all([
    Lead.find(filter)
      .sort(sortFor(sort))
      .skip(skipFor({ page, limit }))
      .limit(limit)
      .populate(LEAD_LIST_POPULATE)
      .lean(),
    cappedCount(filter),
  ]);

  return {
    leads: leads.map((lead) => toLeadDTO(lead, actor)),
    pagination: { ...paginationMeta({ page, limit }, total.count), totalIsCapped: total.capped },
    // The client asks "anything new since then?" with this, so its own clock doesn't matter.
    serverTime: new Date().toISOString(),
  };
}

/** Counts for each view tab, the sidebar badge, and the "waiting" headline. */
export async function getSummary(actor) {
  const scoped = (condition) => ({ $and: [leadScopeFilter(actor), condition ?? {}] });
  const canAssign = hasPermission(actor, PERMISSIONS.LEAD_ASSIGN);

  // People who assign care about the unassigned queue; everyone else about their own new leads.
  const waitingCondition = canAssign
    ? { ...ACTIVE, assignedTo: null, status: LEAD_STATUSES.NEW }
    : { ...ACTIVE, assignedTo: actor.id, status: LEAD_STATUSES.NEW };

  const views = Object.values(LEAD_VIEWS);
  const [counts, waiting, oldestWaiting] = await Promise.all([
    Promise.all(views.map((view) => cappedCount(scoped(viewCondition(actor, view))))),
    cappedCount(scoped(waitingCondition)),
    Lead.findOne(scoped(waitingCondition)).sort({ receivedAt: 1 }).select('receivedAt').lean(),
  ]);

  return {
    views: Object.fromEntries(views.map((view, index) => [view, counts[index]])),
    waiting: { ...waiting, oldestReceivedAt: oldestWaiting?.receivedAt ?? null },
    serverTime: new Date().toISOString(),
  };
}

/**
 * How many leads matching the current view/filters arrived since `since` (the `serverTime` of the
 * client's last load). Polled by the Leads page for the "new leads" banner.
 *
 * History leads never count: an import adds them now, but they are old leads, not new arrivals.
 * (So the History view always answers 0.)
 */
export async function getUpdates(actor, { since, ...filters }) {
  const filter = buildLeadFilter(actor, filters);
  filter.$and.push(ACTIVE, { createdAt: { $gt: since } });
  const count = await Lead.countDocuments(filter, { limit: MAX_UPDATES_COUNT + 1 });
  return {
    count: Math.min(count, MAX_UPDATES_COUNT),
    capped: count > MAX_UPDATES_COUNT,
    serverTime: new Date().toISOString(),
  };
}

export async function getLead(actor, leadId) {
  const lead = await findLeadInScope(actor, leadId, { populate: LEAD_DETAIL_POPULATE });
  return toLeadDTO(lead, actor, { detail: true });
}

export async function listActivity(actor, leadId, { page, limit }) {
  const lead = await findLeadInScope(actor, leadId);
  const filter = { lead: lead._id };
  const [activities, total] = await Promise.all([
    LeadActivity.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skipFor({ page, limit }))
      .limit(limit)
      .populate('actor', 'name')
      .lean(),
    LeadActivity.countDocuments(filter),
  ]);
  return { activities: activities.map(toActivityDTO), pagination: paginationMeta({ page, limit }, total) };
}

// ---------------------------------------------------------------------------
// Notes

export async function addNote(actor, leadId, { text }) {
  const lead = await findLeadInScope(actor, leadId);
  const activity = await LeadActivity.create({
    lead: lead._id,
    type: LEAD_ACTIVITY_TYPES.NOTE,
    actor: actor.id,
    data: { text },
  });
  await Lead.updateOne({ _id: lead._id }, { $set: { lastActivityAt: activity.createdAt } });
  await activity.populate('actor', 'name');
  return toActivityDTO(activity);
}

// ---------------------------------------------------------------------------
// Assignment

/** Only people who can work leads (see and update them) can be given leads. */
const LEAD_WORKER_PERMISSIONS = [PERMISSIONS.LEAD_VIEW, PERMISSIONS.LEAD_UPDATE];

async function leadWorkerRoleIds() {
  const roles = await Role.find({ permissions: { $all: LEAD_WORKER_PERMISSIONS } })
    .select('_id')
    .lean();
  return roles.map((role) => role._id);
}

/** Teams this actor may hand leads to. */
function assignableTeamFilter(actor) {
  switch (actor.scope) {
    case SCOPES.ALL:
      return { isActive: true };
    case SCOPES.REGION:
      return actor.regionId ? { isActive: true, region: actor.regionId } : null;
    case SCOPES.TEAM:
      return actor.teamId ? { isActive: true, _id: actor.teamId } : null;
    default:
      return null;
  }
}

/** People (with open-lead counts) and teams the actor can assign leads to. */
export async function listAssignees(actor, { search, teamId }) {
  const conditions = [
    scopeFilter(actor, USER_SCOPE_FIELDS),
    { isActive: true, role: { $in: await leadWorkerRoleIds() } },
  ];
  if (teamId) conditions.push({ team: teamId });
  if (search) {
    const pattern = new RegExp(escapeRegex(search), 'i');
    conditions.push({ $or: [{ name: pattern }, { email: pattern }] });
  }

  const teamFilter = assignableTeamFilter(actor);
  const [users, teams] = await Promise.all([
    User.find({ $and: conditions })
      .sort({ name: 1 })
      .limit(50)
      .select('name team region role')
      .populate([
        { path: 'team', select: 'name' },
        { path: 'role', select: 'name' },
      ])
      .lean(),
    teamFilter ? Team.find(teamFilter).sort({ name: 1 }).populate('region', 'name').lean() : [],
  ]);

  const loads = await Lead.aggregate([
    { $match: { assignedTo: { $in: users.map((user) => user._id) }, isOpen: true } },
    { $group: { _id: '$assignedTo', count: { $sum: 1 } } },
  ]);
  const loadById = new Map(loads.map((row) => [String(row._id), row.count]));

  return {
    users: users.map((user) => ({
      id: String(user._id),
      name: user.name,
      role: user.role?.name ?? null,
      team: user.team ? { id: String(user.team._id), name: user.team.name } : null,
      openLeads: loadById.get(String(user._id)) ?? 0,
      isSelf: sameId(user._id, actor.id),
    })),
    teams: teams.map((team) => ({
      id: String(team._id),
      name: team.name,
      region: team.region ? { id: String(team.region._id), name: team.region.name } : null,
    })),
  };
}

/** Checks a person can receive leads from this actor. Returns { id, name, team, region }. */
async function resolveAssignee(actor, userId) {
  const user = await User.findOne({
    $and: [{ _id: userId, isActive: true }, scopeFilter(actor, USER_SCOPE_FIELDS)],
  })
    .select('name team region role')
    .lean();
  const role = user && (await getCachedRole(user.role));
  if (!user || !role || !LEAD_WORKER_PERMISSIONS.every((permission) => role.permissions.has(permission))) {
    throw ApiError.badRequest(
      "That person can't be given leads (inactive, outside your scope, or can't work on leads)",
      {
        code: 'INVALID_ASSIGNEE',
      },
    );
  }
  return { id: user._id, name: user.name, team: user.team ?? null, region: user.region ?? null };
}

async function resolveTeam(actor, teamId) {
  const team = await Team.findOne({ _id: teamId, isActive: true }).select('name region').lean();
  if (!team || !isInScope(actor, { _id: null, team: team._id, region: team.region }, USER_SCOPE_FIELDS)) {
    throw ApiError.badRequest('That team does not exist, is inactive, or is outside your scope', {
      code: 'INVALID_TEAM',
    });
  }
  return team;
}

const describeOwner = (lead) => ({
  user: lead.assignedTo ? { id: String(lead.assignedTo._id), name: lead.assignedTo.name } : null,
  team: lead.team ? { id: String(lead.team._id), name: lead.team.name } : null,
});

/**
 * Assign leads to one person, one team (its queue, no owner), or share them evenly between
 * several people (fewest open leads first). Leads outside the actor's scope are skipped.
 */
export async function assignLeads(actor, { leadIds, assigneeId, teamId, distributeTo }, requestInfo) {
  // Work out the target(s) first, so a bad target fails before anything changes.
  let targets;
  if (teamId) {
    const team = await resolveTeam(actor, teamId);
    targets = [{ kind: 'team', team }];
  } else {
    const ids = assigneeId ? [assigneeId] : distributeTo;
    const people = await Promise.all(ids.map((id) => resolveAssignee(actor, id)));
    if (distributeTo) {
      const loads = await Lead.aggregate([
        { $match: { assignedTo: { $in: people.map((person) => person.id) }, isOpen: true } },
        { $group: { _id: '$assignedTo', count: { $sum: 1 } } },
      ]);
      const loadById = new Map(loads.map((row) => [String(row._id), row.count]));
      people.sort((a, b) => (loadById.get(String(a.id)) ?? 0) - (loadById.get(String(b.id)) ?? 0));
    }
    targets = people.map((person) => ({ kind: 'user', person }));
  }

  const leads = await Lead.find({ $and: [{ _id: { $in: leadIds } }, leadScopeFilter(actor)] })
    .select('assignedTo team region isHistory')
    .populate([
      { path: 'assignedTo', select: 'name' },
      { path: 'team', select: 'name' },
    ])
    .lean();

  const now = new Date();
  const writes = [];
  const activities = [];
  let unchanged = 0;
  let fromHistory = 0;

  leads.forEach((lead, index) => {
    const target = targets[index % targets.length];
    const set =
      target.kind === 'team'
        ? { assignedTo: null, team: target.team._id, region: target.team.region }
        : { assignedTo: target.person.id, team: target.person.team, region: target.person.region };

    const sameOwner = sameId(lead.assignedTo?._id, set.assignedTo) && sameId(lead.team?._id, set.team);
    if (sameOwner) {
      unchanged += 1;
      return;
    }

    // Given to a person, a History lead becomes active work. A team queue keeps it in History.
    const leavesHistory = lead.isHistory && target.kind === 'user';
    if (leavesHistory) fromHistory += 1;

    writes.push({
      updateOne: {
        filter: { _id: lead._id },
        update: {
          $set: {
            ...set,
            assignedAt: now,
            assignedBy: actor.id,
            lastActivityAt: now,
            ...(leavesHistory && { isHistory: false }),
          },
        },
      },
    });
    activities.push({
      lead: lead._id,
      type: LEAD_ACTIVITY_TYPES.ASSIGNED,
      actor: actor.id,
      data: {
        from: describeOwner(lead),
        to:
          target.kind === 'team'
            ? { user: null, team: { id: String(target.team._id), name: target.team.name } }
            : { user: { id: String(target.person.id), name: target.person.name }, team: null },
      },
    });
  });

  if (writes.length > 0) {
    await Lead.bulkWrite(writes, { ordered: false });
    await LeadActivity.insertMany(activities);
  }

  const result = { assigned: writes.length, unchanged, skipped: leadIds.length - leads.length, fromHistory };

  if (leadIds.length > 1) {
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.LEAD_BULK_ASSIGN,
      target: { type: 'lead' },
      changes: {
        ...result,
        to: targets.map((target) =>
          target.kind === 'team' ? { team: String(target.team._id) } : { user: String(target.person.id) },
        ),
      },
      requestInfo,
    });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Phone reveal

/**
 * Returns a lead's full phone number. Every reveal is audited. People without `lead.phone.view`
 * have a limit on how many different leads they can reveal in 24 hours; revealing the same lead
 * again within that window doesn't count twice.
 */
export async function revealPhone(actor, leadId, requestInfo) {
  const lead = await findLeadInScope(actor, leadId);
  const limit = config.leads.phoneRevealDailyLimit;
  const unlimited = hasPermission(actor, PERMISSIONS.LEAD_PHONE_VIEW);

  let remaining = null;
  if (!unlimited) {
    const revealedIds = await AuditLog.distinct('targetId', {
      actor: actor.id,
      action: AUDIT_ACTIONS.LEAD_PHONE_REVEAL,
      createdAt: { $gte: new Date(Date.now() - DAY_MS) },
    });
    const alreadyRevealed = revealedIds.some((id) => sameId(id, lead._id));
    const used = revealedIds.length + (alreadyRevealed ? 0 : 1);
    if (used > limit) {
      throw ApiError.tooManyRequests(
        `You've revealed ${limit} phone numbers in the last 24 hours, the most allowed. Ask a manager if you need more.`,
        { code: 'REVEAL_LIMIT_REACHED' },
      );
    }
    remaining = limit - used;
  }

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.LEAD_PHONE_REVEAL,
    target: { type: 'lead', id: lead._id },
    requestInfo,
  });

  const e164 = decryptField(lead.phoneEnc);
  return { phone: formatPhone(e164), dial: e164, remaining, limit: unlimited ? null : limit };
}
