import { randomInt } from 'node:crypto';
import bcrypt from 'bcrypt';
import { config } from '#config/env.js';

// Native bcrypt runs on libuv's thread pool, so hashing doesn't block the event loop.

export function hashPassword(plainPassword) {
  return bcrypt.hash(plainPassword, config.auth.bcryptSaltRounds);
}

export function verifyPassword(plainPassword, passwordHash) {
  return bcrypt.compare(plainPassword, passwordHash);
}

let dummyHashPromise;

/**
 * Burn the same CPU time as a real password check when the email doesn't exist,
 * so attackers can't tell registered emails apart by measuring response time.
 */
export async function simulatePasswordCheck(plainPassword) {
  dummyHashPromise ??= hashPassword('timing-attack-dummy-password');
  await verifyPassword(plainPassword, await dummyHashPromise);
  return false;
}

const TEMPORARY_PASSWORD_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/**
 * A random password for an admin to hand to a new user. Avoids look-alike characters
 * (0/O, 1/l/I) so it can be read out or typed easily, and always passes the password rules.
 */
export function generateTemporaryPassword(length = 14) {
  for (;;) {
    const password = Array.from(
      { length },
      () => TEMPORARY_PASSWORD_CHARS[randomInt(TEMPORARY_PASSWORD_CHARS.length)],
    ).join('');
    if (/[A-Za-z]/.test(password) && /\d/.test(password)) return password;
  }
}
