import { API_PREFIX } from '#constants/api.js';
import { permissionsFor } from '#modules/ivr/ivr-desk.js';
import { getCachedRole } from '#modules/role/role.cache.js';
import { User } from '#modules/user/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { verifyAccessToken } from '#utils/jwt.js';

/**
 * While a user is still on a temporary password, these are the only calls they can make:
 * set their own password, see who they are, or sign out everywhere.
 */
const ALLOWED_WITH_TEMPORARY_PASSWORD = new Set([
  `PATCH ${API_PREFIX}/auth/change-password`,
  `POST ${API_PREFIX}/auth/change-password/code`,
  `POST ${API_PREFIX}/auth/logout-all`,
  `GET ${API_PREFIX}/users/me`,
]);

/**
 * Requires `Authorization: Bearer <accessToken>`. On success sets:
 *   req.user = { id, name, roleId, scope, permissions: Set<string>, teamId, regionId }
 *
 * Error codes the frontend can rely on:
 *   AUTH_REQUIRED            – no token sent
 *   TOKEN_EXPIRED            – call POST /auth/refresh, then retry the request
 *   INVALID_TOKEN / SESSION_REVOKED – send the user to the login screen
 *   PASSWORD_CHANGE_REQUIRED – send the user to "set your password"
 */
export async function authenticate(req, _res, next) {
  const [scheme, token] = (req.get('authorization') ?? '').split(' ');
  if (scheme !== 'Bearer' || !token) {
    throw ApiError.unauthorized('Authentication required', { code: 'AUTH_REQUIRED' });
  }

  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      throw ApiError.unauthorized('Access token has expired', { code: 'TOKEN_EXPIRED' });
    }
    throw ApiError.unauthorized('Invalid access token', { code: 'INVALID_TOKEN' });
  }

  // One indexed lookup by _id: lets us lock out deactivated users and revoked tokens
  // immediately, instead of waiting up to 15 minutes for the token to expire.
  const user = await User.findById(payload.sub)
    .select('name role team region isActive tokenVersion mustChangePassword')
    .lean();
  if (!user || !user.isActive || user.tokenVersion !== payload.ver) {
    throw ApiError.unauthorized('Your session is no longer valid. Please log in again.', {
      code: 'SESSION_REVOKED',
    });
  }

  if (
    user.mustChangePassword &&
    !ALLOWED_WITH_TEMPORARY_PASSWORD.has(`${req.method} ${req.baseUrl}${req.path}`)
  ) {
    throw ApiError.forbidden('Please set your own password before continuing.', {
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
  }

  // Permissions come from the role (cached), not the token, so role edits apply without re-login.
  // Plus computed ones (e.g. IVR desk members work IVR leads), see COMPUTED_PERMISSIONS.
  const role = await getCachedRole(user.role);
  if (!role) {
    throw ApiError.forbidden('Your account has no valid role. Contact an administrator.', {
      code: 'NO_ROLE',
    });
  }

  req.user = {
    id: String(user._id),
    name: user.name,
    roleId: role.id,
    scope: role.scope,
    permissions: await permissionsFor(user, role.permissions),
    teamId: user.team ? String(user.team) : null,
    regionId: user.region ? String(user.region) : null,
  };
  next();
}
