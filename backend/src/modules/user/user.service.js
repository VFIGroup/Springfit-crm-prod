/**
 * User management. Every function that acts on other users enforces three rules:
 *  1. Scope: you only see and manage users inside your own scope (team / region / all).
 *  2. No escalation: you can only assign roles, and manage users, whose access you already have.
 *  3. Not yourself: role, team, status and password resets on your own account must come from
 *     someone else (use "change password" for your own password).
 */
import { SCOPES } from '#constants/scopes.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { diffChanges, recordAudit } from '#modules/audit/audit.service.js';
import { revokeAllSessions } from '#modules/auth/session.service.js';
import { Region } from '#modules/org/region.model.js';
import { Team } from '#modules/org/team.model.js';
import { getCachedRole } from '#modules/role/role.cache.js';
import { getAssignableRole } from '#modules/role/role.service.js';
import { canGrantRole, isInScope, scopeFilter } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { escapeRegex } from '#utils/string.js';
import { USER_PUBLIC_POPULATE, USER_STATUSES, User } from './user.model.js';

// Users are "owned" by themselves: an own-scoped viewer only sees their own account.
const USER_SCOPE_FIELDS = { ownerField: '_id' };

const STATUS_FILTERS = {
  [USER_STATUSES.ACTIVE]: { isActive: true },
  [USER_STATUSES.DEACTIVATED]: { isActive: false },
};

const userSnapshot = (user) => ({
  name: user.name,
  email: user.email,
  phone: user.phone,
  title: user.title ?? null,
  role: String(user.role?._id ?? user.role),
  team: user.team ? String(user.team) : null,
  region: user.region ? String(user.region) : null,
  isActive: user.isActive,
});

const sameId = (a, b) => String(a ?? '') === String(b ?? '');

const emailTaken = () => ApiError.conflict('A user with this email already exists', { code: 'EMAIL_TAKEN' });

// ---------------------------------------------------------------------------
// Helpers

/** Finds a user inside the actor's scope. Out-of-scope users look exactly like missing ones. */
async function findUserInScope(actor, userId) {
  const user = await User.findOne({ $and: [{ _id: userId }, scopeFilter(actor, USER_SCOPE_FIELDS)] });
  if (!user) throw ApiError.notFound('User not found');
  return user;
}

/** Throws unless the actor may manage this user (not themselves, not someone with more access). */
async function assertCanManage(actor, user) {
  if (sameId(user._id, actor.id)) {
    throw ApiError.forbidden("You can't change your own role, team, status or password here.", {
      code: 'CANNOT_MODIFY_SELF',
    });
  }
  const role = await getCachedRole(user.role);
  if (!role || !canGrantRole(actor, role)) {
    throw ApiError.forbidden("You can't manage a user with more access than you", {
      code: 'USER_NOT_MANAGEABLE',
    });
  }
}

/**
 * Works out a user's team and region and checks they're valid:
 *  - picking a team sets the region to that team's region
 *  - team-scoped roles need a team, region-scoped roles need a region
 *  - new assignments must be active (existing ones are kept even if later deactivated)
 */
async function resolvePlacement({ teamId, regionId, scope, current = {} }) {
  let team = null;
  let region = null;

  if (teamId) {
    const teamDoc = await Team.findById(teamId);
    if (!teamDoc || (!teamDoc.isActive && !sameId(teamId, current.team))) {
      throw ApiError.badRequest('The selected team does not exist or is inactive', { code: 'INVALID_TEAM' });
    }
    if (regionId && !sameId(regionId, teamDoc.region)) {
      throw ApiError.badRequest('The selected team belongs to a different region', {
        code: 'TEAM_REGION_MISMATCH',
      });
    }
    team = teamDoc._id;
    region = teamDoc.region;
  } else if (regionId) {
    const regionDoc = await Region.findById(regionId);
    if (!regionDoc || (!regionDoc.isActive && !sameId(regionId, current.region))) {
      throw ApiError.badRequest('The selected region does not exist or is inactive', {
        code: 'INVALID_REGION',
      });
    }
    region = regionDoc._id;
  }

  if (scope === SCOPES.TEAM && !team) {
    throw ApiError.badRequest('Users with this role must belong to a team', { code: 'TEAM_REQUIRED' });
  }
  if (scope === SCOPES.REGION && !region) {
    throw ApiError.badRequest('Users with this role must belong to a region', { code: 'REGION_REQUIRED' });
  }
  return { team, region };
}

/** You can only place users inside your own scope (e.g. a region manager, only in their region). */
function assertPlacementInScope(actor, placement) {
  if (!isInScope(actor, { _id: null, ...placement }, USER_SCOPE_FIELDS)) {
    throw ApiError.forbidden('You can only manage users within your own team or region', {
      code: 'OUT_OF_SCOPE',
    });
  }
}

// ---------------------------------------------------------------------------
// Own profile

export async function getUserById(userId) {
  const user = await User.findById(userId).populate(USER_PUBLIC_POPULATE);
  if (!user) throw ApiError.notFound('User not found');
  return user;
}

