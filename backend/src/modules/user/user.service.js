/**
 * User management. Every function that acts on other users enforces three rules:
 *  1. Scope: you only see and manage users inside your own scope (team / region / all).
 *  2. No escalation: you can only assign roles, and manage users, whose access you already have.
 *  3. Not yourself: role, team, status and password resets on your own account must come from
 *     someone else (use "change password" for your own password).
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { SCOPES } from '#constants/scopes.js';
import { returnLeadsOfDeactivated } from '#modules/lead/lead-owner.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { diffChanges, recordAudit } from '#modules/audit/audit.service.js';
import { TOKEN_TYPES } from '#modules/auth/one-time-token.model.js';
import { issueToken, revokeTokens } from '#modules/auth/one-time-token.service.js';
import { revokeAllSessions } from '#modules/auth/session.service.js';
import { Region } from '#modules/org/region.model.js';
import { Team, TEAM_KINDS } from '#modules/org/team.model.js';
import { getCachedRole } from '#modules/role/role.cache.js';
import { getAssignableRole } from '#modules/role/role.service.js';
import { emailService } from '#services/email/email.service.js';
import { canGrantRole, isInScope, scopeFilter } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { escapeRegex } from '#utils/string.js';
import { inTeam, otherTeamIds } from './user-teams.js';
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
  otherTeams: otherTeamIds(user),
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
 * Throws unless the actor may manage this user: in their scope, not themselves, and not someone
 * with more access. For other modules (e.g. signing someone out from Activity logs).
 */
export async function assertCanManageUser(actor, userId) {
  const user = await findUserInScope(actor, userId);
  await assertCanManage(actor, user);
  return user;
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

/**
 * Checks the teams someone is also in (see user-teams.js) and returns what to store. Repeats and the
 * main team are dropped; people keep their turn in teams they were already in. New ones must be
 * active sales teams inside the actor's scope.
 */
async function resolveOtherTeams(actor, { teamIds, mainTeam, current = [] }) {
  const ids = [...new Set(teamIds.map(String))].filter((id) => !sameId(id, mainTeam));
  if (ids.length === 0) return [];
  const main = mainTeam && (await Team.findById(mainTeam).select('kind').lean());
  if (!main || main.kind === TEAM_KINDS.IVR_DESK) {
    throw ApiError.badRequest('Choose a main sales team first, then the other teams', {
      code: 'OTHER_TEAMS_NEED_TEAM',
    });
  }
  const teams = await Team.find({ _id: { $in: ids }, kind: { $ne: TEAM_KINDS.IVR_DESK } }).lean();
  const byId = new Map(teams.map((team) => [String(team._id), team]));
  return ids.map((id) => {
    const existing = current.find((entry) => sameId(entry.team, id));
    const team = byId.get(id);
    if (!team || (!team.isActive && !existing)) {
      throw ApiError.badRequest('One of the other teams does not exist or is inactive', {
        code: 'INVALID_OTHER_TEAM',
      });
    }
    if (!existing) assertPlacementInScope(actor, { team: team._id, region: team.region });
    return typeof existing?.pass === 'number' ? { team: team._id, pass: existing.pass } : { team: team._id };
  });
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

/** Only fields allowed by `updateMeSchema` (name, phone, theme) ever reach here. */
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
  if (teamId) conditions.push(inTeam(teamId));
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
 * Emails a person their sign-in email and a one-time "set your password" link (never a password).
 * Returns 'sent', 'off' (email isn't set up) or 'failed'. A failure never undoes the account.
 */
async function sendWelcomeEmail(user, actor) {
  if (!emailService.status().enabled && config.isProduction) return 'off';
  const token = await issueToken(user._id, TOKEN_TYPES.PASSWORD_RESET, config.auth.accountSetupTtlMs);
  try {
    // The guide part: what this person can do in the CRM (help/welcome.service.js).
    const { sectionsForNewUser } = await import('#modules/help/welcome.service.js');
    const sections = await sectionsForNewUser(user);
    const sent = await emailService.sendWelcome(user, token, {
      invitedBy: actor.name ?? 'Your admin',
      sections,
    });
    return sent === false ? 'off' : 'sent';
  } catch (error) {
    logger.error({ err: error, userId: String(user._id) }, 'Failed to send welcome email');
    await revokeTokens(user._id, TOKEN_TYPES.PASSWORD_RESET);
    return 'failed';
  }
}

/**
 * Creates an account with a temporary password chosen by the admin. The admin shares the
 * email and password with the user, who must set their own password at first sign-in. With
 * `sendWelcome` (the default) they also get an email with a link to set their password.
 * Returns { user, welcomeEmail: 'sent' | 'off' | 'failed' | 'not_asked' }.
 */
export async function createUser(actor, input, requestInfo) {
  const { name, email, phone, title, password, roleId, teamId, regionId } = input;
  const { otherTeamIds: alsoIn = [], sendWelcome = true } = input;

  if (await User.exists({ email })) throw emailTaken();
  const role = await getAssignableRole(actor, roleId);
  const placement = await resolvePlacement({ teamId, regionId, scope: role.scope });
  assertPlacementInScope(actor, placement);
  const otherTeams = await resolveOtherTeams(actor, { teamIds: alsoIn, mainTeam: placement.team });

  const user = await User.create({
    name,
    email,
    phone,
    title: title || undefined,
    password,
    mustChangePassword: true,
    role: role._id,
    ...placement,
    otherTeams,
    createdBy: actor.id,
  });

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.USER_CREATE,
    target: { type: 'user', id: user._id },
    changes: userSnapshot(user),
    requestInfo,
  });

  const welcomeEmail = sendWelcome ? await sendWelcomeEmail(user, actor) : 'not_asked';
  return { user: await user.populate(USER_PUBLIC_POPULATE), welcomeEmail };
}

/**
 * Sends (again) the welcome email with a fresh "set your password" link, e.g. for people
 * imported before email was set up. Any earlier link stops working.
 */
export async function sendWelcome(actor, userId, requestInfo) {
  const user = await findUserInScope(actor, userId);
  await assertCanManage(actor, user);
  if (!user.isActive) {
    throw ApiError.badRequest('This account is deactivated', { code: 'USER_INACTIVE' });
  }
  if (!emailService.status().enabled && config.isProduction) {
    throw ApiError.badRequest('Email isn’t set up yet', { code: 'EMAIL_OFF' });
  }
  const result = await sendWelcomeEmail(user, actor);
  if (result === 'failed') {
    throw new ApiError(502, 'Couldn’t send the email. Try again in a minute.', { code: 'EMAIL_FAILED' });
  }
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.USER_WELCOME_EMAIL,
    target: { type: 'user', id: user._id },
    requestInfo,
  });
  return { email: user.email };
}

