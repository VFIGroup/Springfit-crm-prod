/**
 * How a person's contact details are stored: encrypted, plus a blind index for exact lookups and
 * a masked copy for display. Leads and customers use the same keys, so a customer's leads can be
 * found by phoneHash.
 */
import { blindIndex, encryptField } from './field-encryption.js';
import { maskEmail } from './mask.js';
import { maskE164 } from './phone.js';

/** "  Priya   Sharma " -> ["priya sharma", "priya", "sharma"] */
export function nameKeysFor(name) {
  const full = name.trim().replace(/\s+/g, ' ').toLowerCase();
  return [...new Set([full, ...full.split(' ')])].filter(Boolean);
}

/** Lookup key for the phone blind index (an E.164 number). Also used by search. */
export const phoneHashFor = (e164) => blindIndex(`phone:${e164}`);

/** Lookup key for the email blind index (a trimmed, lower-case address). */
export const emailHashFor = (email) => blindIndex(`email:${email}`);

/** "  Priya@Example.COM " -> "priya@example.com" */
export const normalizeEmail = (email) =>
  String(email ?? '')
    .trim()
    .toLowerCase();

/**
 * Stored fields for a phone (E.164) under a field prefix: { phoneEnc, phoneHash, phoneMasked }.
 * Null clears them.
 */
export function phoneFields(e164, prefix = 'phone') {
  return {
    [`${prefix}Enc`]: e164 ? encryptField(e164) : null,
    [`${prefix}Hash`]: e164 ? phoneHashFor(e164) : null,
    [`${prefix}Masked`]: e164 ? maskE164(e164) : null,
  };
}

/** Stored fields for an email: { emailEnc, emailHash, emailMasked }. Empty or null clears them. */
export function emailFields(email, prefix = 'email') {
  const value = email ? normalizeEmail(email) : '';
  return {
    [`${prefix}Enc`]: value ? encryptField(value) : null,
    [`${prefix}Hash`]: value ? emailHashFor(value) : null,
    [`${prefix}Masked`]: value ? maskEmail(value) : null,
  };
}
