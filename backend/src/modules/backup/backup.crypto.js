/**
 * Encryption of backup files, in the age format (age-encryption.org): standard, authenticated (a
 * changed or cut-off file fails to open), and openable with the ordinary `age` tool.
 *
 * Two keys, on purpose:
 *  - the recovery key opens everything. Its private half is kept by people, never on the server or
 *    in AWS, so neither a stolen server nor a stolen bucket can open the settings backup;
 *  - the restore-test key is on the server and opens database backups only (weekly restore test).
 *    Phones and emails inside are still encrypted with LEAD_DATA_KEY, which that key can't reach.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Decrypter, Encrypter, identityToRecipient } from 'age-encryption';
import { BackupError } from './backup.errors.js';

/** The private key in an age key file ("# comment" lines and one AGE-SECRET-KEY-1… line). */
export const identityIn = (text) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.startsWith('AGE-SECRET-KEY-')) ?? null;

export async function readTestKey(file) {
  const info = await stat(file).catch(() => null);
  if (!info) throw new BackupError('TEST_KEY_MISSING', 'The restore-test key file is missing');
  if (info.mode & 0o077)
    throw new BackupError('TEST_KEY_OPEN', 'The restore-test key file must be chmod 600');
  const identity = identityIn(await readFile(file, 'utf8'));
  if (!identity) throw new BackupError('TEST_KEY_BAD', 'The restore-test key file holds no key');
  return { identity, recipient: await identityToRecipient(identity) };
}

/** Passes data through while hashing and counting it. */
function meter() {
  const hash = createHash('sha256');
  const result = { bytes: 0 };
  const stream = new Transform({
    transform(chunk, _encoding, done) {
      hash.update(chunk);
      result.bytes += chunk.length;
      done(null, chunk);
    },
    flush(done) {
      result.sha256 = hash.digest('hex');
      done();
    },
  });
  return { stream, result };
}

/** Encrypts `source` (a Node stream) into `file` for these public keys. Returns { bytes, sha256 }. */
export async function encryptToFile(source, file, recipients) {
  const encrypter = new Encrypter();
  for (const recipient of recipients) encrypter.addRecipient(recipient);
  const encrypted = Readable.fromWeb(await encrypter.encrypt(Readable.toWeb(source)));
  const { stream, result } = meter();
  await pipeline(encrypted, stream, createWriteStream(file, { mode: 0o600, flags: 'wx' }));
  return result;
}

/** The decrypted content of `file` as a Node stream. Throws at once when the key doesn't fit. */
export async function decryptedStream(file, { identity, passphrase }) {
  const decrypter = new Decrypter();
  if (passphrase) decrypter.addPassphrase(passphrase);
  else decrypter.addIdentity(identity);
  return Readable.fromWeb(await decrypter.decrypt(Readable.toWeb(createReadStream(file))));
}

/** How many keys can open this file (its header names one "-> X25519" line per key). */
export async function keyCount(file) {
  const handle = await open(file);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(8192), 0, 8192, 0);
    const text = buffer.subarray(0, bytesRead).toString('latin1');
    const end = text.indexOf('\n---');
    if (!text.startsWith('age-encryption.org/v1\n') || end < 0) return 0;
    return text.slice(0, end).match(/^-> X25519 /gm)?.length ?? 0;
  } finally {
    await handle.close();
  }
}

export async function hashFile(file) {
  const { stream, result } = meter();
  stream.resume();
  await pipeline(createReadStream(file), stream);
  return result;
}
