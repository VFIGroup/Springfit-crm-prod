/**
 * The IVR desk: one team (kind 'ivr_desk') whose members work IVR leads apart from the Leads tab.
 *
 * - Created on first use, so a fresh database (or a test) needs no setup.
 * - Members are the users whose team is the desk. Being a member grants the computed permission
 *   `ivr.desk.work` (see authenticate.js); `ivr.desk.manage` (a role permission) runs the desk.
 */
import { COMPUTED_PERMISSIONS, PERMISSIONS } from '#constants/permissions.js';
import { Team, TEAM_KINDS } from '#modules/org/team.model.js';
import { hasPermission } from '#utils/access-control.js';

const DUPLICATE_KEY = 11000;
const DESK_NAME = 'IVR desk';

let cachedId = null;

/** The desk team (lean), created if missing. */
export async function getIvrDesk() {
  const filter = { kind: TEAM_KINDS.IVR_DESK };
  try {
    const desk = await Team.findOneAndUpdate(
      filter,
      { $setOnInsert: { kind: TEAM_KINDS.IVR_DESK, name: DESK_NAME, autoAssign: true, onlineOnly: true } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    ).lean();
    cachedId = String(desk._id);
    return desk;
  } catch (error) {
    if (error.code !== DUPLICATE_KEY) throw error;
    // Created by a parallel call, or a team named "IVR desk" already exists: adopt it.
    const existing =
      (await Team.findOne(filter).lean()) ??
      (await Team.findOneAndUpdate(
        { name: DESK_NAME, region: null },
        { $set: { kind: TEAM_KINDS.IVR_DESK, brand: null } },
        { returnDocument: 'after', collation: { locale: 'en', strength: 2 } },
      ).lean());
    cachedId = String(existing._id);
    return existing;
  }
}

/** The desk team's id (cached after the first lookup; the desk is never deleted). */
export async function ivrDeskId() {
  if (!cachedId) await getIvrDesk();
  return cachedId;
}

/** Tests: forget the cached id (each test file has its own database). */
export function resetIvrDeskCache() {
  cachedId = null;
}

/** Is this user (req.user, or a user document) a member of the desk? */
export async function isIvrDeskMember(user) {
  const teamId = user.teamId ?? (user.team ? String(user.team._id ?? user.team) : null);
  return Boolean(teamId) && teamId === (await ivrDeskId());
}

export const canManageIvrDesk = (actor) => hasPermission(actor, PERMISSIONS.IVR_DESK_MANAGE);

/** Can this person open and work IVR desk leads? */
export const canUseIvrDesk = (actor) =>
  canManageIvrDesk(actor) || hasPermission(actor, COMPUTED_PERMISSIONS.IVR_DESK_WORK);

/** The role's permissions plus the computed ones this user has (a new Set; the role's is cached). */
export async function permissionsFor(user, rolePermissions) {
  if (!(await isIvrDeskMember(user))) return rolePermissions;
  return new Set([...rolePermissions, COMPUTED_PERMISSIONS.IVR_DESK_WORK]);
}
