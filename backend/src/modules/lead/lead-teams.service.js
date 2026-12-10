/**
 * The Leads page's team view, for managers: each team with its people and how many leads each
 * one holds; marking someone absent for the day; and moving an absent person's open leads to
 * their teammates (all to one person, or shared among those present).
 *
 * Moving reuses assignLeads, so it is scoped, logged on every lead's timeline, audited, and the
 * receivers are notified exactly as for a hand-made assignment.
 */
import { LEAD_STATUSES } from '#constants/leads.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { startOfDayIST } from '#modules/distribution/office-hours.js';
import { isOnline } from '#modules/notification/presence.js';
import { TEAM_KINDS, Team } from '#modules/org/team.model.js';
import { User } from '#modules/user/user.model.js';
import { scopeFilter } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { leadScopeFilter } from './lead.access.js';
import { Lead } from './lead.model.js';
import { assignableTeamFilter, assignLeads } from './lead.service.js';
import { isAbsentToday, leadWorkerRoleIds, rotationFilter } from './round-robin.service.js';

const USER_SCOPE_FIELDS = { ownerField: '_id' };
const MOVE_CHUNK = 100; // assignLeads' limit per call
const MAX_SHARE = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

const idOf = (value) => String(value?._id ?? value);
const ACTIVE_LEADS = { isOpen: true, isHistory: { $ne: true } };

/** Teams the actor manages (not the IVR desk), each with its people and their lead counts. */
export async function teamsOverview(actor, now = new Date()) {
  const teamFilter = assignableTeamFilter(actor);
  if (!teamFilter) return { teams: [] };
  const teams = await Team.find({ ...teamFilter, kind: { $ne: TEAM_KINDS.IVR_DESK } })
    .sort({ name: 1 })
    .select('name brand region')
    .populate('region', 'name')
    .lean();
  const teamIds = teams.map((team) => team._id);
  const members = await User.find({
    team: { $in: teamIds },
    isActive: true,
    role: { $in: await leadWorkerRoleIds() },
  })
    .sort({ name: 1 })
    .select('name title team inRotation absentOn')
    .lean();

  const endOfToday = new Date(startOfDayIST(now).getTime() + DAY_MS);
  const scope = leadScopeFilter(actor);
  const [perPerson, waitingPerTeam] = await Promise.all([
    Lead.aggregate([
      {
        $match: { $and: [scope, ACTIVE_LEADS, { assignedTo: { $in: members.map((member) => member._id) } }] },
      },
      {
        $group: {
          _id: '$assignedTo',
          open: { $sum: 1 },
          fresh: { $sum: { $cond: [{ $eq: ['$status', LEAD_STATUSES.NEW] }, 1, 0] } },
          dueToday: {
            $sum: {
              $cond: [
                { $and: [{ $ne: ['$nextFollowUpAt', null] }, { $lt: ['$nextFollowUpAt', endOfToday] }] },
                1,
                0,
              ],
            },
          },
        },
      },
    ]),
    Lead.aggregate([
      { $match: { $and: [scope, ACTIVE_LEADS, { assignedTo: null, team: { $in: teamIds } }] } },
      { $group: { _id: '$team', count: { $sum: 1 } } },
    ]),
  ]);
  const counts = new Map(perPerson.map((row) => [idOf(row._id), row]));
  const waiting = new Map(waitingPerTeam.map((row) => [idOf(row._id), row.count]));

  return {
    teams: teams.map((team) => {
      const people = members
        .filter((member) => idOf(member.team) === idOf(team))
        .map((member) => {
          const row = counts.get(idOf(member)) ?? {};
          return {
            id: idOf(member),
            name: member.name,
            title: member.title ?? null,
            open: row.open ?? 0,
            fresh: row.fresh ?? 0,
            dueToday: row.dueToday ?? 0,
            absentToday: isAbsentToday(member, now),
            inRotation: member.inRotation !== false,
            online: isOnline(member._id),
          };
        });
      return {
        id: idOf(team),
        name: team.name,
        brand: team.brand ?? null,
        region: team.region ? { id: idOf(team.region), name: team.region.name } : null,
        open: people.reduce((sum, person) => sum + person.open, 0),
        waiting: waiting.get(idOf(team)) ?? 0,
        absentToday: people.filter((person) => person.absentToday).length,
        people,
      };
    }),
  };
}

