# Getting the CRM back

Print this page, and keep it with the recovery key: when it's needed, the CRM isn't there to ask.

**You need**

1. Sign-in to AWS, MongoDB Atlas, GitHub and the domain's DNS (BigRock).
2. The recovery key file (`vfi-crm-recovery.key.age`) **and** its passphrase.
3. A computer with Node 22 and the MongoDB Database Tools (`mongorestore`).

**What happened?**

| | Do |
| --- | --- |
| The server is gone; the database is fine | Parts 1, 2, 4. No data is lost: it lives in Atlas |
| The database is lost or damaged; the server is fine | Part 0, then 1 and 3 |
| Both are gone | Parts 1 to 4 |
| Somebody broke in | Part 5 first, then as above |

Expect to lose what was entered after the last backup (up to 24 hours) when the **database** has to be
restored. As an estimate, not measured: 1 to 2 hours for a new server.

## 0. Stop the damage

If the server still runs but the data is wrong, stop the CRM and the timers before anything else, so
nothing makes it worse. Meta, Shopify and WhatsApp keep trying to deliver for some time.

```bash
pm2 stop vfi-crm-api
sudo systemctl stop vfi-backup.timer vfi-restore-test.timer
```

## 1. Get the newest good backup

In the AWS console open the backup bucket → `daily/` → the newest day → the folder. Take a folder that
has a `manifest.json`; without one it's unfinished. If the damage is older than today, choose a day from
before it (then `weekly/`, `monthly/`). Download all three files into one empty folder.

```bash
git clone https://github.com/VFIGroup/Springfit-crm-prod.git && cd Springfit-crm-prod/backend && npm ci
cd <the folder with the three files>

# These must be the two "sha256" values in manifest.json
shasum -a 256 *.age

# Open them. Each asks for the passphrase.
unlock() { node <repository>/backend/scripts/backup-keys.js open --key <…>/vfi-crm-recovery.key.age --in "$1.age" --out "$1"; }
unlock settings.tar.gz
unlock database.archive.gz
mkdir settings && tar -xzf settings.tar.gz -C settings
```

The files are ordinary age files, so the `age` tool opens them too: `age -d vfi-crm-recovery.key.age >
recovery.key`, then `age -d -i recovery.key -o settings.tar.gz settings.tar.gz.age`.

You now have every setting and customer contact unprotected on this computer. Delete the folder when
the CRM is back.

## 2. A new server

1. EC2 in Mumbai (`ap-south-1`): Ubuntu, t3.small, 20 GB, ports 22, 80 and 443, **the same IAM role as
   before** (it gives access to the uploads and backup buckets).
2. Move the **Elastic IP** to the new server. DNS and Atlas's allow list then need no change. If the
   address is lost: change the DNS A record, and add the new one in Atlas → Network Access.
3. `settings/SERVER.json` says which commit and versions were running. Follow
   [deploy/README.md](../deploy/README.md) → First-time setup, but **use the recovered `.env`** instead of
   writing a new one: copy `settings/srv/vfi-crm/backend/.env` to `/srv/vfi-crm/backend/.env`, then
   `chmod 600`. A new `LEAD_DATA_KEY` would make every phone and email unreadable.
4. nginx: compare `settings/etc/nginx/` with what the setup made, and copy the sites
   (`sites-available/vfi-crm`, `vfi-crm-default`). They name certificates that aren't there yet, so run
   certbot for the domain first (deploy/README.md → HTTPS), then `sudo nginx -t`.

## 3. The database

Restore into a **new, empty** cluster or database, not over the damaged one: it stays as evidence, and
nothing is overwritten if something goes wrong here.

```bash
# The address goes in a file, so it isn't in the shell's history. Without a database name in it.
printf 'uri: "mongodb+srv://…"\n' > restore.yaml && chmod 600 restore.yaml
mongorestore --config=restore.yaml --archive=database.archive.gz --gzip --nsInclude='VFI_CRM.*' --stopOnError
```

It ends with "N document(s) restored successfully. 0 document(s) failed to restore". Compare a few
collections with the numbers in `manifest.json`. Then set `MONGODB_URI` in `backend/.env` to the new
address, with `/VFI_CRM` as the database name.

If the damaged database must be used again, rename or drop its collections only after the restored copy
has been checked.

## 4. Start and check

```bash
bash /srv/vfi-crm/deploy/deploy.sh
curl -s http://127.0.0.1:5050/health
```

- Sign in. Open a lead and show its phone number: that proves `LEAD_DATA_KEY`.
- Open a visit photo: that proves the uploads bucket.
- Developer → Integrations: Meta, Google, Shopify and email. Shopify catches up by itself; for Meta run
  `npm run meta -- status`.
- WhatsApp: a message to each brand's number arrives.
- Then turn the backups on again on the new server: [backups.md](backups.md) → Setting it up, steps 3 to 5.
  Make a new restore-test key; the old one was only on the lost server.

## 5. After a break-in

The attacker may have read everything in `.env`. Backups can't be deleted or replaced from the server, and
the settings backups can't be opened with anything on it.

- Build a new server. Don't clean the old one.
- Change the database password, `JWT_ACCESS_SECRET` (signs everybody out), and the Meta, WhatsApp, Google,
  Shopify, email and AI keys.
- **Not** `LEAD_DATA_KEY`: the data is encrypted with it, and changing it needs a migration.
- Choose a backup from before the break-in.

## The drill

Every three months, to be sure the recovery key and its passphrase still work. Nothing here touches the
live CRM: do part 1 with the newest backup, check that `settings/srv/vfi-crm/backend/.env` is there, and
restore into a database on your own computer:

```bash
mongod --dbpath "$(mktemp -d)" --port 27999 --bind_ip 127.0.0.1    # in a second window
mongorestore --uri=mongodb://127.0.0.1:27999 --archive=database.archive.gz --gzip --nsInclude='VFI_CRM.*'
```

Delete the folder and the test database afterwards. Write down the date and who did it.
