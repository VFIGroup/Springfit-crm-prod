import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { generateX25519Identity, identityToRecipient } from 'age-encryption';
import { startFakeS3 } from './fake-s3.js';
import { startTestServer } from './helpers.js';

/**
 * The real thing against stand-ins on this machine: real mongodump, mongorestore and mongod, a fake
 * S3, made-up data and keys made here. Without the MongoDB tools the parts that need them are skipped.
 */
const BUCKET = 'demo-backup-bucket';
const PHONE = '+919876500001';
const MONGOD_CACHE = path.join(process.env.HOME, '.cache/mongodb-binaries');
const found = (command) => spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0;
const mongod =
  process.env.TEST_MONGOD ??
  (existsSync(MONGOD_CACHE)
    ? readdirSync(MONGOD_CACHE)
        .filter((file) => /^mongod-.*\d$/.test(file) && found(path.join(MONGOD_CACHE, file)))
        .map((file) => path.join(MONGOD_CACHE, file))
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
        .at(-1)
    : null) ??
  'mongod';
const tools = found('mongodump') && found('mongorestore') && found(mongod);
const needsTools = { skip: tools ? false : 'needs mongodump, mongorestore and mongod' };
const SCRIPT = fileURLToPath(new URL('../scripts/backup-keys.js', import.meta.url));

const work = mkdtempSync(path.join(tmpdir(), 'vfi-backup-test-'));
const at = (...parts) => path.join(work, ...parts);
let s3;
let server;
let recovery;
let m;

before(async () => {
  s3 = await startFakeS3({ bucket: BUCKET });
  const identity = await generateX25519Identity();
  recovery = { identity, recipient: await identityToRecipient(identity) };
  writeFileSync(at('recovery.key'), `${identity}\n`, { mode: 0o600 });
  writeFileSync(at('test.key'), `# made up\n${await generateX25519Identity()}\n`, { mode: 0o600 });
  mkdirSync(at('server/nginx'), { recursive: true });
  writeFileSync(at('server/.env'), 'LEAD_DATA_KEY=made-up-data-key\n');
  writeFileSync(at('server/nginx/site.conf'), 'server_name crm.demo.test;\n');
  server = await startTestServer({
    env: {
      BACKUP_S3_BUCKET: BUCKET,
      BACKUP_RECOVERY_KEY: recovery.recipient,
      BACKUP_TEST_KEY_FILE: at('test.key'),
      BACKUP_DIR: at('local'),
      BACKUP_KEEP_LOCAL: '2',
      BACKUP_MONGOD: mongod,
      BACKUP_CONFIG_PATHS: [at('server/.env'), at('server/nginx'), at('server/not-there.conf')].join(','),
      AWS_ENDPOINT_URL_S3: s3.endpoint,
      AWS_ACCESS_KEY_ID: 'test-only',
      AWS_SECRET_ACCESS_KEY: 'test-only-not-a-real-secret',
    },
  });
  const load = async (name) => import(`#modules/backup/${name}.js`);
  m = {
    ...(await load('backup-run.model')),
    ...(await load('backup.create')),
    ...(await load('backup.crypto')),
    ...(await load('backup.errors')),
    ...(await load('backup.health')),
    ...(await load('backup.restore-test')),
    ...(await load('backup.storage')),
    ...(await load('retention')),
  };
  const { Lead } = await import('#modules/lead/lead.model.js');
  const { encryptField } = await import('#utils/field-encryption.js');
  await Lead.collection.insertMany(
    Array.from({ length: 40 }, (_, i) => ({ name: `Demo ${i}`, phoneEnc: encryptField(PHONE) })),
  );
});

after(async () => {
  await server?.stop();
  await s3?.stop();
  rmSync(work, { recursive: true, force: true });
});