/** A salesperson in a team, within the actor's scope. */
async function teamPerson(actor, userId) {
  const user = await User.findOne({
    $and: [{ _id: userId, isActive: true, team: { $ne: null } }, scopeFilter(actor, USER_SCOPE_FIELDS)],
  })
    .select('name team absentOn')
    .populate('team', 'name kind')
    .lean();
  if (!user || user.team?.kind === TEAM_KINDS.IVR_DESK) {
    throw ApiError.notFound('Person not found in your teams', { code: 'PERSON_NOT_FOUND' });
  }
  return user;
}

const openLeadIds = async (actor, userId) =>
  (
    await Lead.find({ $and: [leadScopeFilter(actor), ACTIVE_LEADS, { assignedTo: userId }] })
      .sort({ lastEnquiryAt: -1 })
      .select('_id')
      .lean()
  ).map((lead) => lead._id);

/** Marks someone absent for today (no new leads today; back tomorrow), or present again. */
export async function setAbsence(actor, userId, absent, requestInfo, now = new Date()) {
  const person = await teamPerson(actor, userId);
  const absentOn = absent ? startOfDayIST(now) : null;
  await User.updateOne({ _id: person._id }, { $set: { absentOn, absentBy: absent ? actor.id : null } });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.USER_UPDATE,
    target: { type: 'user', id: person._id },
    changes: { absentToday: absent },
    requestInfo,
  });
  return {
    id: idOf(person),
    name: person.name,
    absentToday: absent,
    openLeads: (await openLeadIds(actor, person._id)).length,
  };
}

/**
 * Moves every open lead of `userId` to a teammate (`to: 'person'`, with `toUserId`) or shares them
 * evenly among the teammates who are present and taking leads (`to: 'team'`).
 */
export async function moveLeadsFrom(actor, userId, { to, toUserId }, requestInfo, now = new Date()) {
  const person = await teamPerson(actor, userId);
  let target;
  if (to === 'person') {
    if (idOf(toUserId) === idOf(person)) {
      throw ApiError.badRequest('Choose a teammate, not the same person', { code: 'INVALID_ASSIGNEE' });
    }
    const teammate = await User.findOne({
      _id: toUserId,
      team: person.team._id,
      isActive: true,
      role: { $in: await leadWorkerRoleIds() },
    })
      .select('name absentOn')
      .lean();
    if (!teammate) {
      throw ApiError.badRequest(`Choose someone in ${person.team.name}`, { code: 'INVALID_ASSIGNEE' });
    }
    if (isAbsentToday(teammate, now)) {
      throw ApiError.badRequest(`${teammate.name} is absent today too`, { code: 'ASSIGNEE_ABSENT' });
    }
    target = { assigneeId: teammate._id, names: [teammate.name] };
  } else {
    const present = await User.find({
      ...(await rotationFilter(person.team._id, now)),
      _id: { $ne: person._id },
    })
      .select('name')
      .lean();
    if (present.length === 0) {
      throw ApiError.badRequest(`Nobody else in ${person.team.name} is present and taking leads`, {
        code: 'NO_TEAMMATES',
      });
    }
    const people = present.slice(0, MAX_SHARE);
    target =
      people.length === 1
        ? { assigneeId: people[0]._id, names: [people[0].name] }
        : { distributeTo: people.map((member) => member._id), names: people.map((member) => member.name) };
  }

  const ids = await openLeadIds(actor, person._id);
  let moved = 0;
  for (let start = 0; start < ids.length; start += MOVE_CHUNK) {
    const result = await assignLeads(
      actor,
      {
        leadIds: ids.slice(start, start + MOVE_CHUNK),
        ...(target.assigneeId ? { assigneeId: target.assigneeId } : { distributeTo: target.distributeTo }),
      },
      requestInfo,
    );
    moved += result.assigned;
  }
  return { from: { id: idOf(person), name: person.name }, moved, to: target.names };
}
