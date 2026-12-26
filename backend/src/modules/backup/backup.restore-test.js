/**
 * The weekly restore test (`npm run backup -- restore-test`): proves the newest backup in the bucket
 * can really be used. It downloads it, opens it, restores it into a throwaway MongoDB and compares.
 *
 * The throwaway database listens on this machine only, on a free port, in a private folder that is
 * deleted afterwards. Production is never written to, and never named to mongorestore.
 */
import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import mongoose from 'mongoose';
import { config } from '#config/env.js';
import { withJobLease } from '#modules/system/job-lease.model.js';
import { decryptField } from '#utils/field-encryption.js';
import { BACKUP_KINDS } from './backup-run.model.js';
import { FILES, inventory, recorded } from './backup.create.js';
import { decryptedStream, hashFile, readTestKey } from './backup.crypto.js';
import { BackupError } from './backup.errors.js';
import { download, list } from './backup.storage.js';
import { run, toolPath, withPrivateFolder } from './backup.tools.js';

const START_TIMEOUT_MS = 30_000;
const SAMPLE = 25;
const OWN = new Set(['admin', 'config', 'local']);
/** Encrypted fields to try with the CRM's own key: a restore without LEAD_DATA_KEY is worthless. */
const ENCRYPTED = [
  ['leads', 'phoneEnc'],
  ['customers', 'phoneEnc'],
  ['whatsappmessages', 'contentEnc'],
];

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** Runs `fn(uri, client)` with an empty MongoDB of its own, then stops it. */
export async function withThrowawayMongo(folder, fn) {
  const dbpath = path.join(folder, 'db');
  await mkdir(dbpath, { mode: 0o700 });
  const port = await freePort();
  const child = spawn(
    config.backup.mongod,
    [
      `--dbpath=${dbpath}`,
      `--port=${port}`,
      '--bind_ip=127.0.0.1',
      '--nounixsocket',
      '--wiredTigerCacheSizeGB=0.25',
      '--setParameter=diagnosticDataCollectionEnabled=false',
      `--logpath=${path.join(folder, 'mongod.log')}`,
    ],
    { stdio: 'ignore', env: { PATH: process.env.PATH, HOME: process.env.HOME } },
  );
  let problem = null;
  const exited = new Promise((resolve) => {
    child.on('error', (error) => {
      problem = error.code;
      resolve();
    });
    child.on('exit', (status) => {
      problem ??= `stopped (${status})`;
      resolve();
    });
  });
  const uri = `mongodb://127.0.0.1:${port}/?directConnection=true`;
  let client = null;
  try {
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (!client) {
      if (problem) throw new BackupError('TEST_DATABASE', `mongod ${problem}`);
      const candidate = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 1000 });
      try {
        await candidate.connect();
        client = candidate;
      } catch (error) {
        await candidate.close();
        if (Date.now() > deadline) throw new BackupError('TEST_DATABASE', error.message);
      }
    }
    // Ours, alone and empty? A port can be taken by something else between asking and starting.
    const hello = await client.db('admin').command({ hello: 1 });
    const { databases } = await client.db('admin').admin().listDatabases({ nameOnly: true });
    if (problem || hello.setName || databases.some(({ name }) => !OWN.has(name)))
      throw new BackupError('NOT_ISOLATED', 'The test database is not an empty one of our own');
    return await fn(uri, client);
  } finally {
    await client?.close();
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 15_000);
    await exited;
    clearTimeout(force);
  }
}

/** The newest complete backup: { folder: "daily/2026-12-28/<name>/", name }. */
export async function newestBackup() {
  const manifests = (await list('daily/')).filter((key) => key.endsWith(`/${FILES.manifest}`));
  // The name holds the time, so the last by name is the newest.
  const newest = manifests.sort((a, b) => a.split('/').at(-2).localeCompare(b.split('/').at(-2))).at(-1);
  if (!newest) throw new BackupError('NO_BACKUP', 'There is no complete backup in the bucket');
  return { folder: newest.slice(0, -FILES.manifest.length), name: newest.split('/').at(-2) };
}

