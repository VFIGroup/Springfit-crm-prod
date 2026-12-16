/**
 * Phone numbers arrive in every format ("098765 43210", "+91-98765-43210", "919876543210").
 * Everything is normalized to E.164 ("+919876543210") before it is hashed or stored, so the
 * same person is always recognised as the same lead whichever source they came from.
 */
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { config } from '#config/env.js';

/** "+919876543210", or null if the input isn't a valid phone number. */
export function normalizePhone(raw, defaultCountry = config.leads.defaultPhoneCountry) {
  if (!raw) return null;
  const input = String(raw).trim();
  if (input.length > 32) return null;

  let parsed = parsePhoneNumberFromString(input, defaultCountry);
  // "919876543210": digits with the country code but no "+". Common in ad platform exports.
  if (!parsed?.isValid() && /^\d{11,15}$/.test(input)) parsed = parsePhoneNumberFromString(`+${input}`);
  return parsed?.isValid() ? parsed.number : null;
}

/**
 * For people we keep as customers: also refuses Indian numbers that pass the library but are
 * typos or placeholders (one digit ten times, 1234567890).
 */
export function normalizeCustomerPhone(raw) {
  const e164 = normalizePhone(raw);
  if (!e164?.startsWith('+91')) return e164;
  const national = e164.slice(3);
  // 10 digits; landline area codes may start with 1 (011 Delhi, 0172 Chandigarh), never 0.
  if (national.length !== 10 || national.startsWith('0')) return null;
  if (/^(\d)\1{9}$/.test(national) || national === '1234567890') return null;
  return e164;
}

/** "+91 98765 43210" for display. Falls back to the stored value. */
export function formatPhone(e164) {
  if (!e164) return e164;
  return parsePhoneNumberFromString(e164)?.formatInternational() ?? e164;
}

/**
 * "+91 98XXXXXX10": country code, first two and last two digits of the national number.
 * Stored next to the encrypted number, so lists never need to decrypt for masked viewers.
 */
export function maskE164(e164) {
  if (!e164) return e164;
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed) return 'X'.repeat(String(e164).replace(/\D/g, '').length);
  const national = String(parsed.nationalNumber);
  const masked =
    national.length <= 4
      ? 'X'.repeat(national.length)
      : `${national.slice(0, 2)}${'X'.repeat(national.length - 4)}${national.slice(-2)}`;
  return `+${parsed.countryCallingCode} ${masked}`;
}
