/**
 * A person's teams. Everyone has one main team (`user.team`: their place in the organisation, which
 * decides what team- and region-scoped roles see). They can also be in other teams
 * (`user.otherTeams`), so one person can take the leads of two brands: they are in each team's
 * rotation, with a separate turn in each, and can be given, transferred and picked up leads there.
 *
 * Other teams never widen what a role can see: a Team Lead still sees their main team's leads only.
 */
import { Team } from '#modules/org/team.model.js';

const idOf = (value) => String(value?._id ?? value);

/** Filter for everyone in a team, as their main team or another one. */
export const inTeam = (teamId) => ({ $or: [{ team: teamId }, { 'otherTeams.team': teamId }] });
export const inAnyTeam = (teamIds) => inTeam({ $in: teamIds });

/** Ids of the teams someone is in besides their main one. */
export const otherTeamIds = (user) => (user?.otherTeams ?? []).map((entry) => idOf(entry.team));

/** Ids of all their teams, the main one first. */
export const teamIdsOf = (user) => (user?.team ? [idOf(user.team), ...otherTeamIds(user)] : []);

/** Their teams ({ _id, name, brand, region }), the main one first. Other teams only while active. */
export async function teamsOf(user) {
  const ids = teamIdsOf(user);
  if (ids.length === 0) return [];
  const teams = await Team.find({ _id: { $in: ids } })
    .select('name brand region isActive')
    .lean();
  const byId = new Map(teams.map((team) => [idOf(team), team]));
  return ids
    .map((id) => byId.get(id))
    .filter((team) => team && (team.isActive || idOf(team) === idOf(user.team)));
}

/** Which of someone's teams a brand's lead belongs to: that brand's team, else their main one. */
export const teamForBrand = (teams, brand) =>
  teams.find((team) => team.brand && team.brand === brand) ?? teams[0] ?? null;

/**
 * Where a brand's lead goes when it is given to this person: { team, region }, with team as
 * { _id, name }. In their main team the region is their own; in another team, that team's.
 */
export async function placementFor(user, brand) {
  const team = teamForBrand(await teamsOf(user), brand);
  if (!team) return { team: null, region: user.region ?? null };
  const isMain = idOf(team) === idOf(user.team);
  return {
    team: { _id: team._id, name: team.name },
    region: (isMain ? user.region : team.region) ?? null,
  };
}
