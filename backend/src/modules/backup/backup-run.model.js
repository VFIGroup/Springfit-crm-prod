import mongoose from 'mongoose';

export const BACKUP_KINDS = Object.freeze({ BACKUP: 'backup', RESTORE_TEST: 'restore_test' });
export const BACKUP_STATUSES = Object.freeze({ RUNNING: 'running', OK: 'ok', FAILED: 'failed' });

/**
 * One automatic backup or restore test: what Developer → Backups shows and the alerts watch.
 * No bucket name, key, path or raw error text in here: `step` and `code` say what went wrong, the
 * details are in the server's journal (journalctl -u vfi-backup).
 */
const backupRunSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: Object.values(BACKUP_KINDS), required: true },
    status: { type: String, enum: Object.values(BACKUP_STATUSES), required: true },
    name: { type: String, default: null }, // "vfi-crm-20261227T210000Z" (a test: the backup it opened)
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date, default: null },
    step: { type: String, default: null }, // where it is, or where it stopped
    code: { type: String, default: null },
    // Backups
    databaseBytes: { type: Number, default: null },
    settingsBytes: { type: Number, default: null },
    settingsMissing: { type: Number, default: null }, // expected files that weren't there
    tiers: { type: [String], default: [] }, // daily, weekly, monthly
    // What the bucket's own settings looked like (null: the server may not read that one).
    bucket: {
      type: new mongoose.Schema(
        { private: Boolean, versioned: Boolean, locked: Boolean, retentionMatches: Boolean },
        { _id: false },
      ),
      default: null,
    },
    // Both
    collections: { type: Number, default: null },
    documents: { type: Number, default: null },
    // Restore tests
    indexes: { type: Number, default: null },
    decryptedSamples: { type: Number, default: null },
  },
  { timestamps: true },
);

backupRunSchema.index({ kind: 1, startedAt: -1 });
backupRunSchema.index({ kind: 1, status: 1, startedAt: -1 });
// The history on the page: two years, longer than any backup is kept by default.
backupRunSchema.index({ startedAt: 1 }, { expireAfterSeconds: 730 * 24 * 60 * 60 });

export const BackupRun = mongoose.model('BackupRun', backupRunSchema);
