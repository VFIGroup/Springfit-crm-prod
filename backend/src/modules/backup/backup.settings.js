/** The settings backup: everything a new server needs that isn't in GitHub or the database. */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { config } from '#config/env.js';
import { BackupError } from './backup.errors.js';
import { run, withPrivateFolder } from './backup.tools.js';

const exec = promisify(execFile);
const BACKEND = fileURLToPath(new URL('../../../', import.meta.url));

/** The first one is required: it holds LEAD_DATA_KEY, without which phones and emails are lost. */
const DEFAULT_PATHS = [
  path.join(BACKEND, '.env'),
  path.join(BACKEND, 'ecosystem.config.cjs'),
  path.join(homedir(), '.pm2/dump.pm2'),
  '/etc/nginx/nginx.conf',
  '/etc/nginx/sites-available',
  '/etc/nginx/sites-enabled',
  '/etc/nginx/conf.d',
  '/etc/nginx/snippets',
  '/etc/systemd/system/pm2-ubuntu.service',
  '/etc/systemd/system/vfi-backup.service',
  '/etc/systemd/system/vfi-backup.timer',
  '/etc/systemd/system/vfi-restore-test.service',
  '/etc/systemd/system/vfi-restore-test.timer',
];

export const settingsPaths = () => config.backup.configPaths ?? DEFAULT_PATHS;

const versionOf = (command, args) =>
  exec(command, args, { timeout: 10_000 }).then(
    ({ stdout }) => stdout.trim().split('\n').at(-1),
    () => 'unknown',
  );

/** What was running, so a new server can be set up the same. */
export async function serverFacts() {
  const [commit, os, pm2, nginx] = await Promise.all([
    versionOf('git', ['-C', BACKEND, 'rev-parse', '--short', 'HEAD']),
    versionOf('uname', ['-sr']),
    versionOf('pm2', ['--version']),
    // "nginx version: nginx/1.28.0" goes to stderr.
    exec('nginx', ['-v']).then(
      ({ stderr }) => stderr.trim(),
      () => 'unknown',
    ),
  ]);
  return { commit, node: process.version, os, pm2, nginx };
}

/**
 * Packs the settings with tar and hands the stream to `consume`. Files keep their full path
 * ("etc/nginx/nginx.conf"). Returns { result, missing }: how many expected paths weren't there.
 */
export async function packSettings(facts, consume) {
  const paths = settingsPaths();
  if (!existsSync(paths[0])) throw new BackupError('SETTINGS_MISSING', `${paths[0]} is not there`);
  const present = paths.filter((item) => existsSync(item));
  return withPrivateFolder(async (folder) => {
    // Copied first: tar refuses a file that changes while it reads, and .env must never be half there.
    const env = path.join(folder, paths[0].replace(/^\//, ''));
    await mkdir(path.dirname(env), { recursive: true });
    await copyFile(paths[0], env);
    await writeFile(path.join(folder, 'SERVER.json'), `${JSON.stringify(facts, null, 2)}\n`);
    const relative = present.slice(1).map((item) => item.replace(/^\//, ''));
    const { child, done } = run(
      'tar',
      ['-cz', '-f', '-', '-C', folder, 'SERVER.json', paths[0].replace(/^\//, ''), '-C', '/', ...relative],
      { code: 'SETTINGS_FAILED', stdout: 'pipe' },
    );
    const [result] = await Promise.all([consume(child.stdout), done]);
    return { result, missing: paths.length - present.length };
  });
}
