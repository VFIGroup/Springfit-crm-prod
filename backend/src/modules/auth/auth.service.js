/**
 * Authentication business logic: login (password or emailed code), sessions, password reset and change.
 * Knows nothing about HTTP (no req/res); controllers handle that.
 *
 * There is no self-signup: admins create accounts with a temporary password
 * (see user.service.js), and users must change it at their first sign-in.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { permissionsFor } from '#modules/ivr/ivr-desk.js';
import { getCachedRole } from '#modules/role/role.cache.js';
import { USER_PUBLIC_POPULATE, User } from '#modules/user/user.model.js';
import { canReceiveEmail, emailService } from '#services/email/email.service.js';
import { ApiError } from '#utils/api-error.js';
import { inBackground } from '#utils/background-work.js';
import { signAccessToken } from '#utils/jwt.js';
import { maskEmail } from '#utils/mask.js';
import { simulatePasswordCheck } from '#utils/password.js';
import { TOKEN_TYPES } from './one-time-token.model.js';
import * as oneTimeTokenService from './one-time-token.service.js';
import { getSecuritySettings } from './security-settings.model.js';
import * as sessionService from './session.service.js';

/** Run a task without making the user wait for it. Failures are logged, not thrown. */
function runInBackground(promise, failureMessage) {
  inBackground(promise).catch((error) => logger.error({ err: error }, failureMessage));
}

/** Starts a session for this device and returns a fresh token pair. */
async function issueAuthTokens(user, requestInfo, { persistent = false, method = 'password' } = {}) {
  const refreshToken = await sessionService.createSession(user._id, requestInfo, { persistent, method });
  return { accessToken: signAccessToken(user), refreshToken, persistent };
}

/**
 * What the frontend needs after login: the user (with role/team/region names), their permissions,
 * and how this device signed in ('password' | 'email_code').
 */
async function toSessionPayload(user, signedInWith = 'password') {
  await user.populate(USER_PUBLIC_POPULATE);
  const role = await getCachedRole(user.role._id);
  const permissions = role ? await permissionsFor(user, role.permissions) : new Set();
  return { user, permissions: [...permissions].sort(), signedInWith };
}

/** Writes a sign-in that didn't work to the activity log. Never stores the password or code. */
function recordFailedLogin({ user, email, method, reason }, requestInfo) {
  return recordAudit({
    actor: null,
    action: AUDIT_ACTIONS.AUTH_LOGIN_FAILED,
    target: user ? { type: 'user', id: user._id } : undefined,
    // The typed address only when it matches nobody, masked: enough to spot someone guessing.
    changes: { method, reason, ...(user ? {} : { email: maskEmail(email) }) },
    requestInfo,
  });
}

/** Signs a checked user in on this device: session, last sign-in time and the activity log. */
async function completeLogin(user, requestInfo, { persistent, method }) {
  user.lastLoginAt = new Date();
  const [tokens] = await Promise.all([
    issueAuthTokens(user, requestInfo, { persistent, method }),
    User.updateOne({ _id: user._id }, { lastLoginAt: user.lastLoginAt }),
    recordAudit({
      actor: selfAsActor(user),
      action: AUDIT_ACTIONS.AUTH_LOGIN,
      target: { type: 'user', id: user._id },
      changes: { method, remember: Boolean(persistent) },
      requestInfo,
    }),
  ]);
  return { ...(await toSessionPayload(user, method)), ...tokens };
}

const accountDisabled = () =>
  ApiError.forbidden('Your account has been deactivated. Please contact an administrator.', {
    code: 'ACCOUNT_DISABLED',
  });

async function sendPasswordResetEmail(email) {
  const user = await User.findOne({ email, isActive: true });
  if (!user) return;

  const token = await oneTimeTokenService.issueToken(
    user._id,
    TOKEN_TYPES.PASSWORD_RESET,
    config.auth.passwordResetTtlMs,
  );
  await emailService.sendPasswordReset(user, token);
}

const selfAsActor = (user) => ({ id: String(user._id) });

// ---------------------------------------------------------------------------

/**
 * @returns {{ user, permissions, accessToken, refreshToken, persistent }}
 *   `user.mustChangePassword` tells the frontend to send them to "set your password" first.
 */
export async function login({ email, password, remember }, requestInfo) {
  const user = await User.findOne({ email }).select('+password');

  // Same error and the same amount of work whether or not the email exists,
  // so login can't be used to find out who has an account.
  const isPasswordCorrect = user
    ? await user.isPasswordCorrect(password)
    : await simulatePasswordCheck(password);

  if (!isPasswordCorrect) {
    const reason = user ? 'wrong_password' : 'unknown_email';
    await recordFailedLogin({ user, email, method: 'password', reason }, requestInfo);
    throw ApiError.unauthorized('Invalid email or password', { code: 'INVALID_CREDENTIALS' });
  }
  if (!user.isActive) {
    await recordFailedLogin({ user, email, method: 'password', reason: 'account_disabled' }, requestInfo);
    throw accountDisabled();
  }

  return completeLogin(user, requestInfo, { persistent: remember, method: 'password' });
}

