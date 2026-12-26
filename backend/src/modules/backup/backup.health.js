/** Are the backups all right? Used by Developer → Backups and by the alert emails (system-monitor.js). */
import { config } from '#config/env.js';
import { BACKUP_KINDS, BACKUP_STATUSES, BackupRun } from './backup-run.model.js';
import { retentionDays } from './retention.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const BACKUP_LATE_MS = 26 * HOUR; // nightly, plus time to run and to try again
const TEST_LATE_MS = 9 * DAY; // weekly, plus one night to try again
const STUCK_MS = 3 * HOUR;
const HISTORY = 60;

/** What failed, in words. The step is all that's stored; the reason is in the server's journal. */
const STEPS = {
  start: 'starting',
  checks: 'checking the tools, keys and disk space',
  database: 'reading the database',
  verify: 'checking the encrypted file',
  settings: 'packing the server settings',
  upload: 'uploading to Amazon S3',
  finish: 'tidying up (the backup itself was uploaded)',
  download: 'downloading the backup',
  restore: 'restoring it into the test database',
  compare: 'comparing it with what was backed up',
};
const reasonOf = (run) =>
  run.code === 'INTERRUPTED'
    ? 'It was cut off, probably by a restart of the server.'
    : `It stopped while ${STEPS[run.step] ?? 'running'} (${run.code ?? 'no code'}).`;

const last = (filter) => BackupRun.findOne(filter).sort({ startedAt: -1 }).lean();

async function read(now) {
  const { BACKUP, RESTORE_TEST } = BACKUP_KINDS;
  const { OK } = BACKUP_STATUSES;
  const [backup, goodBackup, test, goodTest, firstGood] = await Promise.all([
    last({ kind: BACKUP }),
    last({ kind: BACKUP, status: OK }),
    last({ kind: RESTORE_TEST }),
    last({ kind: RESTORE_TEST, status: OK }),
    BackupRun.findOne({ kind: BACKUP, status: OK }).sort({ startedAt: 1 }).lean(),
  ]);
  const problems = [];
  const add = (key, critical, title, detail) => problems.push({ key, critical, title, detail });
  const stuck = (run) => run?.status === BACKUP_STATUSES.RUNNING && now - run.startedAt > STUCK_MS;

  if (backup?.status === BACKUP_STATUSES.FAILED)
    add('backup-failed', !goodBackup, 'The last CRM backup failed', reasonOf(backup));
  else if (stuck(backup))
    add('backup-failed', !goodBackup, 'A CRM backup is stuck', 'It started over 3 hours ago.');
  if (!goodBackup)
    add(
      'backup-missing',
      true,
      'There is no CRM backup yet',
      'Automatic backups are on, but none has finished.',
    );
  else if (now - goodBackup.startedAt > BACKUP_LATE_MS)
    add(
      'backup-missing',
      true,
      'The CRM has not been backed up for over a day',
      `The last good backup is ${Math.floor((now - goodBackup.startedAt) / HOUR)} hours old.`,
    );

  if (test?.status === BACKUP_STATUSES.FAILED)
    add('restore-test-failed', true, 'A CRM backup could not be restored in the test', reasonOf(test));
  else if (stuck(test))
    add('restore-test-failed', false, 'A restore test is stuck', 'It started over 3 hours ago.');
  // Measured from the first backup while no test has passed yet.
  const testedSince = goodTest?.startedAt ?? firstGood?.startedAt;
  if (testedSince && now - testedSince > TEST_LATE_MS)
    add(
      'restore-test-late',
      false,
      'CRM backups have not been tested for over a week',
      'The weekly restore test is not running or not passing.',
    );

  const bucket = goodBackup?.bucket;
  if (bucket?.private === false)
    add(
      'backup-bucket',
      true,
      'The backup bucket is not fully private',
      'Turn on "Block all public access" in S3.',
    );
  else if (
    bucket &&
    (bucket.versioned === false || bucket.locked === false || bucket.retentionMatches === false)
  )
    add(
      'backup-bucket',
      false,
      'The backup bucket is not set up as planned',
      'Versioning, object lock or how long backups are kept differs from the server settings.',
    );
  return { goodBackup, goodTest, problems };
}

/** For the 5-minute checks. Empty where automatic backups aren't set up (local copies). */
export async function backupProblems(now = new Date()) {
  if (!config.backup.enabled) return [];
  return (await read(now)).problems;
}

const summary = (run) => ({
  id: String(run._id),
  kind: run.kind,
  status: run.status,
  name: run.name,
  startedAt: run.startedAt,
  seconds: run.finishedAt ? Math.round((run.finishedAt - run.startedAt) / 1000) : null,
  problem: run.status === BACKUP_STATUSES.FAILED ? reasonOf(run) : null,
  bytes: run.databaseBytes === null ? null : run.databaseBytes + (run.settingsBytes ?? 0),
  settingsMissing: run.settingsMissing ?? null,
  tiers: run.tiers ?? [],
  collections: run.collections ?? null,
  documents: run.documents ?? null,
  indexes: run.indexes ?? null,
  decryptedSamples: run.decryptedSamples ?? null,
});

/** For the page. No bucket name, key, path or raw error. */
export async function backupStatus(now = new Date()) {
  const [{ goodBackup, goodTest, problems }, runs] = await Promise.all([
    read(now),
    BackupRun.find({}).sort({ startedAt: -1 }).limit(HISTORY).lean(),
  ]);
  const { enabled, keep } = config.backup;
  const state = !enabled
    ? 'off'
    : problems.some((problem) => problem.critical)
      ? 'critical'
      : problems.length > 0
        ? 'warning'
        : 'healthy';
  return {
    state,
    problems: enabled
      ? problems.map(({ key, critical, title, detail }) => ({ key, critical, title, detail }))
      : [],
    lastBackup: goodBackup ? summary(goodBackup) : null,
    lastTest: goodTest ? summary(goodTest) : null,
    bucket: goodBackup?.bucket ?? null,
    keep: { daily: keep.daily, weekly: keep.weekly, monthly: keep.monthly, local: keep.local },
    keepDays: retentionDays(keep),
    runs: runs.map(summary),
  };
}
