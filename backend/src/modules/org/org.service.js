/**
 * Organisation structure: teams (optionally inside a region), users belong to a team and/or region.
 * These are what the `team` and `region` data scopes are based on.
 */
import { PERMISSIONS } from '#constants/permissions.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { diffChanges, recordAudit } from '#modules/audit/audit.service.js';
import { inTeam, otherTeamIds, teamIdsOf } from '#modules/user/user-teams.js';
import { User } from '#modules/user/user.model.js';
import { triggerDistribution } from '#modules/distribution/distribution.service.js';
import { leadWorkerRoleIds } from '#modules/lead/round-robin.service.js';
import { hasPermission } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { Region } from './region.model.js';
import { Team, TEAM_KINDS } from './team.model.js';

const snapshot = (doc) => ({ name: doc.name, isActive: doc.isActive });
const teamSnapshot = (team) => ({
  ...snapshot(team),
  brand: team.brand ?? null,
  leadType: team.leadType ?? 'retail',
  autoAssign: Boolean(team.autoAssign),
  distributionMethod: team.distributionMethod ?? 'round_robin',
});

/** { "<id>": count } from an aggregation grouped by `field`. */
async function countBy(Model, field, match = {}) {
  const rows = await Model.aggregate([
    { $match: { ...match, [field]: { $ne: null } } },
    { $group: { _id: `$${field}`, count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((row) => [String(row._id), row.count]));
}

// ---- Regions ----

/** All regions with how many teams and active users each has. */
export async function listRegions() {
  const [regions, teamCounts, userCounts] = await Promise.all([
    Region.find().sort({ name: 1 }),
    countBy(Team, 'region'),
    countBy(User, 'region', { isActive: true }),
  ]);
  return regions.map((region) => ({
    ...region.toJSON(),
    teamCount: teamCounts.get(region.id) ?? 0,
    userCount: userCounts.get(region.id) ?? 0,
  }));
}

export async function createRegion(actor, { name }, requestInfo) {
  const region = await Region.create({ name });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.REGION_CREATE,
    target: { type: 'region', id: region._id },
    changes: snapshot(region),
    requestInfo,
  });
  return region;
}

export async function updateRegion(actor, regionId, updates, requestInfo) {
  const region = await Region.findById(regionId);
  if (!region) throw ApiError.notFound('Region not found');

  const before = snapshot(region);
  region.set(updates);
  await region.save();

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.REGION_UPDATE,
    target: { type: 'region', id: region._id },
    changes: diffChanges(before, snapshot(region)),
    requestInfo,
  });
  return region;
}

// ---- Teams ----

/**
 * Teams (optionally in one region) with how many active users each has. People who can view
 * users also get each team's active members (name, job title, role), for the Teams page.
 */
export async function listTeams(actor, { regionId } = {}) {
  const filter = regionId ? { region: regionId } : {};
  const withMembers = hasPermission(actor, PERMISSIONS.USER_VIEW);
  const [teams, userCounts, otherCounts, members, workerRoles] = await Promise.all([
    Team.find(filter).sort({ name: 1 }).populate('region', 'name'),
    countBy(User, 'team', { isActive: true }),
    // People who are also in the team (user.otherTeams).
    User.aggregate([
      { $match: { isActive: true, 'otherTeams.0': { $exists: true } } },
      { $unwind: '$otherTeams' },
      { $group: { _id: '$otherTeams.team', count: { $sum: 1 } } },
    ]).then((rows) => new Map(rows.map((row) => [String(row._id), row.count]))),
    withMembers
      ? User.find({ team: { $ne: null }, isActive: true })
          .sort({ name: 1 })
          .select(
            'name title team role inRotation lastAutoAssignedAt distributionWeight rotationPass rotationTeam otherTeams',
          )
          .populate('role', 'name')
          .lean()
      : [],
    withMembers ? leadWorkerRoleIds() : [],
  ]);
  const workerRoleSet = new Set(workerRoles.map(String));

  const membersByTeam = new Map();
  for (const user of members) {
    const mainTeam = String(user.team);
    const turns = new Map((user.otherTeams ?? []).map((entry) => [String(entry.team), entry.pass]));
    if (String(user.rotationTeam ?? '') === mainTeam) turns.set(mainTeam, user.rotationPass);
    const member = {
      id: String(user._id),
      name: user.name,
      title: user.title ?? null,
      role: user.role ? { id: String(user.role._id), name: user.role.name } : null,
      // Round robin: can this person be given leads, are they in the rotation, when did they last get one.
      canTakeLeads: Boolean(user.role && workerRoleSet.has(String(user.role._id))),
      inRotation: user.inRotation !== false,
      lastAutoAssignedAt: user.lastAutoAssignedAt ?? null,
      weight: user.distributionWeight ?? 1,
      // All their teams: the main one, and the ones they are also in.
      mainTeamId: mainTeam,
      otherTeamIds: otherTeamIds(user),
    };
    for (const key of teamIdsOf(user)) {
      if (!membersByTeam.has(key)) membersByTeam.set(key, []);
      // Fair-turn counter in this team (lowest goes next); null = joins at the team's lowest.
      membersByTeam.get(key).push({ ...member, turn: turns.get(key) ?? null });
    }
  }

  return teams.map((team) => ({
    ...team.toJSON(),
    userCount: (userCounts.get(team.id) ?? 0) + (otherCounts.get(team.id) ?? 0),
    ...(withMembers && { members: membersByTeam.get(team.id) ?? [] }),
  }));
}