// ---------------------------------------------------------------------------
// Sign in with a code sent by email (instead of the password)

const LOGIN_CODE_TTL_MINUTES = 10;

/** Whether the login screen offers "email me a code": switched on, and email can go out. */
export async function emailSignInAvailable() {
  const { emailSignIn } = await getSecuritySettings();
  // Outside production, emails are printed to the server console, so the flow can be tried.
  return emailSignIn && (emailService.status().enabled || !config.isProduction);
}

async function sendLoginCode(email, requestInfo) {
  const user = await User.findOne({ email, isActive: true });
  if (!user || !canReceiveEmail(user.email)) return;

  let code;
  try {
    code = await oneTimeTokenService.issueCode(
      user._id,
      TOKEN_TYPES.LOGIN_CODE,
      LOGIN_CODE_TTL_MINUTES * 60 * 1000,
    );
  } catch (error) {
    if (error.code === 'CODE_RECENTLY_SENT') return; // the last email is still on its way
    throw error;
  }
  try {
    await emailService.sendLoginCode(user, code, { expiresInMinutes: LOGIN_CODE_TTL_MINUTES });
  } catch (error) {
    await oneTimeTokenService.revokeTokens(user._id, TOKEN_TYPES.LOGIN_CODE);
    throw error;
  }
  await recordAudit({
    actor: null,
    action: AUDIT_ACTIONS.AUTH_LOGIN_CODE_SENT,
    target: { type: 'user', id: user._id },
    requestInfo,
  });
}

/**
 * Emails a 6-digit sign-in code. Answers the same way, straight away, whether or not the email
 * has an account, so the screen can't be used to find out who works here.
 */
export async function requestLoginCode(email, requestInfo) {
  if (!(await emailSignInAvailable())) {
    throw ApiError.badRequest('Signing in with an email code is switched off. Use your password.', {
      code: 'EMAIL_SIGN_IN_OFF',
    });
  }
  runInBackground(sendLoginCode(email, requestInfo), 'Failed to send a sign-in code');
  return { expiresInMinutes: LOGIN_CODE_TTL_MINUTES };
}

/** Signs in with the emailed code. A code works once; five wrong tries and it's gone. */
export async function loginWithCode({ email, code, remember }, requestInfo) {
  if (!(await emailSignInAvailable())) {
    throw ApiError.badRequest('Signing in with an email code is switched off. Use your password.', {
      code: 'EMAIL_SIGN_IN_OFF',
    });
  }
  const user = await User.findOne({ email });
  // One message for a wrong, expired or never-sent code, and for an unknown email.
  const result = user
    ? await oneTimeTokenService.checkCode(user._id, TOKEN_TYPES.LOGIN_CODE, code)
    : 'expired';
  if (result !== 'ok') {
    const reason = !user ? 'unknown_email' : result === 'wrong' ? 'wrong_code' : 'expired_code';
    await recordFailedLogin({ user, email, method: 'email_code', reason }, requestInfo);
    throw ApiError.unauthorized(
      'That code is wrong or has expired. Check the latest email, or send a new code.',
      {
        code: 'INVALID_LOGIN_CODE',
      },
    );
  }
  if (!user.isActive) {
    await recordFailedLogin({ user, email, method: 'email_code', reason: 'account_disabled' }, requestInfo);
    throw accountDisabled();
  }
  return completeLogin(user, requestInfo, { persistent: remember, method: 'email_code' });
}

export async function refresh(refreshToken, requestInfo) {
  if (!refreshToken) {
    throw ApiError.unauthorized('You are not logged in', { code: 'REFRESH_TOKEN_MISSING' });
  }

  const session = await sessionService.rotateSession(refreshToken, requestInfo);
  const user = await User.findById(session.userId);

  if (!user || !user.isActive) {
    await sessionService.revokeSession(session.sessionId);
    throw ApiError.unauthorized('Your session has expired. Please log in again.', {
      code: 'INVALID_REFRESH_TOKEN',
    });
  }

  return {
    ...(await toSessionPayload(user, session.method)),
    accessToken: signAccessToken(user),
    refreshToken: session.refreshToken,
    persistent: session.persistent,
  };
}

export async function logout(refreshToken, requestInfo) {
  if (!refreshToken) return;
  const userId = await sessionService.revokeSessionByToken(refreshToken);
  if (userId) {
    await recordAudit({
      actor: { id: String(userId) },
      action: AUDIT_ACTIONS.AUTH_LOGOUT,
      target: { type: 'user', id: userId },
      requestInfo,
    });
  }
}

