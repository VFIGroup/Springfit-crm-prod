/**
 * Team rotation: decides which member of a team gets the next lead.
 *
 * Methods (team.distributionMethod):
 *   round_robin  equal turns
 *   weighted     turns in proportion to each member's weight (1-5): weight 2 gets two for every one
 *   fewest_open  whoever has the fewest open leads right now (ties: whose turn it is)
 *
 * Turns use a "stride" counter per person (user.rotationPass): the lowest goes next and then moves
 * on by 1/weight (round robin: always 1). Someone who joins the team or is resumed starts at the
 * team's current lowest, so they take their turn without being flooded with leads.
 *
 * Who is in the rotation: active members of the team, not paused (`inRotation`), whose role can
 * work leads (view + update). Optionally, people at the open-lead cap are skipped.
 */
import { PERMISSIONS } from '#constants/permissions.js';
import { Role } from '#modules/role/role.model.js';
import { User } from '#modules/user/user.model.js';
import { startOfDayIST } from '#modules/distribution/office-hours.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from './lead-activity.model.js';
import { Lead } from './lead.model.js';

/** Only people who can work leads (see and update them) can be given leads. */
export const LEAD_WORKER_PERMISSIONS = [PERMISSIONS.LEAD_VIEW, PERMISSIONS.LEAD_UPDATE];

export async function leadWorkerRoleIds() {
  const roles = await Role.find({ permissions: { $all: LEAD_WORKER_PERMISSIONS } })
    .select('_id')
    .lean();
  return roles.map((role) => role._id);
}

/** Filter for the people in a team's rotation (not those marked absent today). */
export async function rotationFilter(teamId, now = new Date()) {
  return {
    team: teamId,
    isActive: true,
    inRotation: true,
    absentOn: { $ne: startOfDayIST(now) },
    role: { $in: await leadWorkerRoleIds() },
  };
}

/** Whether this user was marked absent for today (IST). */
export const isAbsentToday = (user, now = new Date()) =>
  Boolean(user?.absentOn) && new Date(user.absentOn).getTime() === startOfDayIST(now).getTime();

/** { "<userId>": number of open leads } */
export async function openLeadCounts(userIds) {
  if (userIds.length === 0) return new Map();
  const rows = await Lead.aggregate([
    { $match: { assignedTo: { $in: userIds }, isOpen: true } },
    { $group: { _id: '$assignedTo', count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((row) => [String(row._id), row.count]));
}

const sameId = (a, b) => String(a ?? '') === String(b ?? '');
const time = (date) => (date ? new Date(date).getTime() : -1);
const byId = (a, b) => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);

// Turns are fractions (1/3 for weight 3); treat values this close as equal.
const EPSILON = 1e-9;

function compareTurns(a, b) {
  const pass = a.pass - b.pass;
  if (Math.abs(pass) > EPSILON) return pass;
  return time(a.lastAutoAssignedAt) - time(b.lastAutoAssignedAt) || byId(a, b);
}

/**
 * Loads a team's rotation so leads can be picked one after another.
 *
 * @param {object} team                   Team document (needs _id, distributionMethod)
 * @param {object} [options]
 * @param {number|null} [options.maxOpenPerPerson]  skip people with this many open leads (null = no cap)
 * @param {boolean} [options.dryRun]      only look (previews, overview): don't save starting turns
 * @param {(userId) => boolean} [options.isOnline]  only people this says are online can be picked
 */
export async function loadTeamPool(team, { maxOpenPerPerson = null, dryRun = false, isOnline = null } = {}) {
  const method = team.distributionMethod ?? 'round_robin';
  const members = await User.find(await rotationFilter(team._id))
    .select('name team region distributionWeight rotationPass rotationTeam lastAutoAssignedAt')
    .lean();

  const counted = method === 'fewest_open' || Boolean(maxOpenPerPerson);
  const open = counted ? await openLeadCounts(members.map((member) => member._id)) : new Map();

  // Members who already have a turn in this team, and the lowest turn among them.
  const hasTurn = (member) =>
    typeof member.rotationPass === 'number' && sameId(member.rotationTeam, team._id);
  const passes = members.filter(hasTurn).map((member) => member.rotationPass);
  const floor = passes.length > 0 ? Math.min(...passes) : 0;
  const joiners = members.filter((member) => !hasTurn(member)).map((member) => member._id);
  if (joiners.length > 0 && !dryRun) {
    await User.updateMany(
      { _id: { $in: joiners } },
      { $set: { rotationPass: floor, rotationTeam: team._id } },
    );
  }

  const entries = members.map((member) => ({
    id: member._id,
    name: member.name,
    region: member.region ?? null,
    weight: method === 'weighted' ? Math.min(5, Math.max(1, member.distributionWeight ?? 1)) : 1,
    pass: hasTurn(member) ? member.rotationPass : floor,
    open: open.get(String(member._id)) ?? 0,
    lastAutoAssignedAt: member.lastAutoAssignedAt ?? null,
    online: isOnline ? isOnline(member._id) : true,
  }));

  const isAtCap = (entry) => Boolean(maxOpenPerPerson) && entry.open >= maxOpenPerPerson;

  /** Available members, whoever goes next first. */
  function order() {
    const available = entries.filter((entry) => entry.online && !isAtCap(entry));
    return method === 'fewest_open'
      ? available.sort((a, b) => a.open - b.open || compareTurns(a, b))
      : available.sort(compareTurns);
  }

  return {
    method,
    size: entries.length,
    entries,
    order,
    isAtCap,
    /** The next person, or null (then `reason()` says why). */
    pick: () => order()[0] ?? null,
    reason: () => {
      if (entries.length === 0) return 'no_members';
      if (!entries.some((entry) => entry.online)) return 'nobody_online';
      return 'all_at_cap';
    },
    /** Records that `entry` just received a lead. Call only once the lead was really given. */
    async commit(entry, now = new Date()) {
      const step = 1 / entry.weight;
      entry.pass += step;
      entry.open += 1;
      entry.lastAutoAssignedAt = now;
      await User.updateOne(
        { _id: entry.id },
        { $inc: { rotationPass: step }, $set: { lastAutoAssignedAt: now, rotationTeam: team._id } },
      );
    },
  };
}

const idOf = (value) => (value ? String(value._id ?? value) : null);

/**
 * Gives one waiting lead to the person the pool picked, only if nobody else took it meanwhile
 * (atomic), then moves the rotation on and records it on the lead's timeline.
 *
 * @param {object} lead    needs _id and team
 * @param {object} entry   pool.pick()
 * @param {object} team    the team the lead goes to (Team document or lean)
 * @param {object} options { now, via ('auto_distribution' | 'ivr_desk'), where (extra conditions) }
 * @returns {Promise<boolean>} false if the lead was no longer waiting
 */
export async function assignFromPool(lead, entry, team, pool, { now = new Date(), via, where = {} }) {
  const result = await Lead.updateOne(
    { ...where, _id: lead._id, assignedTo: null, isOpen: true },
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
      from: {
        user: null,
        team: lead.team && idOf(lead.team) !== idOf(team) ? { id: idOf(lead.team) } : null,
      },
      to: { user: { id: String(entry.id), name: entry.name }, team: { id: idOf(team), name: team.name } },
      via,
      method: pool.method,
    },
  });
  return true;
}
