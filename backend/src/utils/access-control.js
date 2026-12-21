/**
 * Permission and data-scope rules. Pure functions, no database access.
 *
 * `user` here is `req.user`, set by the authenticate middleware:
 *   { id, name, roleId, scope, permissions: Set<string>, teamId, regionId }
 *
 * Scope fields: tell the helpers which fields on a record hold the owner, team and region.
 *   leads -> { ownerField: 'assignedTo' }   users -> { ownerField: '_id' }
 */
import { PERMISSIONS } from '#constants/permissions.js';
import { SCOPE_RANK, SCOPES } from '#constants/scopes.js';
import { maskPhone } from './mask.js';

export function hasPermission(user, permission) {
  return user.permissions.has(permission);
}

export const DEVELOPER_ROLE_SLUG = 'developer';

/**
 * True if `actor` already has every permission in `role` and at least as wide a scope.
 * Used for every role assignment and role edit, so nobody can hand out more access than they hold.
 * The Developer role is the Developer's alone: only a Developer can give it, take it away, or
 * manage someone who has it (an Admin or Super Admin can't, whatever permissions they get later).
 */
export function canGrantRole(actor, role) {
  if (role.slug === DEVELOPER_ROLE_SLUG && String(role.id ?? role._id) !== String(actor.roleId)) return false;
  const hasAllPermissions = [...role.permissions].every((permission) => actor.permissions.has(permission));
  return hasAllPermissions && SCOPE_RANK[role.scope] <= SCOPE_RANK[actor.scope];
}

/** A team/region scope with no team/region assigned falls back to "own", never to something wider. */
export function effectiveScope(user) {
  if (user.scope === SCOPES.TEAM && !user.teamId) return SCOPES.OWN;
  if (user.scope === SCOPES.REGION && !user.regionId) return SCOPES.OWN;
  return user.scope;
}

/**
 * MongoDB filter that limits a query to what the user's scope allows.
 *   Lead.find({ $and: [scopeFilter(req.user, { ownerField: 'assignedTo' }), otherFilters] })
 * Always combine with $and. Spreading it into another filter can silently overwrite keys.
 */
export function scopeFilter(user, { ownerField, teamField = 'team', regionField = 'region' }) {
  switch (effectiveScope(user)) {
    case SCOPES.ALL:
      return {};
    case SCOPES.REGION:
      return { [regionField]: user.regionId };
    case SCOPES.TEAM:
      return { [teamField]: user.teamId };
    default:
      return { [ownerField]: user.id };
  }
}

const isSet = (value) => value !== null && value !== undefined;
const sameId = (a, b) => isSet(a) && isSet(b) && String(a._id ?? a) === String(b);

/** Whether one record (already loaded) falls inside the user's scope. */
export function isInScope(user, record, { ownerField, teamField = 'team', regionField = 'region' }) {
  switch (effectiveScope(user)) {
    case SCOPES.ALL:
      return true;
    case SCOPES.REGION:
      return sameId(record[regionField], user.regionId);
    case SCOPES.TEAM:
      return sameId(record[teamField], user.teamId);
    default:
      return sameId(record[ownerField], user.id);
  }
}

/** Full number only for roles with `lead.phone.view`; everyone else gets a masked number. */
export function phoneForViewer(user, phone) {
  return hasPermission(user, PERMISSIONS.LEAD_PHONE_VIEW) ? phone : maskPhone(phone);
}
