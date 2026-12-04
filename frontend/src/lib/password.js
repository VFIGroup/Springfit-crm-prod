// Same alphabet as the backend: no look-alike characters (0/O, 1/l/I), easy to read out or type.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'

/** Unbiased random index below `max`, using the browser's secure random generator. */
function randomIndex(max) {
  const limit = Math.floor(0x1_0000_0000 / max) * max
  const buffer = new Uint32Array(1)
  do {
    crypto.getRandomValues(buffer)
  } while (buffer[0] >= limit)
  return buffer[0] % max
}

/** A temporary password for a new user. Always passes the password rules (letter + number). */
export function generateTemporaryPassword(length = 14) {
  for (;;) {
    const password = Array.from({ length }, () => ALPHABET[randomIndex(ALPHABET.length)]).join('')
    if (/[A-Za-z]/.test(password) && /\d/.test(password)) return password
  }
}
