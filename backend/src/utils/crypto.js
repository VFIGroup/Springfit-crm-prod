import { createHash, randomBytes } from 'node:crypto';

/** Cryptographically secure, URL-safe random token (256 bits by default). */
export function generateSecureToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

/**
 * One-way hash for tokens we store in the database (refresh, reset, verification).
 * If the DB leaks, the stored hashes can't be used to log in or reset passwords.
 * SHA-256 is enough here because the tokens are long and random (unlike passwords).
 */
export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}