/** Restored collections against the manifest. Throws on the first kind of difference. */
export function compare(expected, restored) {
  const names = Object.keys(expected);
  const missing = names.filter((name) => !restored[name] && Math.min(...expected[name].documents) > 0);
  if (missing.length) throw new BackupError('COLLECTIONS_MISSING', `Missing: ${missing.join(', ')}`);
  for (const name of names.filter((item) => restored[item])) {
    for (const [field, code] of [
      ['documents', 'COUNTS_DIFFER'],
      ['indexes', 'INDEXES_DIFFER'],
    ]) {
      const [low, high] = [...expected[name][field]].sort((a, b) => a - b);
      const value = restored[name][field];
      if (value < low || value > high)
        throw new BackupError(code, `${name}: ${value} ${field}, expected ${low} to ${high}`);
    }
  }
}

async function decryptSamples(db) {
  let tried = 0;
  for (const [collection, field] of ENCRYPTED) {
    const documents = await db
      .collection(collection)
      .find({ [field]: { $type: 'string' } }, { projection: { [field]: 1 } })
      .sort({ _id: -1 })
      .limit(SAMPLE)
      .toArray();
    for (const document of documents) {
      try {
        if (!decryptField(document[field])) throw new Error('empty');
      } catch {
        throw new BackupError('DATA_KEY', `${collection}: this server's LEAD_DATA_KEY can't read it`);
      }
      tried += 1;
    }
  }
  return tried;
}

export async function runRestoreTest() {
  if (!config.backup.enabled) throw new BackupError('NOT_CONFIGURED', 'BACKUP_S3_BUCKET is not set');
  const { ran, result } = await withJobLease('backup-restore-test', () =>
    recorded(BACKUP_KINDS.RESTORE_TEST, testRestore),
  );
  return ran ? result : { ok: false, step: 'start', code: 'ALREADY_RUNNING' };
}

/**
 * Where the restored copy lives for a minute or two: on disk next to the backups, not in /tmp, which
 * can be memory. A test that was killed leaves its copy behind; the next one removes it.
 */
async function workFolder() {
  const base = path.join(config.backup.dir, 'restore-test');
  await mkdir(base, { recursive: true, mode: 0o700 });
  for (const left of await readdir(base)) await rm(path.join(base, left), { recursive: true, force: true });
  return base;
}

const testRestore = async ({ step }) =>
  withPrivateFolder(
    async (work) => {
      await step('checks');
      const testKey = await readTestKey(config.backup.testKeyFile);
      await run(toolPath('mongorestore'), ['--version'], { code: 'RESTORE_TOOL' }).done;
      const { folder, name } = await newestBackup();

      await step('download');
      const manifestFile = path.join(work, FILES.manifest);
      const databaseFile = path.join(work, FILES.database);
      await download(folder + FILES.manifest, manifestFile);
      await download(folder + FILES.database, databaseFile);
      const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
      if ((await hashFile(databaseFile)).sha256 !== manifest.files[FILES.database].sha256)
        throw new BackupError('CHECKSUM', 'The downloaded file is not the one that was made');

      return withThrowawayMongo(work, async (uri, client) => {
        await step('restore');
        const { child, done } = run(
          toolPath('mongorestore'),
          [
            `--uri=${uri}`,
            '--archive',
            '--gzip',
            `--nsInclude=${manifest.databaseName}.*`,
            '--numParallelCollections=1',
            '--stopOnError',
          ],
          { code: 'RESTORE_FAILED', stdin: 'pipe' },
        );
        try {
          await Promise.all([pipeline(await decryptedStream(databaseFile, testKey), child.stdin), done]);
        } catch (error) {
          child.kill();
          await done;
          throw new BackupError('DECRYPT_FAILED', error.message);
        }

        await step('compare');
        const db = client.db(manifest.databaseName);
        const restored = await inventory(db);
        compare(manifest.collections, restored);
        const values = Object.values(restored);
        return {
          name,
          collections: values.length,
          documents: values.reduce((sum, item) => sum + item.documents, 0),
          indexes: values.reduce((sum, item) => sum + item.indexes, 0),
          decryptedSamples: await decryptSamples(db),
        };
      });
    },
    { base: await workFolder() },
  );
