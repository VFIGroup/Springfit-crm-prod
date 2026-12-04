import jwt from 'jsonwebtoken';
import { config } from '#config/env.js';

const ALGORITHM = 'HS256';

/**
 * Short-lived access token sent as `Authorization: Bearer <token>`.
 * It only identifies the user. Permissions are looked up on each request, so role changes
 * apply immediately. `ver` is the user's tokenVersion: bumping it (password change, logout
 * everywhere, deactivation) instantly invalidates every access token issued before.
 */
export function signAccessToken(user) {
  return jwt.sign({ ver: user.tokenVersion }, config.jwt.accessSecret, {
    algorithm: ALGORITHM,
    expiresIn: config.jwt.accessExpiresIn,
    issuer: config.jwt.issuer,
    subject: String(user._id),
  });
}

/** Returns the decoded payload or throws a jsonwebtoken error. */
export function verifyAccessToken(token) {
  return jwt.verify(token, config.jwt.accessSecret, {
    algorithms: [ALGORITHM],
    issuer: config.jwt.issuer,
  });
}
