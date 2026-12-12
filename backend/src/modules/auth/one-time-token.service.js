import { randomInt } from 'node:crypto';
import { ApiError } from '#utils/api-error.js';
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

const CODE_MAX_ATTEMPTS = 5;
const CODE_RESEND_AFTER_MS = 30 * 1000;
const codeHash = (userId, code) => hashToken(`${userId}:${code}`);

/**
 * A 6-digit code for an email (e.g. to confirm a password change). Replaces any earlier code
 * of the same type; asking again within 30 seconds is refused.
 */
export async function issueCode(userId, type, ttlMs) {
  const recent = await OneTimeToken.exists({
    user: userId,
    type,
    createdAt: { $gt: new Date(Date.now() - CODE_RESEND_AFTER_MS) },
  });
  if (recent) {
    throw ApiError.tooManyRequests('A code was just sent. Wait a few seconds before asking again.', {
      code: 'CODE_RECENTLY_SENT',
    });
  }
  await OneTimeToken.deleteMany({ user: userId, type });
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await OneTimeToken.create({
    user: userId,
    type,
    tokenHash: codeHash(userId, code),
    expiresAt: new Date(Date.now() + ttlMs),
  });
  return code;
}

/**
 * Checks a code. 'ok' uses it up. A wrong code counts an attempt; after 5 the code is gone.
 * Returns 'ok' | 'wrong' | 'expired' (no live code: never sent, expired or used up).
 */
export async function checkCode(userId, type, code) {
  const record = await OneTimeToken.findOne({ user: userId, type, expiresAt: { $gt: new Date() } });
  if (!record) return 'expired';
  if (record.tokenHash === codeHash(userId, code)) {
    // Atomic: two requests with the same code can't both succeed.
    const used = await OneTimeToken.findOneAndDelete({ _id: record._id });
    return used ? 'ok' : 'expired';
  }
  const updated = await OneTimeToken.findOneAndUpdate(
    { _id: record._id },
    { $inc: { attempts: 1 } },
    { new: true },
  );
  if (updated && updated.attempts >= CODE_MAX_ATTEMPTS) {
    await OneTimeToken.deleteOne({ _id: record._id });
    return 'expired';
  }
  return 'wrong';
}
