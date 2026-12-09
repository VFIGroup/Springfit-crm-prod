/**
 * Organisation structure: teams (optionally inside a region), users belong to a team and/or region.
 * These are what the `team` and `region` data scopes are based on.
 */
import { PERMISSIONS } from '#constants/permissions.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { diffChanges, recordAudit } from '#modules/audit/audit.service.js';
import { User } from '#modules/user/user.model.js';
import { hasPermission } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { Region } from './region.model.js';
import { Team } from './team.model.js';

const snapshot = (doc) => ({ name: doc.name, isActive: doc.isActive });
const teamSnapshot = (team) => ({ ...snapshot(team), brand: team.brand ?? null });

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
  const [teams, userCounts, members] = await Promise.all([
    Team.find(filter).sort({ name: 1 }).populate('region', 'name'),
    countBy(User, 'team', { isActive: true }),
    withMembers
      ? User.find({ team: { $ne: null }, isActive: true })
          .sort({ name: 1 })
          .select('name title team role')
          .populate('role', 'name')
          .lean()
      : [],
  ]);

  const membersByTeam = new Map();
  for (const user of members) {
    const key = String(user.team);
    if (!membersByTeam.has(key)) membersByTeam.set(key, []);
    membersByTeam.get(key).push({
      id: String(user._id),
      name: user.name,
      title: user.title ?? null,
      role: user.role ? { id: String(user.role._id), name: user.role.name } : null,
    });
  }

  return teams.map((team) => ({
    ...team.toJSON(),
    userCount: userCounts.get(team.id) ?? 0,
    ...(withMembers && { members: membersByTeam.get(team.id) ?? [] }),
  }));
}

export async function createTeam(actor, { name, brand, regionId }, requestInfo) {
  let region = null;
  if (regionId) {
    region = await Region.findById(regionId);
    if (!region || !region.isActive) {
      throw ApiError.badRequest('The selected region does not exist or is inactive', {
        code: 'INVALID_REGION',
      });
    }
  }

  const team = await Team.create({ name, brand: brand ?? null, region: region?._id ?? null });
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

  const before = teamSnapshot(team);
  team.set(updates);
  await team.save();

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.TEAM_UPDATE,
    target: { type: 'team', id: team._id },
    changes: diffChanges(before, teamSnapshot(team)),
    requestInfo,
  });
  return team.populate('region', 'name');
}