const HOUR = 60 * 60 * 1000;
const keep = { daily: 14, weekly: 8, monthly: 12 };
const keys = (prefix = '') => [...s3.state.objects.keys()].filter((key) => key.startsWith(prefix)).sort();
const bodyOf = (part) => s3.state.objects.get(keys('daily/').find((key) => key.endsWith(part))).body;
const lastRun = () => m.BackupRun.findOne({}).sort({ _id: -1 }).lean();

describe('Where a backup goes', () => {
  it('weeks follow ISO 8601, also around New Year', () => {
    assert.equal(m.isoWeek('2026-12-28'), '2026-W53');
    assert.equal(m.isoWeek('2027-01-03'), '2026-W53');
    assert.equal(m.isoWeek('2027-01-04'), '2027-W01');
    assert.equal(m.isoWeek('2024-12-30'), '2025-W01');
  });

  it('uses the day in India, and leaves out a tier that keeps nothing', () => {
    // 21:00 UTC is already the next day, month and year in India.
    const folders = m.tierFolders(new Date('2026-12-31T21:00:00Z'), keep);
    assert.deepEqual(
      folders.map((item) => item.folder),
      ['daily/2027-01-01/', 'weekly/2026-W53/', 'monthly/2027-01/'],
    );
    assert.deepEqual(
      m.tierFolders(new Date(), { ...keep, weekly: 0 }).map((item) => item.tier),
      ['daily', 'monthly'],
    );
  });

  it('knows whether the bucket deletes after the days set in .env', () => {
    const rule = (prefix, days, status = 'Enabled') => ({
      Status: status,
      Filter: { Prefix: prefix },
      Expiration: { Days: days },
    });
    const rules = [rule('daily/', 14), rule('weekly/', 56), rule('monthly/', 372)];
    assert.equal(m.retentionMatches(rules, keep), true);
    assert.equal(m.retentionMatches(rules, { ...keep, daily: 30 }), false);
    assert.equal(m.retentionMatches([rule('daily/', 14, 'Disabled'), ...rules.slice(1)], keep), false);
    assert.equal(m.retentionMatches([], keep), false);
  });
});

