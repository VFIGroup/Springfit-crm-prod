/** Runs mongodump, mongorestore, mongod and tar. Passwords never go in arguments or logs. */
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { config } from '#config/env.js';
import { BackupError, withoutSecrets } from './backup.errors.js';

const TAIL = 4000;

export const toolPath = (name) => (config.backup.toolsDir ? path.join(config.backup.toolsDir, name) : name);

/**
 * Starts a program. `done` resolves with the end of what it printed on stderr, or rejects with a
 * BackupError(code). Only PATH and HOME are passed on: the CRM's secrets are not.
 */
export function run(command, args, { code, stdin = 'ignore', stdout = 'ignore', cwd } = {}) {
  const child = spawn(command, args, {
    cwd,
    stdio: [stdin, stdout, 'pipe'],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: 'C' },
  });
  let tail = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text) => {
    tail = (tail + text).slice(-TAIL * 10);
  });
  const done = new Promise((resolve, reject) => {
    child.on('error', (error) => reject(new BackupError(`${code}_NOT_FOUND`, `${command}: ${error.code}`)));
    child.on('close', (status, signal) => {
      if (status === 0) resolve(tail);
      else
        reject(new BackupError(code, withoutSecrets(tail).slice(-TAIL) || `${command}: ${signal ?? status}`));
    });
  });
  done.catch(() => {}); // awaited together with the stream it feeds
  return { child, done };
}

/** A folder only this user can read, deleted afterwards. In memory (/dev/shm) where there is one. */
export async function withPrivateFolder(fn, { base = existsSync('/dev/shm') ? '/dev/shm' : tmpdir() } = {}) {
  const folder = await mkdtemp(path.join(base, 'vfi-backup-'));
  await chmod(folder, 0o700);
  try {
    return await fn(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * Dumps the database (read-only) and hands the stream to `consume`. The address goes to mongodump
 * in a private file, never as an argument other users of the server could see.
 */
export async function dumpDatabase({ uri, database }, consume) {
  return withPrivateFolder(async (folder) => {
    const file = path.join(folder, 'mongodump.yaml');
    await writeFile(file, `uri: ${JSON.stringify(uri)}\n`, { mode: 0o600 });
    const inUri = /^mongodb(?:\+srv)?:\/\/[^/]+\/[^?]/.test(uri);
    const { child, done } = run(
      toolPath('mongodump'),
      [
        `--config=${file}`,
        ...(inUri ? [] : [`--db=${database}`]),
        '--archive',
        '--gzip',
        '--numParallelCollections=1',
      ],
      { code: 'DUMP_FAILED', stdout: 'pipe' },
    );
    try {
      const [result] = await Promise.all([consume(child.stdout), done]);
      return result;
    } catch (error) {
      child.kill();
      // The tool's own reason explains more than "the stream ended early".
      await done;
      throw error;
    }
  });
}
