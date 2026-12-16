/**
 * Checks an Indian phone number as it's typed: "98765 43210", "+91 98765-43210", "098765 43210",
 * "919876543210". Landlines need their area code with a 0 ("0172 234 5678") or +91. Numbers from
 * another country (+ and a code other than 91) are left to the server, which checks them fully.
 *
 * Returns { state, message?, digits }:
 *   state  'empty' | 'short' (still typing) | 'invalid' | 'valid'
 *   digits the 10-digit national number when it's Indian
 */
export function checkPhone(text, { tollFree = false } = {}) {
  const raw = String(text ?? '').trim()
  if (!raw) return { state: 'empty', digits: '' }
  if (/[^\d\s+().-]/.test(raw)) return { state: 'invalid', message: 'Use digits only', digits: '' }

  const all = raw.replace(/\D/g, '')
  // Company care lines can be toll-free: 1800 / 1860, 10 or 11 digits.
  if (tollFree && /^18[06]0/.test(all)) {
    if (all.length < 10) return { state: 'short', message: 'Enter the full toll-free number', digits: all }
    return all.length <= 11 ? { state: 'valid', digits: all } : { state: 'invalid', message: 'Too many digits', digits: all }
  }
  if (raw.startsWith('+') && !all.startsWith('91')) {
    if (all.length < 8) return { state: 'short', message: 'Enter the full number with its country code', digits: all }
    if (all.length > 15) return { state: 'invalid', message: 'Too many digits for a phone number', digits: all }
    return { state: 'valid', digits: all }
  }

  let national = all
  let prefixed = false
  if (all.startsWith('91') && all.length === 12) {
    national = all.slice(2)
    prefixed = true
  } else if (all.startsWith('0') && all.length === 11) {
    national = all.slice(1)
    prefixed = true
  }
  if (national.startsWith('0')) {
    return { state: national.length < 11 ? 'short' : 'invalid', message: 'Enter the number after the 0', digits: national }
  }
  if (national.length < 10) {
    return { state: 'short', message: `Enter all 10 digits (${national.length} so far)`, digits: national }
  }
  if (national.length > 10) {
    return { state: 'invalid', message: 'Too many digits: an Indian number has 10', digits: national }
  }
  if (/^(\d)\1{9}$/.test(national) || national === '1234567890' || national === '9876543210') {
    return { state: 'invalid', message: 'That doesn’t look like a real number', digits: national }
  }
  if (/^[6-9]/.test(national)) return { state: 'valid', digits: national }
  // A landline written with its area code (011 Delhi, 0172 Chandigarh, 022 Mumbai…).
  if (prefixed) return { state: 'valid', digits: national }
  return {
    state: 'invalid',
    message: 'Mobile numbers start with 6, 7, 8 or 9. For a landline, add the area code with 0 (0172 234 5678).',
    digits: national,
  }
}

/** Keeps only what a phone number can contain, as it's typed. */
export const phoneInput = (text) => text.replace(/[^\d\s+().-]/g, '').slice(0, 20)

/** Whether a phone value can be sent: valid, or empty when the field is optional. */
export function phoneOk(value, { optional = false, tollFree = false } = {}) {
  const { state } = checkPhone(value, { tollFree })
  return state === 'valid' || (optional && state === 'empty')
}
