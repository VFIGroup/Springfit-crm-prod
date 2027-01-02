/**
 * Encryption for sensitive fields at rest (lead phone numbers and emails).
 *
 * - `encryptField` / `decryptField`: AES-256-GCM with a random 12-byte IV per value. The stored
 *   form is "v1.<iv>.<tag>.<ciphertext>" (base64url), so the key can be rotated later by adding
 *   a "v2" without touching existing data.
 * - `blindIndex`: a keyed HMAC-SHA256 of a normalized value. Stored next to the ciphertext so
 *   we can look up and de-duplicate by exact value without decrypting anything. Without the key
 *   the hash can't be reversed or recomputed (unlike a plain SHA-256 of a phone number).
 *
 * Both keys are derived from LEAD_DATA_KEY with HKDF, so there is one secret to manage.
 * A leaked database dump contains no readable phone numbers or emails.
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { config } from '#config/env.js';

const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;

const deriveKey = (purpose) =>
  Buffer.from(hkdfSync('sha256', config.leads.dataKey, Buffer.alloc(0), `vfi-crm:${purpose}:${VERSION}`, 32));

const encryptionKey = deriveKey('field-encryption');
const indexKey = deriveKey('blind-index');

/** Returns the encrypted string, or null for empty input. */
export function encryptField(plaintext) {
  if (plaintext === null || plaintext === undefined || plaintext === '') return null;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.');
}

/** Reverses `encryptField`. Throws if the value was tampered with or the key is wrong. */
export function decryptField(stored) {
  if (!stored) return null;
  const [version, iv, tag, ciphertext] = String(stored).split('.');
  if (version !== VERSION || !iv || !tag || ciphertext === undefined) {
    throw new Error('Unrecognised encrypted field format');
  }
  const decipher = createDecipheriv(ALGORITHM, encryptionKey, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString(
    'utf8',
  );
}

/** Deterministic keyed hash for exact-match lookups. Normalize the value before calling. */
export function blindIndex(normalizedValue) {
  if (!normalizedValue) return null;
  return createHmac('sha256', indexKey).update(String(normalizedValue)).digest('base64url');
}

const BYTES_VERSION = 1;
const TAG_BYTES = 16;

/**
 * The same encryption for bytes, stored as bytes: <version><iv><tag><ciphertext>. A third smaller
 * than encryptField, for data kept in large numbers (imported chat history, uploaded files).
 */
export function encryptBytes(buffer) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(buffer), cipher.final()]);
  return Buffer.concat([Buffer.from([BYTES_VERSION]), iv, cipher.getAuthTag(), ciphertext]);
}

/** Reverses `encryptBytes`. Throws if the value was tampered with or the key is wrong. */
export function decryptBytes(stored) {
  const start = 1 + IV_BYTES + TAG_BYTES;
  if (!stored || stored.length < start || stored[0] !== BYTES_VERSION) {
    throw new Error('Unrecognised encrypted bytes format');
  }
  const decipher = createDecipheriv(ALGORITHM, encryptionKey, stored.subarray(1, 1 + IV_BYTES));
  decipher.setAuthTag(stored.subarray(1 + IV_BYTES, start));
  return Buffer.concat([decipher.update(stored.subarray(start)), decipher.final()]);
}
