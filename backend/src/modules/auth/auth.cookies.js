/**
 * The refresh token lives in an httpOnly cookie: JavaScript on the page (including any
 * injected script) can't read it. It's only sent to /api/v1/auth/*, not to every API call.
 */
import { config } from '#config/env.js';
import { API_PREFIX } from '#constants/api.js';

const REFRESH_COOKIE_NAME = 'refresh_token';

const cookieOptions = {
  httpOnly: true,
  secure: config.cookie.secure,
  sameSite: config.cookie.sameSite,
  domain: config.cookie.domain,
  path: `${API_PREFIX}/auth`,
};

/**
 * Persistent sessions ("Keep me signed in") get a cookie that survives browser restarts.
 * Otherwise it's a session cookie that the browser deletes when it closes.
 */
export function setRefreshTokenCookie(res, refreshToken, { persistent = false } = {}) {
  res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
    ...cookieOptions,
    ...(persistent && { maxAge: config.auth.refreshTokenTtlMs }),
  });
}

export function clearRefreshTokenCookie(res) {
  res.clearCookie(REFRESH_COOKIE_NAME, cookieOptions);
}

export function getRefreshTokenCookie(req) {
  return req.cookies?.[REFRESH_COOKIE_NAME];
}
