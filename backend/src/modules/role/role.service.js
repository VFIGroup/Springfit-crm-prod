import { PERMISSION_GROUPS } from '#constants/permissions.js';
import { SCOPE_DESCRIPTIONS, SCOPE_RANK } from '#constants/scopes.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { diffChanges, recordAudit } from '#modules/audit/audit.service.js';
import { User } from '#modules/user/user.model.js';
import { canGrantRole } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { invalidateRoleCache } from './role.cache.js';
import { DEFAULT_ROLES, SUPER_ADMIN_ROLE } from './role.defaults.js';
import { Role } from './role.model.js';

const toSlug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

const roleSnapshot = (role) => ({
  name: role.name,
  description: role.description,
  permissions: [...role.permissions],
  scope: role.scope,
});

/**
 * Runs at every startup:
 *  - Super Admin always exists and always has every permission (including newly added ones).
 *  - The other default roles are only created on the very first start, so roles that admins
 *    later edit or delete are never overwritten.
 */
export async function ensureDefaultRoles() {
  await Role.init(); // make sure unique indexes exist before upserting
  const isFirstStart = (await Role.estimatedDocumentCount()) === 0;

  const operations = [
    {
      updateOne: {
        filter: { slug: SUPER_ADMIN_ROLE.slug },
        update: { $set: { ...SUPER_ADMIN_ROLE, permissions: [...SUPER_ADMIN_ROLE.permissions] } },
        upsert: true,
      },
    },
  ];
  if (isFirstStart) {
    for (const role of DEFAULT_ROLES) {
      operations.push({
        updateOne: {
          filter: { slug: role.slug },
          update: { $setOnInsert: { ...role, permissions: [...role.permissions] } },
          upsert: true,
        },
      });
    }
  }

  await Role.bulkWrite(operations);
  invalidateRoleCache();
}

export function getPermissionCatalog() {
  return {
    groups: PERMISSION_GROUPS,
    scopes: Object.entries(SCOPE_DESCRIPTIONS).map(([key, description]) => ({ key, description })),
  };
}

export async function listRoles() {
  const [roles, counts] = await Promise.all([
    Role.find().sort({ createdAt: 1 }),
    User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]),
  ]);
  const userCountByRole = new Map(counts.map((entry) => [String(entry._id), entry.count]));
  return roles.map((role) => ({ ...role.toJSON(), userCount: userCountByRole.get(role.id) ?? 0 }));
}

export async function getRoleById(roleId) {
  const role = await Role.findById(roleId);
  if (!role) throw ApiError.notFound('Role not found');
  return role;
}

/** Loads a role that `actor` is allowed to give to a user. */
export async function getAssignableRole(actor, roleId) {
  const role = await Role.findById(roleId);
  if (!role) throw ApiError.badRequest('The selected role does not exist', { code: 'ROLE_NOT_FOUND' });
  if (!canGrantRole(actor, role)) {
    throw ApiError.forbidden("You can't assign a role with more access than your own", {
      code: 'ROLE_NOT_ASSIGNABLE',
    });
  }
  return role;
}

function assertCanGrant(actor, { permissions, scope }) {
  const missing = permissions.filter((permission) => !actor.permissions.has(permission));
  if (missing.length > 0) {
    throw ApiError.forbidden(`You can't grant permissions you don't have: ${missing.join(', ')}`, {
      code: 'PERMISSION_NOT_GRANTABLE',
    });
  }
  if (SCOPE_RANK[scope] > SCOPE_RANK[actor.scope]) {
    throw ApiError.forbidden("You can't grant a wider scope than your own", { code: 'SCOPE_NOT_GRANTABLE' });
  }
}

function assertCanModify(actor, role) {
  if (role.isSystem) {
    throw ApiError.forbidden('System roles cannot be changed', { code: 'SYSTEM_ROLE' });
  }
  if (role.id === actor.roleId) {
    throw ApiError.forbidden("You can't change your own role", { code: 'CANNOT_MODIFY_OWN_ROLE' });
  }
  if (!canGrantRole(actor, role)) {
    throw ApiError.forbidden("You can't change a role with more access than your own", {
      code: 'ROLE_NOT_ASSIGNABLE',
    });
  }
}

export async function createRole(actor, { name, description, permissions, scope }, requestInfo) {
  assertCanGrant(actor, { permissions, scope });

  const slug = toSlug(name);
  if (!slug) throw ApiError.badRequest('Role name must contain letters or numbers');
  if (await Role.exists({ slug })) {
    throw ApiError.conflict('A role with this name already exists', { code: 'ROLE_EXISTS' });
  }

  const role = await Role.create({ name, slug, description, permissions, scope });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.ROLE_CREATE,
    target: { type: 'role', id: role._id },
    changes: roleSnapshot(role),
    requestInfo,
  });
  return role;
}

export async function updateRole(actor, roleId, updates, requestInfo) {
  const role = await getRoleById(roleId);
  assertCanModify(actor, role);
  assertCanGrant(actor, {
    permissions: updates.permissions ?? role.permissions,
    scope: updates.scope ?? role.scope,
  });

  const before = roleSnapshot(role);
  role.set(updates);
  await role.save();
  invalidateRoleCache(role.id);

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.ROLE_UPDATE,
    target: { type: 'role', id: role._id },
    changes: diffChanges(before, roleSnapshot(role)),
    requestInfo,
  });
  return role;
}

export async function deleteRole(actor, roleId, requestInfo) {
  const role = await getRoleById(roleId);
  assertCanModify(actor, role);

  const userCount = await User.countDocuments({ role: role._id });
  if (userCount > 0) {
    throw ApiError.conflict(
      `This role is assigned to ${userCount} user(s). Move them to another role first.`,
      { code: 'ROLE_IN_USE' },
    );
  }

  await role.deleteOne();
  invalidateRoleCache(role.id);
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.ROLE_DELETE,
    target: { type: 'role', id: role._id },
    changes: roleSnapshot(role),
    requestInfo,
  });
}
