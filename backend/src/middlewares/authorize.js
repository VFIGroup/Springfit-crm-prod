/**
 * Permission guards. Use after `authenticate`. Always check permissions, never role names:
 *   router.post('/export', requirePermission(PERMISSIONS.LEAD_EXPORT), controller.export);
 *
 * These only answer "may this user do this kind of action at all?". Which records the action
 * applies to is decided by the role's scope, inside the service (see utils/access-control.js).
 */
import { ApiError } from '#utils/api-error.js';

const forbidden = () =>
  ApiError.forbidden('You do not have permission to perform this action', { code: 'FORBIDDEN' });

/** User must have every listed permission. */
export function requirePermission(...permissions) {
  return function checkPermission(req, _res, next) {
    if (!req.user) throw ApiError.unauthorized();
    if (!permissions.every((permission) => req.user.permissions.has(permission))) throw forbidden();
    next();
  };
}

/** User must have at least one of the listed permissions. */
export function requireAnyPermission(...permissions) {
  return function checkAnyPermission(req, _res, next) {
    if (!req.user) throw ApiError.unauthorized();
    if (!permissions.some((permission) => req.user.permissions.has(permission))) throw forbidden();
    next();
  };
}
