/**
 * Masks a phone number, keeping the first two and last two digits: "+91 98765 43210" -> "91XXXXXXXX10".
 * Masking happens on the server so the full number never reaches the browser.
 */
export function maskPhone(phone) {
  if (!phone) return phone;
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length <= 4) return 'X'.repeat(digits.length);
  return `${digits.slice(0, 2)}${'X'.repeat(digits.length - 4)}${digits.slice(-2)}`;
}

/** "priya.sharma@gmail.com" -> "pr•••@gmail.com". The domain stays visible; it identifies nobody. */
export function maskEmail(email) {
  if (!email) return email;
  const [local, domain] = String(email).split('@');
  if (!domain) return '•••';
  return `${local.slice(0, Math.min(2, Math.max(local.length - 1, 1)))}•••@${domain}`;
}
