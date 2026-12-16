/**
 * Refresh-token sessions.
 *
 * A refresh token looks like `<sessionId>.<secret>`. Only a hash of the secret is stored.
 * Every refresh replaces the secret ("rotation"). If an old secret is ever presented again,
 * someone has a copied token, so the whole session is revoked and the device must log in again.
 *
 * Sessions are either persistent ("Keep me signed in": REFRESH_TOKEN_TTL_DAYS) or short
 * (SESSION_TTL_HOURS, and the browser drops the cookie when it closes).
 */
import mongoose from 'mongoose';
import { config } from '#config/env.js';
import { ApiError } from '#utils/api-error.js';
import { generateSecureToken, hashToken } from '#utils/crypto.js';
import { Session } from './session.model.js';

const MAX_USER_AGENT_LENGTH = 512;

const buildRefreshToken = (sessionId, secret) => `${sessionId}.${secret}`;

function parseRefreshToken(refreshToken) {
  const [sessionId, secret] = String(refreshToken).split('.');
  if (!secret || !mongoose.isValidObjectId(sessionId)) return null;
  return { sessionId, secret };
}

const expiryFor = (persistent) =>
  new Date(Date.now() + (persistent ? config.auth.refreshTokenTtlMs : config.auth.sessionTtlMs));

const clientFields = ({ ip, userAgent } = {}) => ({
  ip,
  userAgent: userAgent?.slice(0, MAX_USER_AGENT_LENGTH),
});

const invalidRefreshToken = () =>
  ApiError.unauthorized('Your session has expired. Please log in again.', { code: 'INVALID_REFRESH_TOKEN' });

/** Starts a new session and returns its refresh token. */
export async function createSession(userId, requestInfo, { persistent = false, method = 'password' } = {}) {
  const secret = generateSecureToken();
  const session = await Session.create({
    user: userId,
    tokenHash: hashToken(secret),
    persistent,
    method,
    expiresAt: expiryFor(persistent),
    ...clientFields(requestInfo),
  });
  return buildRefreshToken(session.id, secret);
}

/**
 * Validates a refresh token and swaps it for a new one.
 * The swap only succeeds if the stored hash still matches, so the same token can't be used
 * twice even by two requests arriving at the same moment.
 */
export async function rotateSession(refreshToken, requestInfo) {
  const parsed = parseRefreshToken(refreshToken);
  if (!parsed) throw invalidRefreshToken();
  const currentHash = hashToken(parsed.secret);

  const current = await Session.findOne({ _id: parsed.sessionId, expiresAt: { $gt: new Date() } })
    .select('tokenHash persistent method')
    .lean();

  const newSecret = generateSecureToken();
  const session =
    current?.tokenHash === currentHash
      ? await Session.findOneAndUpdate(
          { _id: parsed.sessionId, tokenHash: currentHash },
          {
            tokenHash: hashToken(newSecret),
            expiresAt: expiryFor(current.persistent),
            lastUsedAt: new Date(),
            ...clientFields(requestInfo),
          },
          { returnDocument: 'after' },
        )
      : null;

  if (!session) {
    // Expired, or an already-rotated token was replayed (possible theft): end the session.
    await Session.deleteOne({ _id: parsed.sessionId });
    throw invalidRefreshToken();
  }

  return {
    sessionId: session.id,
    userId: session.user,
    persistent: session.persistent,
    method: session.method ?? 'password',
    refreshToken: buildRefreshToken(session.id, newSecret),
  };
}

/** The session behind this refresh token: { persistent, method }, or null. */
export async function sessionInfo(refreshToken) {
  const parsed = parseRefreshToken(refreshToken);
  if (!parsed) return null;
  return Session.findOne({ _id: parsed.sessionId, tokenHash: hashToken(parsed.secret) })
    .select('persistent method')
    .lean();
}

/** Whether the session behind this refresh token was started with "Keep me signed in". */
export async function isPersistentSession(refreshToken) {
  return Boolean((await sessionInfo(refreshToken))?.persistent);
}

export async function revokeSession(sessionId) {
  await Session.deleteOne({ _id: sessionId });
}

/** Ends the session behind this refresh token. Returns whose it was (null if there was none). */
export async function revokeSessionByToken(refreshToken) {
  const parsed = parseRefreshToken(refreshToken);
  if (!parsed) return null;
  const session = await Session.findOneAndDelete({
    _id: parsed.sessionId,
    tokenHash: hashToken(parsed.secret),
  })
    .select('user')
    .lean();
  return session?.user ?? null;
}

export async function revokeAllSessions(userId) {
  await Session.deleteMany({ user: userId });
}