describe('A backup', needsTools, () => {
  let result;

  it('goes to the bucket as daily, weekly and monthly, with the manifest last', async () => {
    result = await m.runBackup();
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.tiers, ['daily', 'weekly', 'monthly']);
    for (const tier of ['daily/', 'weekly/', 'monthly/'])
      assert.deepEqual(
        keys(tier).map((key) => key.split('/').at(-1)),
        ['database.archive.gz.age', 'manifest.json', 'settings.tar.gz.age'],
      );
    const uploaded = [...s3.state.objects.keys()].slice(0, 3).map((key) => key.split('/').at(-1));
    assert.equal(uploaded.at(-1), 'manifest.json');
    assert.deepEqual(result.bucket, { private: true, versioned: true, locked: true, retentionMatches: true });
    assert.equal(result.settingsMissing, 1);
    assert.ok(result.documents >= 40);
    assert.deepEqual(s3.state.refused, []);
  });

  it('nothing readable leaves the server: no phones, settings, addresses or keys', () => {
    const { bucket } = { bucket: Buffer.concat([...s3.state.objects.values()].map(({ body }) => body)) };
    const local = readdirSync(at('local')).flatMap((folder) =>
      readdirSync(at('local', folder)).map((file) => readFileSync(at('local', folder, file))),
    );
    for (const secret of [
      PHONE,
      'made-up-data-key',
      'crm.demo.test',
      'mongodb://',
      'AGE-SECRET-KEY',
      process.env.LEAD_DATA_KEY,
    ])
      for (const data of [bucket, ...local]) assert.equal(data.includes(secret), false, secret);
    const mode = (file) => statSync(file).mode & 0o777;
    assert.equal(mode(at('local')), 0o700);
    assert.equal(mode(at('local', result.name, 'database.archive.gz.age')), 0o600);
  });

  it('the restore-test key opens the database but not the settings; the recovery key opens both', async () => {
    writeFileSync(at('settings.age'), bodyOf('settings.tar.gz.age'));
    writeFileSync(at('database.age'), bodyOf('database.archive.gz.age'));
    const test = await m.readTestKey(at('test.key'));
    await assert.rejects(m.decryptedStream(at('settings.age'), test));
    (await m.decryptedStream(at('database.age'), test)).destroy();
    (await m.decryptedStream(at('database.age'), recovery)).destroy();

    const chunks = [];
    for await (const chunk of await m.decryptedStream(at('settings.age'), recovery)) chunks.push(chunk);
    writeFileSync(at('settings.tar.gz'), Buffer.concat(chunks));
    mkdirSync(at('unpacked'), { recursive: true });
    assert.equal(spawnSync('tar', ['-xzf', at('settings.tar.gz'), '-C', at('unpacked')]).status, 0);
    assert.equal(
      readFileSync(path.join(at('unpacked'), at('server/.env')), 'utf8'),
      'LEAD_DATA_KEY=made-up-data-key\n',
    );
    assert.ok(existsSync(path.join(at('unpacked'), at('server/nginx/site.conf'))));
    assert.equal(JSON.parse(readFileSync(at('unpacked/SERVER.json'), 'utf8')).node, process.version);
  });

  it('a second one the same day is only daily; the server keeps the newest two and other files', async () => {
    writeFileSync(at('local/vfi-crm-20261226T121012Z.archive.gz.gpg'), 'made by hand');
    const before = keys('weekly/').length;
    for (let i = 0; i < 2; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1100)); // names have seconds
      assert.deepEqual((await m.runBackup()).tiers, ['daily']);
    }
    assert.equal(keys('weekly/').length, before);
    assert.equal(keys('daily/').filter((key) => key.endsWith('manifest.json')).length, 3);
    const local = readdirSync(at('local'));
    assert.equal(local.filter((name) => /Z$/.test(name)).length, 2);
    assert.ok(local.includes('vfi-crm-20261226T121012Z.archive.gz.gpg'), 'not ours: left alone');
  });

  it('an unfinished weekly copy does not count: the next run makes a whole one', async () => {
    for (const key of keys('weekly/').filter((item) => item.endsWith('manifest.json')))
      s3.state.objects.delete(key);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    assert.deepEqual((await m.runBackup()).tiers, ['daily', 'weekly']);
  });

  it('is refused while another one runs', async () => {
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const [first, second] = await Promise.all([m.runBackup(), m.runBackup()]);
    assert.deepEqual([first.ok, second.ok].sort(), [false, true]);
    assert.equal([first, second].find((run) => !run.ok).code, 'ALREADY_RUNNING');
  });
});

