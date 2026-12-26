# Backups

Every night the CRM's database and the server's settings are encrypted on the server and sent to a
private Amazon S3 bucket. Every Sunday the newest backup is restored into a throwaway database to
prove it works. Problems are emailed; the state is on **Developer → Backups**.

To get the CRM back after a loss: [disaster-recovery.md](disaster-recovery.md).

## How it works

```
 CRM server (systemd timers, separate from the CRM itself)             AWS, a bucket for backups only
┌───────────────────────────────────────────────────────────┐        ┌──────────────────────────────┐
│ 02:30 every night   vfi-backup                            │        │ daily/2026-12-28/<name>/     │
│   MongoDB Atlas ─ mongodump ─ encrypt ─ read back ────────┼─ PUT ─▶│ weekly/2026-W53/<name>/      │
│   .env, nginx, PM2 ─ tar ─ encrypt ───────────────────────┼─ PUT ─▶│ monthly/2026-12/<name>/      │
│                                                           │        │   database.archive.gz.age    │
│ 03:30 on Sundays    vfi-restore-test                      │        │   settings.tar.gz.age        │
│   throwaway mongod ◀─ decrypt ◀───────────────────────────┼─ GET ──│   manifest.json (last)       │
│   compare counts, indexes, encrypted fields               │        │ private · locked · versioned │
└───────────────┬───────────────────────────────────────────┘        └──────────────────────────────┘
                │ backupruns (what happened, no secrets)
                ▼
   Developer → Backups, and alert emails (system-monitor.js)
```

- **It runs without the CRM.** The timers start `scripts/backup.js` themselves, so a crashed CRM is
  still backed up. A night the server was off is made up for when it is back. A failed run is tried
  again after 20 minutes, three times at most.
- **Nothing readable touches the disk.** The dump is encrypted while it is written. The database
  address goes to `mongodump` in a private file in memory, never as an argument.
- **Integrity is checked four times:** the file is read back, decrypted and unpacked to the end; S3
  refuses an upload that doesn't match its SHA-256; S3 is asked what it stored; and the restore test.
- **`manifest.json` is uploaded last.** A folder without one is an unfinished backup and is never used.
- **Weekly and monthly** copies are the first good backup of that week or month, so a missed Sunday
  doesn't cost a week.

### The keys

