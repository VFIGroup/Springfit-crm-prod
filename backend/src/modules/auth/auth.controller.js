/**
 * HTTP layer for auth: reads the request, calls the service, sets cookies, sends the response.
 * The access token goes in the JSON body (frontend keeps it in memory);
 * the refresh token only ever travels in the httpOnly cookie.
 */
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo } from '#utils/request.js';
import { clearRefreshTokenCookie, getRefreshTokenCookie, setRefreshTokenCookie } from './auth.cookies.js';
import { config } from '#config/env.js';
import { emailService } from '#services/email/email.service.js';
import * as authService from './auth.service.js';
import { getSecuritySettings } from './security-settings.model.js';

/** Sets the refresh cookie and returns what the client gets: { user, permissions, accessToken }. */
function startSession(res, { refreshToken, persistent, ...session }) {
  setRefreshTokenCookie(res, refreshToken, { persistent });
  return session;
}

export async function login(req, res) {
  const session = await authService.login(req.body, getRequestInfo(req));
  sendSuccess(res, { message: 'Logged in successfully', data: startSession(res, session) });
}

export async function requestLoginCode(req, res) {
  const data = await authService.requestLoginCode(req.body.email, getRequestInfo(req));
  sendSuccess(res, { message: 'If an account exists for this email, we sent it a sign-in code.', data });
}

export async function loginWithCode(req, res) {
  const session = await authService.loginWithCode(req.body, getRequestInfo(req));
  sendSuccess(res, { message: 'Logged in successfully', data: startSession(res, session) });
}

export async function refresh(req, res) {
  try {
    const session = await authService.refresh(getRefreshTokenCookie(req), getRequestInfo(req));
    sendSuccess(res, { message: 'Session refreshed', data: startSession(res, session) });
  } catch (error) {
    clearRefreshTokenCookie(res);
    throw error;
  }
}

export async function logout(req, res) {
  await authService.logout(getRefreshTokenCookie(req), getRequestInfo(req));
  clearRefreshTokenCookie(res);
  sendSuccess(res, { message: 'Logged out successfully' });
}

export async function logoutAllDevices(req, res) {
  await authService.logoutAllDevices(req.user, getRequestInfo(req));
  clearRefreshTokenCookie(res);
  sendSuccess(res, { message: 'Logged out from all devices' });
}

export async function options(_req, res) {
  // Outside production, emails are printed to the server console, so the flow can be tried.
  const passwordResetByEmail = emailService.status().enabled || !config.isProduction;
  const { passwordChangeCode } = await getSecuritySettings();
  sendSuccess(res, {
    data: {
      passwordResetByEmail,
      passwordChangeCode: passwordChangeCode && emailService.status().enabled,
      emailSignIn: await authService.emailSignInAvailable(),
    },
  });
}

export async function forgotPassword(req, res) {
  authService.requestPasswordReset(req.body.email);
  sendSuccess(res, {
    message: 'If an account exists for this email, a password reset link has been sent.',
  });
}

export async function resetPassword(req, res) {
  await authService.resetPassword(req.body, getRequestInfo(req));
  sendSuccess(res, { message: 'Password has been reset. Please log in with your new password.' });
}

export async function requestPasswordResetCode(req, res) {
  const data = await authService.requestPasswordResetCode(req.body.email, getRequestInfo(req));
  sendSuccess(res, {
    message: 'If an account exists for this email, we sent it a password reset code.',
    data,
  });
}

export async function resetPasswordWithCode(req, res) {
  await authService.resetPasswordWithCode(req.body, getRequestInfo(req));
  sendSuccess(res, { message: 'Password has been reset. Please log in with your new password.' });
}

export async function sendPasswordChangeCode(req, res) {
  const data = await authService.sendPasswordChangeCode(req.user);
  sendSuccess(res, { message: `We emailed a code to ${data.sentTo}`, data });
}

export async function changePassword(req, res) {
  const session = await authService.changePassword(
    req.user,
    req.body,
    getRequestInfo(req),
    getRefreshTokenCookie(req),
  );
  sendSuccess(res, {
    message: 'Password changed successfully. Other devices have been signed out.',
    data: startSession(res, session),
  });
}