describe('The restore test', needsTools, () => {
  it('restores the newest backup into a throwaway database and reads encrypted fields', async () => {
    const newest = await m.newestBackup();
    mkdirSync(at('local/restore-test/vfi-backup-killed'), { recursive: true }); // left by a killed test
    const result = await m.runRestoreTest();
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.name, newest.name);
    assert.ok(result.documents >= 40 && result.collections > 3 && result.indexes > 10);
    assert.equal(result.decryptedSamples, 25);
    assert.deepEqual(readdirSync(at('local/restore-test')), [], 'nothing left behind');
  });

  it('fails on a damaged file, a swapped one, and one swapped together with its manifest', async () => {
    const { createHash } = await import('node:crypto');
    const { folder } = await m.newestBackup();
    const key = `${folder}database.archive.gz.age`;
    const good = s3.state.objects.get(key);
    const changed = Buffer.from(good.body);
    changed[changed.length - 100] ^= 1;
    s3.state.objects.set(key, { ...good, body: changed });
    assert.deepEqual(await m.runRestoreTest(), { ok: false, step: 'download', code: 'DOWNLOAD_FAILED' });
    // Uploaded again by somebody, so S3's own checksum fits it: the manifest's doesn't.
    s3.state.objects.set(key, {
      body: changed,
      sha256: createHash('sha256').update(changed).digest('base64'),
    });
    assert.deepEqual(await m.runRestoreTest(), { ok: false, step: 'download', code: 'CHECKSUM' });

    // Somebody with write access also fixes the checksum: the encryption itself notices.
    const manifest = s3.state.objects.get(`${folder}manifest.json`);
    const forged = JSON.parse(manifest.body);
    forged.files['database.archive.gz.age'].sha256 = createHash('sha256').update(changed).digest('hex');
    const body = Buffer.from(JSON.stringify(forged));
    s3.state.objects.set(`${folder}manifest.json`, {
      body,
      sha256: createHash('sha256').update(body).digest('base64'),
    });
    const result = await m.runRestoreTest();
    assert.equal(result.ok, false);
    assert.equal(result.step, 'restore');
    s3.state.objects.set(key, good);
    s3.state.objects.set(`${folder}manifest.json`, manifest);
  });

  it('notices missing collections, counts outside the range and missing indexes', () => {
    const expected = {
      leads: { documents: [40, 42], indexes: [3, 4] },
      empty: { documents: [0, 0], indexes: [1, 1] },
    };
    const code = (restored) => {
      try {
        m.compare(expected, restored);
        return null;
      } catch (error) {
        return error.code;
      }
    };
    assert.equal(code({ leads: { documents: 41, indexes: 3 } }), null);
    assert.equal(code({}), 'COLLECTIONS_MISSING');
    assert.equal(code({ leads: { documents: 39, indexes: 3 } }), 'COUNTS_DIFFER');
    assert.equal(code({ leads: { documents: 43, indexes: 3 } }), 'COUNTS_DIFFER');
    assert.equal(code({ leads: { documents: 41, indexes: 2 } }), 'INDEXES_DIFFER');
  });
});

describe('When something goes wrong', needsTools, () => {
  const folders = () => readdirSync(at('local')).filter((name) => /Z$/.test(name)).length;

  it('a slow moment at S3 is tried again', async () => {
    s3.state.failUploads = 1;
    assert.equal((await m.runBackup()).ok, true);
  });

  it('an upload whose answer got lost is recognised as arrived', async () => {
    await new Promise((resolve) => setTimeout(resolve, 1100)); // a new second, so a new folder name
    s3.state.loseAnswers = 1;
    assert.equal((await m.runBackup()).ok, true);
  });

  it('a backup that is already there is never replaced', async () => {
    const key = keys('monthly/').find((name) => name.endsWith('manifest.json'));
    const before = s3.state.objects.get(key).sha256;
    const file = at('other.txt');
    const text = 'something else';
    writeFileSync(file, text);
    const sha256 = createHash('sha256').update(text).digest('hex');
    await assert.rejects(m.upload(file, key, { bytes: text.length, sha256 }), { code: 'UPLOAD_MISMATCH' });
    assert.equal(s3.state.objects.get(key).sha256, before);
  });

  it('a refused upload fails the run, leaves no half backup and says only where it stopped', async () => {
    const before = { local: folders(), daily: keys('daily/').length };
    s3.state.denyUploads = true;
    const result = await m.runBackup();
    s3.state.denyUploads = false;
    assert.deepEqual(result, { ok: false, step: 'upload', code: 'UPLOAD_FAILED' });
    assert.deepEqual({ local: folders(), daily: keys('daily/').length }, before);
    const saved = await lastRun();
    assert.equal(saved.status, 'failed');
    assert.ok(!JSON.stringify(saved).includes(BUCKET));
  });

  it('a restore-test key others can read is refused', async () => {
    chmodSync(at('test.key'), 0o644);
    const result = await m.runBackup();
    chmodSync(at('test.key'), 0o600);
    assert.deepEqual(result, { ok: false, step: 'checks', code: 'TEST_KEY_OPEN' });
  });

  it('a backup cut off by a restart is closed as failed by the next one', async () => {
    const cut = await m.BackupRun.create({
      kind: 'backup',
      status: 'running',
      startedAt: new Date(Date.now() - HOUR),
    });
    assert.equal((await m.runBackup()).ok, true);
    const saved = await m.BackupRun.findById(cut._id).lean();
    assert.deepEqual([saved.status, saved.code], ['failed', 'INTERRUPTED']);
  });

  it('addresses and keys are taken out of tool messages', () => {
    const text = m.withoutSecrets('error at mongodb+srv://user:secret@host/db: AGE-SECRET-KEY-1ABC');
    assert.ok(!/secret|host|1ABC/.test(text), text);
  });
});