export async function updateUser(actor, userId, updates, requestInfo) {
  const user = await findUserInScope(actor, userId);
  await assertCanManage(actor, user);
  const before = userSnapshot(user);

  // Role, team and region are validated together, because the role's scope decides
  // whether a team or region is required.
  const roleChanged = updates.roleId && !sameId(updates.roleId, user.role);
  const placementChanged =
    roleChanged || 'teamId' in updates || 'regionId' in updates || 'otherTeamIds' in updates;
  if (placementChanged) {
    const role = roleChanged
      ? await getAssignableRole(actor, updates.roleId)
      : await getCachedRole(user.role);
    let teamId = 'teamId' in updates ? updates.teamId : user.team;
    let alsoIn = updates.otherTeamIds ?? otherTeamIds(user);
    // Taken out of their main team only: another team they are in becomes the main one.
    if (!teamId && !updates.otherTeamIds && alsoIn.length > 0) [teamId, ...alsoIn] = alsoIn;
    // A new team brings its own region; otherwise keep the current region unless one was sent.
    const regionId =
      'regionId' in updates ? updates.regionId : teamId && !sameId(teamId, user.team) ? null : user.region;

    const placement = await resolvePlacement({ teamId, regionId, scope: role.scope, current: user });
    assertPlacementInScope(actor, placement);
    const otherTeams = await resolveOtherTeams(actor, {
      teamIds: alsoIn,
      mainTeam: placement.team,
      current: user.otherTeams,
    });

    if (roleChanged) user.role = role._id;
    user.team = placement.team;
    user.region = placement.region;
    user.otherTeams = otherTeams;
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
  // Their open leads go back to the queue, so nobody's customers wait on an account nobody uses.
  const leadsReturned = deactivated ? await returnLeadsOfDeactivated(user, actor) : 0;

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.USER_UPDATE,
    target: { type: 'user', id: user._id },
    changes: {
      ...diffChanges(before, userSnapshot(user)),
      ...(leadsReturned > 0 && { leadsReturnedToQueue: { from: null, to: leadsReturned } }),
    },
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
  // Let them know (without the password), so a reset they didn't expect doesn't go unnoticed.
  emailService
    .sendPasswordResetByAdmin(user, { adminName: admin.name })
    .catch((error) => logger.error({ err: error }, 'Failed to send password-reset notice'));
}