/** Signs the user out on every device, and kills access tokens that are still valid. */
export async function logoutAllDevices(actor, requestInfo) {
  await Promise.all([
    User.updateOne({ _id: actor.id }, { $inc: { tokenVersion: 1 } }),
    sessionService.revokeAllSessions(actor.id),
  ]);
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUTH_LOGOUT_ALL,
    target: { type: 'user', id: actor.id },
    requestInfo,
  });
}

/**
 * Email-based reset. Only useful once SMTP is configured; until then admins reset passwords
 * from the Users screen. Always returns immediately with no result, whether or not the email
 * is registered, so neither the response nor its timing reveals which emails have accounts.
 */
export function requestPasswordReset(email) {
  runInBackground(sendPasswordResetEmail(email), 'Failed to process password reset request');
}

export async function resetPassword({ token, password }, requestInfo) {
  const invalidLink = () =>
    ApiError.badRequest('This reset link is invalid or has expired. Please request a new one.', {
      code: 'INVALID_RESET_TOKEN',
    });

  const userId = await oneTimeTokenService.consumeToken(token, TOKEN_TYPES.PASSWORD_RESET);
  if (!userId) throw invalidLink();

  const user = await User.findById(userId);
  if (!user || !user.isActive) throw invalidLink();

  await finishPasswordReset(user, password, requestInfo);
}

/**
 * The last steps of every email reset (link or code): save the new password, sign the person out
 * everywhere, log it, and tell them by email. Any other reset link or code still waiting stops working.
 */
async function finishPasswordReset(user, password, requestInfo, changes) {
  user.password = password;
  user.mustChangePassword = false; // they chose this one themselves
  user.tokenVersion += 1; // invalidate access tokens issued before the reset
  await user.save();

  await Promise.all([
    sessionService.revokeAllSessions(user._id),
    oneTimeTokenService.revokeTokens(user._id, TOKEN_TYPES.PASSWORD_RESET),
    oneTimeTokenService.revokeTokens(user._id, TOKEN_TYPES.PASSWORD_RESET_CODE),
    recordAudit({
      actor: selfAsActor(user),
      action: AUDIT_ACTIONS.AUTH_PASSWORD_RESET,
      target: { type: 'user', id: user._id },
      changes,
      requestInfo,
    }),
  ]);
  runInBackground(emailService.sendPasswordChanged(user), 'Failed to send password-changed email');
}

// ---- "Forgot password" with an emailed 6-digit code ----

const RESET_CODE_TTL_MINUTES = 10;

const resetByEmailOff = () =>
  ApiError.badRequest('Resetting your password by email is not set up. Ask an admin to reset it for you.', {
    code: 'RESET_BY_EMAIL_OFF',
  });

/** Whether the code can reach people: email works (outside production, codes are printed to the server console). */
export const passwordResetByEmailAvailable = () => emailService.status().enabled || !config.isProduction;

async function sendPasswordResetCode(email, requestInfo) {
  const user = await User.findOne({ email, isActive: true });
  if (!user || !canReceiveEmail(user.email)) return;

  let code;
  try {
    code = await oneTimeTokenService.issueCode(
      user._id,
      TOKEN_TYPES.PASSWORD_RESET_CODE,
      RESET_CODE_TTL_MINUTES * 60 * 1000,
    );
  } catch (error) {
    if (error.code === 'CODE_RECENTLY_SENT') return; // the last email is still on its way
    throw error;
  }
  try {
    await emailService.sendPasswordResetCode(user, code, { expiresInMinutes: RESET_CODE_TTL_MINUTES });
  } catch (error) {
    await oneTimeTokenService.revokeTokens(user._id, TOKEN_TYPES.PASSWORD_RESET_CODE);
    throw error;
  }
  await recordAudit({
    actor: null,
    action: AUDIT_ACTIONS.AUTH_PASSWORD_RESET_CODE_SENT,
    target: { type: 'user', id: user._id },
    requestInfo,
  });
}

/**
 * Emails a 6-digit code to reset the password. Answers the same way, straight away, whether or
 * not the email has an account, so the screen can't be used to find out who works here.
 */
export async function requestPasswordResetCode(email, requestInfo) {
  if (!passwordResetByEmailAvailable()) throw resetByEmailOff();
  runInBackground(sendPasswordResetCode(email, requestInfo), 'Failed to send a password reset code');
  return { expiresInMinutes: RESET_CODE_TTL_MINUTES };
}

/**
 * Chooses a new password with the emailed code. A code works once; five wrong tries and it's gone.
 * The new password is checked before the code is used, so a weak one doesn't waste it.
 */