/** Only fields allowed by `updateMeSchema` (name, phone) ever reach here. */
export async function updateProfile(userId, updates) {
  const user = await User.findByIdAndUpdate(
    userId,
    { $set: updates },
    { returnDocument: 'after', runValidators: true },
  ).populate(USER_PUBLIC_POPULATE);
  if (!user) throw ApiError.notFound('User not found');
  return user;
}

// ---------------------------------------------------------------------------
// Managing other users

export async function getUserForActor(actor, userId) {
  const user = await findUserInScope(actor, userId);
  return user.populate([...USER_PUBLIC_POPULATE, { path: 'createdBy', select: 'name' }]);
}

export async function listUsers(actor, { page, limit, roleId, teamId, regionId, status, search }) {
  const conditions = [scopeFilter(actor, USER_SCOPE_FIELDS)];
  if (roleId) conditions.push({ role: roleId });
  if (teamId) conditions.push({ team: teamId });
  if (regionId) conditions.push({ region: regionId });
  if (status) conditions.push(STATUS_FILTERS[status]);
  if (search) {
    const pattern = new RegExp(escapeRegex(search), 'i');
    conditions.push({ $or: [{ name: pattern }, { email: pattern }, { phone: pattern }, { title: pattern }] });
  }
  const filter = { $and: conditions };

  const [users, total] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1 })
      .skip(skipFor({ page, limit }))
      .limit(limit)
      .populate(USER_PUBLIC_POPULATE),
    User.countDocuments(filter),
  ]);

  return { users, pagination: paginationMeta({ page, limit }, total) };
}

/**
 * Creates an account with a temporary password chosen by the admin. The admin shares the
 * email and password with the user, who must set their own password at first sign-in.
 */
export async function createUser(actor, input, requestInfo) {
  const { name, email, phone, title, password, roleId, teamId, regionId } = input;

  if (await User.exists({ email })) throw emailTaken();
  const role = await getAssignableRole(actor, roleId);
  const placement = await resolvePlacement({ teamId, regionId, scope: role.scope });
  assertPlacementInScope(actor, placement);

  const user = await User.create({
    name,
    email,
    phone,
    title: title || undefined,
    password,
    mustChangePassword: true,
    role: role._id,
    ...placement,
    createdBy: actor.id,
  });

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.USER_CREATE,
    target: { type: 'user', id: user._id },
    changes: userSnapshot(user),
    requestInfo,
  });

  return user.populate(USER_PUBLIC_POPULATE);
}

export async function updateUser(actor, userId, updates, requestInfo) {
  const user = await findUserInScope(actor, userId);
  await assertCanManage(actor, user);
  const before = userSnapshot(user);

  // Role, team and region are validated together, because the role's scope decides
  // whether a team or region is required.
  const roleChanged = updates.roleId && !sameId(updates.roleId, user.role);
  const placementChanged = roleChanged || 'teamId' in updates || 'regionId' in updates;
  if (placementChanged) {
    const role = roleChanged
      ? await getAssignableRole(actor, updates.roleId)
      : await getCachedRole(user.role);
    const teamId = 'teamId' in updates ? updates.teamId : user.team;
    // A new team brings its own region; otherwise keep the current region unless one was sent.
    const regionId = 'regionId' in updates ? updates.regionId : updates.teamId ? null : user.region;

    const placement = await resolvePlacement({ teamId, regionId, scope: role.scope, current: user });
    assertPlacementInScope(actor, placement);

    if (roleChanged) user.role = role._id;
    user.team = placement.team;
    user.region = placement.region;
  }

  if (updates.email && updates.email !== user.email) {
    if (await User.exists({ email: updates.email })) throw emailTaken();
    user.email = updates.email;
  }
  if (updates.name !== undefined) user.name = updates.name;
  if (updates.phone !== undefined) user.phone = updates.phone || undefined;
  if (updates.title !== undefined) user.title = updates.title || undefined;
  if (updates.isActive !== undefined) user.isActive = updates.isActive;

  const deactivated = before.isActive && !user.isActive;
  if (deactivated) user.tokenVersion += 1;

  await user.save();
  if (deactivated) await revokeAllSessions(user._id);

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.USER_UPDATE,
    target: { type: 'user', id: user._id },
    changes: diffChanges(before, userSnapshot(user)),
    requestInfo,
  });

  return user.populate(USER_PUBLIC_POPULATE);
}

/**
 * Sets a new temporary password (e.g. the user forgot theirs) after the admin confirms their own
 * password. Signs the user out everywhere; they must choose their own password at next sign-in.
 */
export async function resetUserPassword(actor, userId, { adminPassword, password }, requestInfo) {
  const user = await findUserInScope(actor, userId);
  await assertCanManage(actor, user);

  // Re-confirm the admin's identity first, so an unlocked, unattended session can't be used to
  // take over other people's accounts. 400 (not 401): the session itself is fine.
  const admin = await User.findById(actor.id).select('+password');
  if (!admin || !(await admin.isPasswordCorrect(adminPassword))) {
    throw ApiError.badRequest('Your password is incorrect', { code: 'INVALID_ADMIN_PASSWORD' });
  }

  user.password = password;
  user.mustChangePassword = true;
  user.tokenVersion += 1;
  await user.save();
  await revokeAllSessions(user._id);

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.USER_PASSWORD_RESET,
    target: { type: 'user', id: user._id },
    requestInfo,
  });
}
