/**
 * Round robin: hands a team's leads to its members in turn.
 *
 * "In turn" = the member who has waited longest since their last automatic lead goes next
 * (someone who never had one goes first). Picking and stamping happen in one atomic update, so
 * two leads arriving at the same moment never go to the same person.
 *
 * Who is in the rotation: active members of the team, not paused (`inRotation`), whose role can
 * work leads (view + update). Leads given by hand don't move anyone's place in the queue.
 */
import { PERMISSIONS } from '#constants/permissions.js';
import { Team } from '#modules/org/team.model.js';
import { Role } from '#modules/role/role.model.js';
import { User } from '#modules/user/user.model.js';

/** Only people who can work leads (see and update them) can be given leads. */
export const LEAD_WORKER_PERMISSIONS = [PERMISSIONS.LEAD_VIEW, PERMISSIONS.LEAD_UPDATE];

export async function leadWorkerRoleIds() {
  const roles = await Role.find({ permissions: { $all: LEAD_WORKER_PERMISSIONS } })
    .select('_id')
    .lean();
  return roles.map((role) => role._id);
}

/** Filter for the people in a team's rotation. */
export async function rotationFilter(teamId) {
  return { team: teamId, isActive: true, inRotation: true, role: { $in: await leadWorkerRoleIds() } };
}

/**
 * The next person in the team's rotation, stamped as having just received a lead.
 * @returns {Promise<{ _id, name, team, region } | null>} null when nobody is available
 */
export async function nextMember(teamId) {
  return User.findOneAndUpdate(
    await rotationFilter(teamId),
    { $set: { lastAutoAssignedAt: new Date() } },
    { sort: { lastAutoAssignedAt: 1, _id: 1 }, returnDocument: 'after', projection: 'name team region' },
  ).lean();
}

/**
 * Where a new lead from an integration lands:
 *   - the brand's team has auto-assign on and someone is available -> that person
 *   - the brand's team has auto-assign on but nobody is available  -> the team's queue
 *   - otherwise                                                    -> the central queue
 * @returns {Promise<{ assignedTo, team, region, assigneeName? }>}
 */
export async function placementForNewLead(brand) {
  const team = await Team.findOne({ brand, autoAssign: true, isActive: true })
    .sort({ createdAt: 1 })
    .select('region')
    .lean();
  if (!team) return { assignedTo: null, team: null, region: null };

  const member = await nextMember(team._id);
  if (!member) return { assignedTo: null, team: team._id, region: team.region ?? null };
  return {
    assignedTo: member._id,
    team: team._id,
    region: member.region ?? team.region ?? null,
    assigneeName: member.name,
  };
}
