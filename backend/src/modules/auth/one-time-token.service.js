import { generateSecureToken, hashToken } from '#utils/crypto.js';
import { OneTimeToken } from './one-time-token.model.js';

/**
 * Creates a new token and returns the raw value (to put in an email link).
 * Any older token of the same type for this user stops working, so only the latest link is valid.
 */
export async function issueToken(userId, type, ttlMs) {
  await OneTimeToken.deleteMany({ user: userId, type });

  const token = generateSecureToken();
  await OneTimeToken.create({
    user: userId,
    type,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + ttlMs),
  });
  return token;
}

/**
 * Uses up a token. Returns the user id it belongs to, or null if it's invalid, expired or already used.
 * Find-and-delete is atomic, so a token can never be used twice.
 */
export async function consumeToken(token, type) {
  const record = await OneTimeToken.findOneAndDelete({
    tokenHash: hashToken(token),
    type,
    expiresAt: { $gt: new Date() },
  });
  return record?.user ?? null;
}

export async function revokeTokens(userId, type) {
  await OneTimeToken.deleteMany({ user: userId, type });
}