describe('Health, alerts and the page', () => {
  const now = new Date('2026-12-28T06:00:00Z');
  const ago = (hours) => new Date(now.getTime() - hours * HOUR);
  const good = { private: true, versioned: true, locked: true, retentionMatches: true };
  const add = (kind, status, hours, more = {}) =>
    m.BackupRun.create({
      kind,
      status,
      startedAt: ago(hours),
      finishedAt: ago(hours - 0.1),
      bucket: good,
      ...more,
    });
  const problemKeys = async () => (await m.backupProblems(now)).map((problem) => problem.key);
  beforeEach(() => m.BackupRun.deleteMany({}));

  it('healthy: a backup last night and a test this week', async () => {
    await add('backup', 'ok', 9);
    await add('restore_test', 'ok', 30);
    assert.deepEqual(await problemKeys(), []);
    assert.equal((await m.backupStatus(now)).state, 'healthy');
  });

  it('says so when no backup was ever made, when it is late, and when it failed', async () => {
    assert.deepEqual(await problemKeys(), ['backup-missing']);
    await add('backup', 'ok', 27);
    assert.deepEqual(await problemKeys(), ['backup-missing']);
    await add('backup', 'ok', 20);
    await add('backup', 'failed', 1, { step: 'upload', code: 'UPLOAD_FAILED' });
    const [problem, ...rest] = await m.backupProblems(now);
    assert.equal(problem.key, 'backup-failed');
    assert.match(problem.detail, /uploading to Amazon S3/);
    assert.deepEqual(rest, []);
    await add('backup', 'ok', 0.5);
    assert.deepEqual(await problemKeys(), [], 'the next good one clears it');
  });

  it('watches the restore test and the bucket too', async () => {
    await add('backup', 'ok', 24 * 10);
    await add('backup', 'ok', 5);
    assert.deepEqual(await problemKeys(), ['restore-test-late']);
    await add('restore_test', 'failed', 4, { step: 'compare', code: 'COUNTS_DIFFER' });
    assert.deepEqual(await problemKeys(), ['restore-test-failed', 'restore-test-late']);
    await add('restore_test', 'ok', 3);
    await add('backup', 'ok', 2, { bucket: { ...good, retentionMatches: false } });
    assert.deepEqual(await problemKeys(), ['backup-bucket']);
    await add('backup', 'ok', 1, { bucket: { ...good, private: false } });
    assert.equal((await m.backupStatus(now)).state, 'critical');
  });

  it('emails developers through the system alerts, once, with a link to the page', async () => {
    const { runSystemChecks } = await import('#modules/system/system-monitor.js');
    const developer = await server.createUser({ role: 'developer' });
    await server.createUser({ role: 'admin' });
    await add('backup', 'failed', 1, { step: 'database', code: 'DUMP_FAILED' });
    await runSystemChecks(now);
    await runSystemChecks(new Date(now.getTime() + HOUR));
    const mails = server.outbox.filter((mail) => mail.type === 'notice' && /CRM alert/.test(mail.heading));
    assert.equal(mails.filter((mail) => mail.to === developer.email).length, 1);
    assert.ok(mails[0].items.some((line) => line.includes('reading the database')));
    assert.match(mails[0].link, /\/developer\/backups$/);
    assert.ok(!JSON.stringify(mails).includes(BUCKET));
  });

  it('the page is for developers, read-only, and names no bucket, key or path', async () => {
    await add('backup', 'ok', 9, {
      name: 'vfi-crm-20261227T210000Z',
      databaseBytes: 2000,
      settingsBytes: 500,
      tiers: ['daily'],
    });
    const developer = await server.signedIn({ role: 'developer' });
    const res = await developer.api.get('/backups');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.lastBackup.bytes, 2500);
    assert.deepEqual(res.body.data.keepDays, { daily: 14, weekly: 56, monthly: 372 });
    const text = JSON.stringify(res.body);
    for (const secret of [BUCKET, work, recovery.recipient, 'age1'])
      assert.ok(!text.includes(secret), secret);
    for (const role of ['super-admin', 'admin', 'sales-exec'])
      assert.equal((await (await server.signedIn({ role })).api.get('/backups')).status, 403, role);
    for (const method of ['post', 'put', 'delete'])
      assert.equal((await developer.api[method]('/backups', {})).status, 404);
  });
});