export async function resetPasswordWithCode({ email, code, password }, requestInfo) {
  if (!passwordResetByEmailAvailable()) throw resetByEmailOff();
  // One message for a wrong, expired or never-sent code, an unknown email and a deactivated account.
  const invalid = () =>
    ApiError.badRequest('That code is wrong or has expired. Check the latest email, or ask for a new code.', {
      code: 'INVALID_RESET_CODE',
    });

  const user = await User.findOne({ email });
  const result = user
    ? await oneTimeTokenService.checkCode(user._id, TOKEN_TYPES.PASSWORD_RESET_CODE, code)
    : 'expired';
  if (result !== 'ok' || !user.isActive) throw invalid();

  await finishPasswordReset(user, password, requestInfo, { via: 'code' });
}

/**
 * Changes the password (including replacing a temporary one), signs out every other device,
 * and keeps this device signed in the same way it was before.
 */
const CODE_TTL_MINUTES = 10;

/** Whether a password change needs an emailed code right now (switched on, and email works). */
async function changeNeedsCode() {
  const { passwordChangeCode } = await getSecuritySettings();
  return passwordChangeCode && emailService.status().enabled;
}

/**
 * Emails the signed-in person a 6-digit code to confirm a password change.
 * Returns the masked address it went to.
 */
export async function sendPasswordChangeCode(actor) {
  if (!(await changeNeedsCode())) {
    throw ApiError.badRequest('Password changes don’t need a code', { code: 'CODE_NOT_NEEDED' });
  }
  const user = await User.findById(actor.id);
  if (!user) throw ApiError.notFound('User not found');

  const code = await oneTimeTokenService.issueCode(
    user._id,
    TOKEN_TYPES.PASSWORD_CHANGE_CODE,
    CODE_TTL_MINUTES * 60 * 1000,
  );
  try {
    await emailService.sendPasswordChangeCode(user, code, { expiresInMinutes: CODE_TTL_MINUTES });
  } catch (error) {
    logger.error({ err: error, userId: String(user._id) }, 'Failed to send password-change code');
    await oneTimeTokenService.revokeTokens(user._id, TOKEN_TYPES.PASSWORD_CHANGE_CODE);
    throw new ApiError(502, 'We couldn’t email your code. Ask your admin to check your email address.', {
      code: 'EMAIL_FAILED',
    });
  }
  return { sentTo: maskEmail(user.email), expiresInMinutes: CODE_TTL_MINUTES };
}

export async function changePassword(
  actor,
  { currentPassword, newPassword, code },
  requestInfo,
  currentRefreshToken,
) {
  const user = await User.findById(actor.id).select('+password');
  if (!user) throw ApiError.notFound('User not found');
  const current = await sessionService.sessionInfo(currentRefreshToken);

  // Someone on a temporary password who signed in with an email code has already proved who
  // they are, and may not know the temporary password: they can skip it.
  const maySkipCurrent = user.mustChangePassword && current?.method === 'email_code';
  if (!currentPassword && !maySkipCurrent) {
    throw ApiError.badRequest('Current password is required', { code: 'INVALID_CURRENT_PASSWORD' });
  }
  if (currentPassword && !(await user.isPasswordCorrect(currentPassword))) {
    // 400 rather than 401: the session is fine, the input is wrong.
    throw ApiError.badRequest('Current password is incorrect', { code: 'INVALID_CURRENT_PASSWORD' });
  }

  // When switched on: the emailed code proves they can read their work email too.
  if (await changeNeedsCode()) {
    if (!code) throw ApiError.badRequest('Enter the code we emailed you', { code: 'CODE_REQUIRED' });
    const result = await oneTimeTokenService.checkCode(user._id, TOKEN_TYPES.PASSWORD_CHANGE_CODE, code);
    if (result === 'wrong') throw ApiError.badRequest('That code isn’t right', { code: 'CODE_WRONG' });
    if (result === 'expired') {
      throw ApiError.badRequest('This code has expired. Send a new one.', { code: 'CODE_EXPIRED' });
    }
  }

  const persistent = Boolean(current?.persistent);

  user.password = newPassword;
  user.mustChangePassword = false;
  user.tokenVersion += 1;
  await user.save();

  await Promise.all([
    sessionService.revokeAllSessions(user._id),
    recordAudit({
      actor,
      action: AUDIT_ACTIONS.AUTH_PASSWORD_CHANGE,
      target: { type: 'user', id: user._id },
      requestInfo,
    }),
  ]);
  runInBackground(emailService.sendPasswordChanged(user), 'Failed to send password-changed email');

  const method = current?.method ?? 'password';
  const tokens = await issueAuthTokens(user, requestInfo, { persistent, method });
  return { ...(await toSessionPayload(user, method)), ...tokens };
}