Files are in the [age](https://age-encryption.org) format. Two keys, kept apart:

| Key | Opens | Where the private half is |
| --- | ----- | ------------------------- |
| **Recovery key** | Everything | With people: a password manager and a second safe place. **Never** on the server, in AWS or in GitHub. Locked with a passphrase. |
| **Restore-test key** | Database backups only | On the server (`~/.backup-keys/restore-test.key`, chmod 600). |

- The settings backup holds `LEAD_DATA_KEY`, which phones, emails and WhatsApp texts are encrypted
  with. Only the recovery key opens it, so the bucket together with the server's own test key still
  doesn't give away the settings archive.
- **If the recovery key or its passphrase is lost, the settings backups can't be opened by anyone.**
  Keep two copies of the file, and the passphrase somewhere else.

### What is in a backup

| File | Holds |
| ---- | ----- |
| `database.archive.gz.age` | Every collection and index (`mongodump --archive --gzip`) |
| `settings.tar.gz.age` | `backend/.env`, `ecosystem.config.cjs`, PM2's process list, the nginx sites and configuration, the systemd units, and `SERVER.json` (commit and versions). Paths: `backup.settings.js` |
| `manifest.json` | Sizes, checksums, and how many documents and indexes each collection had. Not encrypted; no values |

**Not in it:** the code (GitHub), HTTPS certificates (certbot makes new ones), and uploaded photos and
files. Those are already off the server, in the uploads bucket. That bucket has no second copy: turn on
versioning there so a deleted file can be brought back.

### How long backups are kept

| Setting (`backend/.env`) | Default | Bucket rule |
| ------------------------ | ------- | ----------- |
| `BACKUP_KEEP_DAILY` | 14 | 14 days |
| `BACKUP_KEEP_WEEKLY` | 8 | 56 days |
| `BACKUP_KEEP_MONTHLY` | 12 | 372 days |
| `BACKUP_KEEP_LOCAL` | 3 | the newest three also stay on the server |

**The bucket deletes old backups, not the server.** The server's role can add and read backups but not
delete or replace them, so somebody who takes over the server can't destroy them. A weekly or monthly copy
that is deleted or replaced some other way can be brought back for 30 days (S3 console → Show versions). To change how long backups are
kept, change both `.env` and the stack's parameters; every backup compares the two, and a difference
shows on the page and in an alert.

### Alerts

Checked every 5 minutes by `system-monitor.js`, emailed to the people with `integration.manage`, with a
reminder every 6 hours and a "fixed" email:

- the last backup failed, was cut off or is stuck, and where it stopped;
- no good backup for 26 hours, or none at all;
- a restore test failed, or none passed for 9 days;
- the bucket is not private, or versioning, lock or retention isn't as planned.

If the whole server is down it can't email anybody. `BACKUP_PING_URL` (optional) is an address opened
after every good backup: an outside monitor raises the alarm when it stays quiet for a day.

### The page

Developer → Backups (`GET /api/v1/backups`, `integration.manage`: the Developer role). To look at only:
no button starts, downloads or deletes a backup, so a stolen sign-in can't either. It never gets the
bucket's name, a key, a path or a raw error; those are in the server's journal
(`journalctl -u vfi-backup -u vfi-restore-test`).

## What it costs

S3 in Mumbai, prices from AWS's price list of 2026-12-14: $0.025 per GB a month, $0.005 per 1,000 uploads,
$0.004 per 10,000 downloads. Traffic between the server and S3 in the same region is free.

| | One backup | Kept in S3 (about 39 copies) | A month |
| --- | --- | --- | --- |
| Today | 22 MB | 0.9 GB | $0.02 |
| Ten times the data | 220 MB | 8.6 GB | $0.21 |

Uploads and downloads add less than $0.01. Encryption by S3, versioning, object lock, the IAM policy and
CloudFormation are free. The 39 are 14 daily, 8 weekly and 12 monthly copies, and about 5 older ones that can
still be brought back.

## Setting it up

Do this once. Steps 1 and 2 are for the owner of the AWS account.

1. **The bucket.** AWS console → CloudFormation (region Mumbai) → Create stack → upload
   `deploy/aws/backup-bucket.yaml`. Give a new bucket name and the name of the server's IAM role. It makes
   the bucket, its rules and the server's permissions. Deleting the stack keeps the bucket.
2. **The recovery key**, on your own computer (not the server), in a copy of this repository:
   ```bash
   cd backend && npm ci
   npm run backup-keys -- recovery --out ~/vfi-crm-recovery.key.age
   ```
   Choose a passphrase of 14 characters or more. Store the file in two places and the passphrase in a
   third. It prints a line for `.env`; that line is not a secret.
3. **On the server**, after a deploy that has this code:
   ```bash
   cd /srv/vfi-crm/backend
   npm run backup-keys -- test --out /home/ubuntu/.backup-keys/restore-test.key
   ```
   Add to `backend/.env`:
   ```
   BACKUP_S3_BUCKET=<the bucket>
   BACKUP_RECOVERY_KEY=age1…            # from step 2
   BACKUP_TEST_KEY_FILE=/home/ubuntu/.backup-keys/restore-test.key
   BACKUP_TOOLS_DIR=/home/ubuntu/tools/dbtools/bin
   BACKUP_MONGOD=/home/ubuntu/tools/mongodb/bin/mongod
   ```
4. **Turn it on:** `bash /srv/vfi-crm/deploy/backup/install.sh`. It checks everything first and stops if
   something is missing. Then `pm2 restart vfi-crm-api --update-env`, so the page and the alerts know.
5. **First run:** `sudo systemctl start vfi-backup.service`, then `vfi-restore-test.service`.
6. **Try the recovery key** once with a real backup ([disaster-recovery.md](disaster-recovery.md) → The
   drill), and again every three months. No server can do this for you: it doesn't have that key.

Turn it off: `bash deploy/backup/install.sh --remove`, empty `BACKUP_S3_BUCKET`, restart. Nothing is deleted.

## Commands

| On the server, in `backend/` | |
| --- | --- |
| `npm run backup -- check` | Are the tools, keys, bucket and disk ready? Changes nothing |
| `npm run backup -- status` | The last runs, and anything wrong |
| `npm run backup -- run` | A backup now |
| `npm run backup -- restore-test` | A restore test now |
| `systemctl list-timers 'vfi-*'` | When the next ones run |

## Limits

- **Up to 24 hours can be lost.** The free Atlas tier has no point-in-time backups. A paid tier adds its
  own backups; these stay useful as the copy that doesn't depend on Atlas.
- The dump isn't one instant: people keep working during it. The restore test accepts any count between
  the ones before and after.
- Only the CRM's own database is backed up, not other databases on the same Atlas cluster.
- **The bucket is in the same AWS account as the server.** That covers a lost, broken or hacked server,
  not a lost AWS account. For that, download a monthly backup to another place, or have the bucket in a
  second AWS account.

## Code

| | |
| --- | --- |
| `backend/src/modules/backup/` | `backup.create.js` (a backup), `backup.restore-test.js`, `backup.health.js` (page and alerts), `backup.crypto.js`, `backup.storage.js` (S3; has no delete), `retention.js`, `backup.settings.js` |
| `backend/scripts/backup.js`, `backup-keys.js` | The commands. `backup-keys.js` needs no `.env` or database |
| `deploy/backup/`, `deploy/aws/backup-bucket.yaml` | Timers and installer, the bucket |
| `frontend/src/pages/developer/BackupsPage.jsx` | The page |
| `backend/tests/backup.test.js`, `fake-s3.js` | Real MongoDB tools against a fake S3 with made-up data. Without `mongodump` on the computer those tests are skipped |

## Changes

- **2026-12-26**: Automatic backups: nightly to S3, weekly restore test, alerts, Developer → Backups and
  the recovery guide. Off until a bucket and keys are set. Backups made by hand before
  this are left as they are.
- **2026-12-26**: `backup-keys -- open` says when a file is missing, before it asks for the passphrase.