describe('The keys tool', () => {
  const runKeys = (args, input = '') =>
    new Promise((resolve) => {
      const child = execFile(
        process.execPath,
        [SCRIPT, ...args],
        { env: { PATH: process.env.PATH } },
        (error, stdout, stderr) => resolve({ status: error?.code ?? 0, output: stdout + stderr }),
      );
      child.stdin.end(input);
    });
  const passphrase = 'a made-up passphrase';

  it('makes a locked recovery key that opens a backup, without .env', async () => {
    const made = await runKeys(['recovery', '--out', at('new.key')], `${passphrase}\n${passphrase}\n`);
    assert.equal(made.status, 0, made.output);
    const recipient = made.output.match(/BACKUP_RECOVERY_KEY=(age1\S+)/)[1];
    assert.ok(!made.output.includes('AGE-SECRET-KEY') && !made.output.includes(passphrase));
    assert.ok(!readFileSync(at('new.key')).includes('AGE-SECRET-KEY'));
    assert.equal(statSync(at('new.key')).mode & 0o777, 0o600);

    const { Readable } = await import('node:stream');
    await m.encryptToFile(Readable.from([Buffer.from('hello')]), at('hello.age'), [recipient]);
    const open = (out, input) =>
      runKeys(['open', '--key', at('new.key'), '--in', at('hello.age'), '--out', at(out)], input);
    const opened = await open('hello.txt', `${passphrase}\n`);
    assert.equal(opened.status, 0, opened.output);
    assert.equal(readFileSync(at('hello.txt'), 'utf8'), 'hello');
    assert.match((await open('no.txt', 'something else entirely\n')).output, /does not open this key/);
    assert.equal(existsSync(at('no.txt')), false);
  });

  it('says that a file is missing, instead of blaming the key', async () => {
    const args = ['open', '--key', at('test.key'), '--in', at('nowhere.age'), '--out', at('no.txt')];
    const { status, output } = await runKeys(args);
    assert.equal(status, 1);
    assert.match(output, /There is no file .*nowhere\.age/);
    assert.doesNotMatch(output, /Passphrase|does not open/);
  });

  it('refuses a short passphrase, two different ones, and replacing a key', async () => {
    assert.match((await runKeys(['recovery', '--out', at('a.key')], 'short\nshort\n')).output, /At least 14/);
    assert.match(
      (await runKeys(['recovery', '--out', at('a.key')], `${passphrase}\n${passphrase}x\n`)).output,
      /not the same/,
    );
    assert.equal(existsSync(at('a.key')), false);
    const before = readFileSync(at('test.key'), 'utf8');
    assert.equal((await runKeys(['test', '--out', at('test.key')])).status, 1);
    assert.equal(readFileSync(at('test.key'), 'utf8'), before);
  });
});
