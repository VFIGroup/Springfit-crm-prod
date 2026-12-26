/**
 * The keys of the automatic backups (docs/backups.md). Works on its own: no .env and no database,
 * so it also opens backups on a new computer after the server is lost.
 *
 *   npm run backup-keys -- recovery --out <file>   On YOUR computer, never on the server. Makes the
 *                                                  recovery key, locked with a passphrase you choose
 *   npm run backup-keys -- test --out <file>       On the server. Makes the restore-test key
 *   npm run backup-keys -- open --key <file> --in <backup.age> --out <file>
 *                                                  Opens a backup file with either key
 *
 * "recovery" and "test" print the public half, which goes in backend/.env (it is not a secret).
 * The files are ordinary age files: the `age` tool opens them too.
 */
import { spawnSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { access, readFile, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from 'age-encryption';
import { decryptedStream, identityIn } from '../src/modules/backup/backup.crypto.js';

const MIN_PASSPHRASE = 14;
const { positionals, values: flags } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string' }, key: { type: 'string' }, in: { type: 'string' } },
});

const need = (name) => {
  if (!flags[name]) throw new Error(`--${name} <file> is missing`);
  return flags[name];
};

/**
 * Questions share one reader, so piped answers aren't lost. What is typed isn't shown: that is
 * switched off before the first question appears, and back on when the command ends.
 */
const reader = createInterface({ input: process.stdin, terminal: false });
const lines = reader[Symbol.asyncIterator]();
const showTyping = (mode) => {
  if (process.stdin.isTTY) spawnSync('stty', [mode], { stdio: ['inherit', 'ignore', 'ignore'] });
};
async function askHidden(question) {
  showTyping('-echo');
  process.stderr.write(question);
  const { value } = await lines.next();
  if (process.stdin.isTTY) process.stderr.write('\n');
  return value ?? '';
}
// Ctrl+C at a question must not leave a terminal that hides what is typed.
process.on('SIGINT', () => {
  showTyping('echo');
  process.exit(130);
});

async function newKey() {
  const identity = await generateX25519Identity();
  const recipient = await identityToRecipient(identity);
  return { recipient, text: `# public key: ${recipient}\n${identity}\n` };
}

async function recovery() {
  const out = need('out');
  const passphrase = await askHidden(`Passphrase for the recovery key (${MIN_PASSPHRASE}+ characters): `);
  if (passphrase.length < MIN_PASSPHRASE) throw new Error(`At least ${MIN_PASSPHRASE} characters, please`);
  if ((await askHidden('The same passphrase again: ')) !== passphrase)
    throw new Error('They are not the same');
  const { recipient, text } = await newKey();
  const encrypter = new Encrypter();
  encrypter.setPassphrase(passphrase);
  await writeFile(out, await encrypter.encrypt(text), { mode: 0o600, flag: 'wx' });
  console.log(`\nRecovery key saved in ${out}, locked with your passphrase.`);
  console.log(
    'Keep the file and the passphrase in two different safe places, never on the server or in AWS.',
  );
  console.log(`\nIn the server's backend/.env:\nBACKUP_RECOVERY_KEY=${recipient}\n`);
}

async function test() {
  const out = need('out');
  const { recipient, text } = await newKey();
  await writeFile(out, text, { mode: 0o600, flag: 'wx' });
  console.log(`Restore-test key saved in ${out}. Public half: ${recipient}`);
  console.log(`\nIn backend/.env:\nBACKUP_TEST_KEY_FILE=${out}\n`);
}

async function open() {
  const [keyFile, from, to] = [need('key'), need('in'), need('out')];
  // Before asking for a passphrase: a missing file must not look like a wrong key.
  for (const file of [keyFile, from])
    await access(file).catch((error) => {
      throw new Error(
        error.code === 'ENOENT' ? `There is no file ${file}` : `Can't read ${file} (${error.code})`,
      );
    });
  const bytes = await readFile(keyFile);
  let text = bytes.toString('utf8');
  if (text.startsWith('age-encryption.org/')) {
    const decrypter = new Decrypter();
    decrypter.addPassphrase(await askHidden('Passphrase of the recovery key: '));
    text = await decrypter.decrypt(bytes, 'text').catch(() => {
      throw new Error('That passphrase does not open this key');
    });
  }
  const identity = identityIn(text);
  if (!identity) throw new Error(`${keyFile} holds no key`);
  const source = await decryptedStream(from, { identity }).catch(() => {
    throw new Error('This key does not open this file');
  });
  try {
    await pipeline(source, createWriteStream(to, { mode: 0o600, flags: 'wx' }));
  } catch (error) {
    // A damaged file must not leave something behind that looks usable.
    if (error.code !== 'EEXIST') await rm(to, { force: true });
    throw error;
  }
  console.log(`Opened: ${to}`);
}

const command = { recovery, test, open }[positionals[0]];
try {
  if (!command)
    throw new Error('Usage: npm run backup-keys -- <recovery | test | open> (see the top of this file)');
  await command();
} catch (error) {
  console.error(`\n✖ ${error.message}\n`);
  process.exitCode = 1;
} finally {
  showTyping('echo');
  reader.close();
}