export async function createTeam(
  actor,
  { name, brand, leadType, autoAssign = false, regionId },
  requestInfo,
) {
  let region = null;
  if (regionId) {
    region = await Region.findById(regionId);
    if (!region || !region.isActive) {
      throw ApiError.badRequest('The selected region does not exist or is inactive', {
        code: 'INVALID_REGION',
      });
    }
  }

  const team = await Team.create({
    name,
    brand: brand ?? null,
    ...(leadType && { leadType }),
    autoAssign,
    region: region?._id ?? null,
  });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.TEAM_CREATE,
    target: { type: 'team', id: team._id },
    changes: { ...teamSnapshot(team), region: region?.name ?? null },
    requestInfo,
  });
  return team.populate('region', 'name');
}

export async function updateTeam(actor, teamId, updates, requestInfo) {
  const team = await Team.findById(teamId);
  if (!team) throw ApiError.notFound('Team not found');
  if (team.kind === TEAM_KINDS.IVR_DESK && (updates.brand || updates.isActive === false || updates.region)) {
    throw ApiError.badRequest('The IVR desk cannot be given a brand or region, or switched off.', {
      code: 'IVR_DESK_LOCKED',
    });
  }

  const before = teamSnapshot(team);
  team.set(updates);
  await team.save();
  triggerDistribution(); // e.g. auto-assign just switched on for waiting leads

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.TEAM_UPDATE,
    target: { type: 'team', id: team._id },
    changes: diffChanges(before, teamSnapshot(team)),
    requestInfo,
  });
  return team.populate('region', 'name');
}

/**
 * Changes one member's place in the team's rotation: pause/resume (e.g. while on leave) and their
 * weight in a "weighted" team. Someone resumed rejoins at the team's current turn. Both count for
 * every team they are in.
 */
export async function updateTeamMember(actor, teamId, userId, changes, requestInfo) {
  const current = await User.findOne({ _id: userId, ...inTeam(teamId) }).select(
    'name inRotation distributionWeight',
  );
  if (!current) throw ApiError.notFound('That person is not in this team');

  const set = { ...changes };
  if (changes.inRotation === true && current.inRotation === false) {
    set.rotationPass = null;
    await User.updateOne(
      { _id: userId, 'otherTeams.0': { $exists: true } },
      { $unset: { 'otherTeams.$[].pass': 1 } },
    );
  }
  const user = await User.findByIdAndUpdate(userId, { $set: set }, { returnDocument: 'after' }).select(
    'name inRotation distributionWeight',
  );

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.TEAM_UPDATE,
    target: { type: 'team', id: teamId },
    changes: { member: user.name, ...changes },
    requestInfo,
  });
  if (changes.inRotation === true) triggerDistribution();
  return {
    id: String(user._id),
    name: user.name,
    inRotation: user.inRotation,
    distributionWeight: user.distributionWeight ?? 1,
  };
}
