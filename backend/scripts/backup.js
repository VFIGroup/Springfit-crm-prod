/**
 * Automatic backups (docs/backups.md). The timers in deploy/backup run the first two.
 *
 *   npm run backup -- run            Back up the database and the server settings to the bucket
 *   npm run backup -- restore-test   Restore the newest backup into a throwaway database and compare
 *   npm run backup -- check          Are the tools, keys, bucket and disk ready? Changes nothing
 *   npm run backup -- status         The last runs, and anything wrong
 */
import { existsSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import path from 'node:path';
import { config } from '#config/env.js';
import { runBackup } from '#modules/backup/backup.create.js';
import { readTestKey } from '#modules/backup/backup.crypto.js';
import { backupStatus } from '#modules/backup/backup.health.js';
import { newestBackup, runRestoreTest } from '#modules/backup/backup.restore-test.js';
import { settingsPaths } from '#modules/backup/backup.settings.js';
import { bucketProtection } from '#modules/backup/backup.storage.js';
import { run, toolPath } from '#modules/backup/backup.tools.js';
import { fail, withDatabase } from './cli.js';
import { bad, formatDate, heading, info, ok } from './inbound-tools.js';

const USAGE = 'npm run backup -- <run | restore-test | check | status>';
const megabytes = (bytes) => `${(bytes / 1024 ** 2).toFixed(1)} MB`;

/** Ends with an error status when it failed, so systemd tries again and shows it as failed. */
function report(result, good) {
  if (result.ok) ok(good);
  else fail(`Failed at "${result.step}" (${result.code})`);
}

async function backup() {
  const result = await runBackup();
  report(
    result,
    `${result.name}: ${megabytes(result.databaseBytes ?? 0)}, ${result.collections} collections, ${result.documents} documents, kept as ${result.tiers?.join(' + ')}`,
  );
}

async function restoreTest() {
  const result = await runRestoreTest();
  report(
    result,
    `${result.name} restored: ${result.collections} collections, ${result.documents} documents, ${result.indexes} indexes, ${result.decryptedSamples} encrypted fields read`,
  );
}

async function check() {
  let problems = 0;
  const test = async (label, fn) => {
    try {
      ok(`${label}${(await fn()) ?? ''}`);
    } catch (error) {
      problems += 1;
      bad(`${label}: ${error.message}`);
    }
  };
  heading('This server');
  const tools = [
    [toolPath('mongodump'), 'DUMP_TOOL'],
    [toolPath('mongorestore'), 'RESTORE_TOOL'],
    [config.backup.mongod, 'MONGOD'],
  ];
  for (const [command, code] of tools)
    await test(path.basename(command), () => run(command, ['--version'], { code }).done.then(() => ''));
  await test('Keys', async () => {
    const { recipient } = await readTestKey(config.backup.testKeyFile);
    if (recipient === config.backup.recoveryKey) throw new Error('both keys are the same one');
    return ': the recovery key (public half) and a separate restore-test key';
  });
  await test('Settings files', () => {
    const missing = settingsPaths().filter((item) => !existsSync(item));
    if (missing.includes(settingsPaths()[0])) throw new Error('backend/.env is not there');
    return missing.length ? `, but not there: ${missing.join(', ')}` : '';
  });
  await test('Disk', async () => {
    const disk = await statfs(path.parse(config.backup.dir).root);
    return `: ${megabytes(disk.bavail * disk.bsize)} free`;
  });

  heading('The bucket');
  await test('Reachable', () =>
    newestBackup().then(
      ({ name }) => `, newest backup ${name}`,
      (error) => {
        if (error.code === 'NO_BACKUP') return ', no backup in it yet';
        throw error;
      },
    ));
  const names = {
    private: 'All public access is blocked',
    versioned: 'Versioning (an overwritten backup can be brought back)',
    locked: 'Object lock (a new backup can’t be deleted)',
    retentionMatches: 'Old backups are deleted after the days set in .env',
  };
  for (const [key, value] of Object.entries(await bucketProtection())) {
    if (value === true) ok(names[key]);
    else if (value === null) info(`? ${names[key]}: this server may not look`);
    else {
      problems += 1;
      bad(names[key]);
    }
  }
  if (problems) fail(`${problems} thing(s) to fix`);
}

async function status() {
  const { state, problems, runs } = await backupStatus();
  heading(`Backups: ${state}`);
  for (const problem of problems) bad(`${problem.title}. ${problem.detail}`);
  for (const item of runs.slice(0, 15)) {
    const line = `${formatDate(item.startedAt)}  ${item.kind === 'backup' ? 'backup      ' : 'restore test'}  ${item.status}`;
    info(
      `${line}${item.bytes ? `  ${megabytes(item.bytes)}` : ''}${item.problem ? `  ${item.problem}` : ''}`,
    );
  }
}

const COMMANDS = { run: backup, 'restore-test': restoreTest, check, status };
const command = COMMANDS[process.argv[2]];
if (!command) fail(`Usage: ${USAGE}`);
else if (!config.backup.enabled) fail('Automatic backups are off: BACKUP_S3_BUCKET is not set in .env.');
else await withDatabase(command);
