/**
 * One automatic backup (`npm run backup -- run`, every night by deploy/backup/vfi-backup.timer):
 *
 *   1. checks the tools, the keys and the disk space;
 *   2. dumps the database, encrypted while it is written (nothing readable touches the disk);
 *   3. opens the file again with the restore-test key and reads it to the end;
 *   4. packs the server's settings, for the recovery key only;
 *   5. uploads both to the bucket, checks what S3 stored, and writes manifest.json last: a folder
 *      without a manifest is an unfinished backup and is never used;
 *   6. keeps the newest few on the server.
 */
import { mkdir, readdir, rm, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import mongoose from 'mongoose';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { withJobLease } from '#modules/system/job-lease.model.js';
import { BACKUP_KINDS, BACKUP_STATUSES, BackupRun } from './backup-run.model.js';
import { decryptedStream, encryptToFile, hashFile, keyCount, readTestKey } from './backup.crypto.js';
import { BackupError } from './backup.errors.js';
import { packSettings, serverFacts } from './backup.settings.js';
import { bucketProtection, list, upload } from './backup.storage.js';
import { dumpDatabase, run, toolPath } from './backup.tools.js';
import { tierFolders } from './retention.js';

const MIN_FREE_BYTES = 1024 ** 3;
const NAME = /^vfi-crm-\d{8}T\d{6}Z$/;
const ARCHIVE_MAGIC = 0x8199e26d; // the first four bytes of every mongodump archive
export const FILES = Object.freeze({
  database: 'database.archive.gz.age',
  settings: 'settings.tar.gz.age',
  manifest: 'manifest.json',
});

const nameFor = (at) => `vfi-crm-${at.toISOString().replace(/[-:]|\.\d+/g, '')}`;

/** Collection names with document and index counts. Reads nothing else. */
export async function inventory(db) {
  const result = {};
  const collections = await db.listCollections({}, { nameOnly: true }).toArray();
  for (const { name, type } of collections.sort((a, b) => a.name.localeCompare(b.name))) {
    if (type !== 'collection' || name.startsWith('system.')) continue;
    const collection = db.collection(name);
    result[name] = {
      documents: await collection.countDocuments({}),
      indexes: (await collection.indexes()).length,
    };
  }
  return result;
}

/** Records the run in the database, whatever happens, and passes `step` on so a failure says where. */
export async function recorded(kind, work, now = new Date()) {
  // A run that was cut off (power, restart) never said how it ended.
  await BackupRun.updateMany(
    { kind, status: BACKUP_STATUSES.RUNNING },
    { $set: { status: BACKUP_STATUSES.FAILED, code: 'INTERRUPTED', finishedAt: now } },
  );
  const doc = await BackupRun.create({ kind, status: BACKUP_STATUSES.RUNNING, startedAt: now });
  let current = 'start';
  const step = async (name) => {
    current = name;
    await BackupRun.updateOne({ _id: doc._id }, { $set: { step: name } });
    logger.info(`Backup: ${name}`);
  };
  try {
    const result = await work({ step, startedAt: now });
    await BackupRun.updateOne(
      { _id: doc._id },
      { $set: { ...result, status: BACKUP_STATUSES.OK, step: null, finishedAt: new Date() } },
    );
    return { ok: true, ...result };
  } catch (error) {
    const code = error instanceof BackupError ? error.code : 'UNEXPECTED';
    logger.error({ step: current, code }, `Backup failed: ${error.message}`);
    await BackupRun.updateOne(
      { _id: doc._id },
      { $set: { status: BACKUP_STATUSES.FAILED, step: current, code, finishedAt: new Date() } },
    ).catch(() => {});
    return { ok: false, step: current, code };
  }
}

/** One at a time, across processes. */
export async function runBackup() {
  if (!config.backup.enabled) throw new BackupError('NOT_CONFIGURED', 'BACKUP_S3_BUCKET is not set');
  const { ran, result } = await withJobLease('backup', () => recorded(BACKUP_KINDS.BACKUP, makeBackup));
  return ran ? result : { ok: false, step: 'start', code: 'ALREADY_RUNNING' };
}

async function makeBackup({ step, startedAt }) {
  const name = nameFor(startedAt);
  const folder = path.join(config.backup.dir, name);

  await step('checks');
  const testKey = await readTestKey(config.backup.testKeyFile);
  if (testKey.recipient === config.backup.recoveryKey)
    throw new BackupError('SAME_KEYS', 'The recovery key and the restore-test key must be different');
  await mkdir(config.backup.dir, { recursive: true, mode: 0o700 });
  const disk = await statfs(config.backup.dir);
  if (disk.bavail * disk.bsize < MIN_FREE_BYTES) throw new BackupError('DISK_FULL', 'Less than 1 GB free');
  await run(toolPath('mongodump'), ['--version'], { code: 'DUMP_TOOL' }).done;
  await list('daily/9999'); // can we reach the bucket at all, before working for minutes?
  await mkdir(folder, { mode: 0o700 });

  try {
    const { db } = mongoose.connection;
    const databaseFile = path.join(folder, FILES.database);
    const settingsFile = path.join(folder, FILES.settings);

    await step('database');
    const before = await inventory(db);
    const database = await dumpDatabase({ uri: config.mongo.uri, database: db.databaseName }, (stream) =>
      encryptToFile(stream, databaseFile, [config.backup.recoveryKey, testKey.recipient]),
    );
    const after = await inventory(db);

    await step('verify');
    await verifyDatabaseFile(databaseFile, database, testKey);

    await step('settings');
    const facts = await serverFacts();
    const { result: settings, missing } = await packSettings(facts, (stream) =>
      encryptToFile(stream, settingsFile, [config.backup.recoveryKey]),
    );
    if ((await keyCount(settingsFile)) !== 1)
      throw new BackupError('SETTINGS_KEYS', 'The settings backup must open with the recovery key only');

    const collections = Object.fromEntries(
      [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().map((key) => [
        key,
        // People keep working (and a deploy may add an index) during the dump: right is anything
        // between the two.
        {
          documents: [before[key]?.documents ?? 0, after[key]?.documents ?? 0],
          indexes: [before[key]?.indexes ?? 0, after[key]?.indexes ?? 0],
        },
      ]),
    );
    const manifest = {
      format: 1,
      name,
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      databaseName: db.databaseName,
      server: facts,
      files: {
        [FILES.database]: { ...database, opensWith: ['recovery key', 'restore-test key'] },
        [FILES.settings]: { ...settings, opensWith: ['recovery key'] },
      },
      collections,
    };
    const manifestFile = path.join(folder, FILES.manifest);
    await writeFile(manifestFile, `${JSON.stringify(manifest, null, 1)}\n`, { mode: 0o600 });

    await step('upload');
    const tiers = [];
    for (const { tier, folder: prefix } of tierFolders(startedAt, config.backup.keep)) {
      // Weekly and monthly: only the first complete one of that week or month.
      if (tier !== 'daily' && (await list(prefix)).some((key) => key.endsWith(`/${FILES.manifest}`)))
        continue;
      await upload(databaseFile, `${prefix}${name}/${FILES.database}`, database);
      await upload(settingsFile, `${prefix}${name}/${FILES.settings}`, settings);
      await upload(manifestFile, `${prefix}${name}/${FILES.manifest}`, await hashFile(manifestFile));
      tiers.push(tier);
    }

    await step('finish');
    const bucket = await bucketProtection();
    await keepNewest(config.backup.keep.local);
    await ping();
    return {
      name,
      databaseBytes: database.bytes,
      settingsBytes: settings.bytes,
      settingsMissing: missing,
      tiers,
      bucket,
      collections: Object.keys(after).length,
      documents: Object.values(after).reduce((sum, item) => sum + item.documents, 0),
    };
  } catch (error) {
    await rm(folder, { recursive: true, force: true }); // half a backup is worse than none
    throw error;
  }
}

/** Reads the file back from disk, decrypts it and unpacks it to the end. */
export async function verifyDatabaseFile(file, { sha256 }, testKey) {
  if ((await hashFile(file)).sha256 !== sha256)
    throw new BackupError('VERIFY_CHECKSUM', 'The file on disk is not what was written');
  if ((await keyCount(file)) !== 2)
    throw new BackupError('VERIFY_KEYS', 'The database backup must open with both keys');
  let head = Buffer.alloc(0);
  let bytes = 0;
  try {
    await pipeline(
      await decryptedStream(file, testKey),
      createGunzip(),
      new Writable({
        write(chunk, _encoding, done) {
          if (head.length < 4) head = Buffer.concat([head, chunk]).subarray(0, 4);
          bytes += chunk.length;
          done();
        },
      }),
    );
  } catch (error) {
    throw new BackupError('VERIFY_UNREADABLE', error.message);
  }
  if (head.length < 4 || head.readUInt32LE(0) !== ARCHIVE_MAGIC)
    throw new BackupError('VERIFY_NOT_A_DUMP', 'The file does not hold a database dump');
  return bytes;
}

/** Removes the oldest local copies. Only folders this module named; anything else is left alone. */
export async function keepNewest(count) {
  const names = (await readdir(config.backup.dir)).filter((item) => NAME.test(item)).sort();
  for (const old of names.slice(0, Math.max(0, names.length - count)))
    await rm(path.join(config.backup.dir, old), { recursive: true, force: true });
}

async function ping() {
  if (!config.backup.pingUrl) return;
  await fetch(config.backup.pingUrl, { signal: AbortSignal.timeout(10_000) }).catch(() =>
    logger.warn('Backup: the outside monitor could not be told (the backup itself is fine)'),
  );
}
