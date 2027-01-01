/**
 * The Leads page's team view, for managers: each team with its people and how many leads each
 * one holds, and moving one person's open leads to their teammates (all to one person, or shared
 * among those taking leads). When someone is away, an admin moves their leads by hand.
 *
 * Moving reuses assignLeads, so it is scoped, logged on every lead's timeline, audited, and the
 * receivers are notified exactly as for a hand-made assignment.
 */
import { LEAD_STATUSES } from '#constants/leads.js';
import { startOfDayIST } from '#modules/distribution/office-hours.js';
import { isOnline } from '#modules/notification/presence.js';
import { TEAM_KINDS, Team } from '#modules/org/team.model.js';
import { inAnyTeam, inTeam, otherTeamIds, teamIdsOf } from '#modules/user/user-teams.js';
import { User } from '#modules/user/user.model.js';
import { scopeFilter } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { leadScopeFilter } from './lead.access.js';
import { Lead } from './lead.model.js';
import { assignableTeamFilter, assignLeads } from './lead.service.js';
import { leadWorkerRoleIds, rotationFilter } from './round-robin.service.js';

const USER_SCOPE_FIELDS = { ownerField: '_id' };
const MOVE_CHUNK = 100; // assignLeads' limit per call
const MAX_SHARE = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

const idOf = (value) => String(value?._id ?? value);
const ACTIVE_LEADS = { isOpen: true, isHistory: { $ne: true } };

/**
 * Someone in several teams is listed in each, with that team's leads: another team's row has the
 * leads of that team, and their main team's row has all the rest.
 */
const isInRow = (person, teamId, leadTeam) =>
  idOf(person.team) === teamId ? !otherTeamIds(person).includes(leadTeam) : leadTeam === teamId;
const rowFilter = (person, teamId) => {
  if (idOf(person.team) !== teamId) return { team: teamId };
  const others = otherTeamIds(person);
  return others.length > 0 ? { team: { $nin: others } } : {};
};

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
    ...inAnyTeam(teamIds),
    isActive: true,
    role: { $in: await leadWorkerRoleIds() },
  })
    .sort({ name: 1 })
    .select('name title team otherTeams inRotation')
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
          _id: { person: '$assignedTo', team: '$team' },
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
  const waiting = new Map(waitingPerTeam.map((row) => [idOf(row._id), row.count]));

  return {
    teams: teams.map((team) => {
      const people = members
        .filter((member) => teamIdsOf(member).includes(idOf(team)))
        .map((member) => {
          const rows = perPerson.filter(
            (row) => idOf(row._id.person) === idOf(member) && isInRow(member, idOf(team), idOf(row._id.team)),
          );
          const total = (field) => rows.reduce((sum, row) => sum + row[field], 0);
          return {
            id: idOf(member),
            name: member.name,
            title: member.title ?? null,
            open: total('open'),
            fresh: total('fresh'),
            dueToday: total('dueToday'),
            // Also in another team: their leads are split between the teams' rows.
            severalTeams: otherTeamIds(member).length > 0,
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
        people,
      };
    }),
  };
}

/** A salesperson in a team (`teamId`, or their main one), within the actor's scope. */
async function teamPerson(actor, userId, teamId) {
  const user = await User.findOne({
    $and: [{ _id: userId, isActive: true, team: { $ne: null } }, scopeFilter(actor, USER_SCOPE_FIELDS)],
  })
    .select('name team otherTeams')
    .lean();
  const chosen = user && idOf(teamId ?? user.team);
  const team =
    user && teamIdsOf(user).includes(chosen) ? await Team.findById(chosen).select('name kind').lean() : null;
  if (!team || team.kind === TEAM_KINDS.IVR_DESK) {
    throw ApiError.notFound('Person not found in your teams', { code: 'PERSON_NOT_FOUND' });
  }
  return { person: user, team };
}

const openLeadIds = async (actor, person, team) =>
  (
    await Lead.find({
      $and: [
        leadScopeFilter(actor),
        ACTIVE_LEADS,
        { assignedTo: person._id, ...rowFilter(person, idOf(team)) },
      ],
    })
      .sort({ lastEnquiryAt: -1 })
      .select('_id')
      .lean()
  ).map((lead) => lead._id);

/**
 * Moves every open lead of `userId` to a teammate (`to: 'person'`, with `toUserId`) or shares them
 * evenly among the teammates taking leads (`to: 'team'`). For someone in several teams, `teamId` says
 * which one: only its leads move, to people in it (their main team when left out).
 */
export async function moveLeadsFrom(actor, userId, { to, toUserId, teamId }, requestInfo) {
  const { person, team } = await teamPerson(actor, userId, teamId);
  let target;
  if (to === 'person') {
    if (idOf(toUserId) === idOf(person)) {
      throw ApiError.badRequest('Choose a teammate, not the same person', { code: 'INVALID_ASSIGNEE' });
    }
    const teammate = await User.findOne({
      _id: toUserId,
      ...inTeam(team._id),
      isActive: true,
      role: { $in: await leadWorkerRoleIds() },
    })
      .select('name')
      .lean();
    if (!teammate) {
      throw ApiError.badRequest(`Choose someone in ${team.name}`, { code: 'INVALID_ASSIGNEE' });
    }
    target = { assigneeId: teammate._id, names: [teammate.name] };
  } else {
    const sharers = await User.find({
      ...(await rotationFilter(team._id)),
      _id: { $ne: person._id },
    })
      .select('name')
      .lean();
    if (sharers.length === 0) {
      throw ApiError.badRequest(`Nobody else in ${team.name} is taking leads`, {
        code: 'NO_TEAMMATES',
      });
    }
    const people = sharers.slice(0, MAX_SHARE);
    target =
      people.length === 1
        ? { assigneeId: people[0]._id, names: [people[0].name] }
        : { distributeTo: people.map((member) => member._id), names: people.map((member) => member.name) };
  }

  const ids = await openLeadIds(actor, person, team);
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
