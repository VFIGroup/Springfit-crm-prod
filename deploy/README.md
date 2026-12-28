# Deploying VFI CRM

One Ubuntu server runs everything; MongoDB stays on Atlas.

```
https://<domain>
   │
 Nginx (ports 80/443, HTTPS via Let's Encrypt)
   ├── /        → frontend/dist (static files)
   └── /api/*   → Node API on 127.0.0.1:5050 (kept running by PM2)
MongoDB Atlas (allow the server's Elastic IP in Atlas → Network Access)
```

| File                       | What it does                                                        |
| -------------------------- | ------------------------------------------------------------------- |
| `setup-server.sh`          | One-time server setup (Node 22, Nginx, PM2, Certbot, firewall, swap) |
| `deploy.sh`                | Pull from GitHub, install, build, restart. Run for every update.     |
| `nginx/vfi-crm.conf`       | Nginx site: frontend + `/api` proxy                                  |
| `../backend/ecosystem.config.cjs` | PM2 process settings                                          |
| `backup/install.sh`        | Turns on the nightly backups ([docs/backups.md](../docs/backups.md)) |
| `aws/backup-bucket.yaml`   | The private S3 bucket they go to (CloudFormation)                    |

## First-time setup

1. **Server**: EC2 Ubuntu 24.04/26.04, t3.small, security group open for 22, 80, 443, Elastic IP.
2. **Atlas**: add the Elastic IP under Network Access.
3. On the server:
   ```bash
   curl -fsSLO https://raw.githubusercontent.com/VFIGroup/Springfit-crm-prod/main/deploy/setup-server.sh
   bash setup-server.sh crm.example.com      # or without a domain for now
   ```
4. Create `/srv/vfi-crm/backend/.env` (`chmod 600`), starting from `backend/.env.example`. Production values:

   | Setting                | Value                                                                 |
   | ---------------------- | --------------------------------------------------------------------- |
   | `NODE_ENV`             | `production`                                                          |
   | `PORT`                 | `5050`                                                                |
   | `TRUST_PROXY`          | `1` (Nginx is in front)                                               |
   | `MONGODB_URI`          | Atlas connection string                                               |
   | `JWT_ACCESS_SECRET`    | new random value: `openssl rand -hex 64`                              |
   | `LEAD_DATA_KEY`        | **must be the key the database's lead data was encrypted with**. Back it up. |
   | `CLIENT_URL`, `CORS_ORIGINS` | `https://crm.example.com`                                       |
   | `COOKIE_SAME_SITE`     | `strict`                                                              |
   | `META_*`               | as in development, if Meta lead ads are used                         |
   | `SMTP_*`               | optional (only the "forgot password" email uses it)                   |
   | `FILE_STORAGE`, `S3_BUCKET`, `AWS_REGION` | `s3`, the private uploads bucket, `ap-south-1`. The EC2 instance's IAM role gives access (no AWS keys in `.env`) |

5. Deploy: `bash /srv/vfi-crm/deploy/deploy.sh`
6. First Super Admin (only on an empty database):
   `cd /srv/vfi-crm/backend && npm run create-super-admin -- --name "…" --email …`

## HTTPS (needs a domain)

1. DNS: add an **A record** for the domain pointing to the Elastic IP. Check with `dig +short crm.example.com`.
2. On the server:
   ```bash
   sudo sed -i 's/server_name .*;/server_name crm.example.com;/' /etc/nginx/sites-available/vfi-crm
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d crm.example.com --redirect -m you@company.com --agree-tos -n
   ```
3. Set `CLIENT_URL` and `CORS_ORIGINS` in `backend/.env` to `https://crm.example.com`, then
   `pm2 restart vfi-crm-api --update-env`.
4. Meta app → Webhooks: callback URL `https://crm.example.com/api/v1/webhooks/meta`.

Login needs HTTPS in production: the session cookie is `Secure`, so browsers won't keep it over plain HTTP.

### Temporary HTTPS without a domain (current setup)

Until the real domain is ready, the server uses **`https://35-154-2-37.sslip.io`**. sslip.io is a free
public DNS service: that name always resolves to `35.154.2.37`, so Let's Encrypt can issue a normal,
browser-trusted certificate for it (renewed automatically by certbot's timer).

- `/etc/nginx/sites-available/vfi-crm`: `server_name 35-154-2-37.sslip.io` (+ the HTTPS block certbot added)
- `/etc/nginx/sites-available/vfi-crm-default`: sends the bare IP and unknown names to the HTTPS address
- `backend/.env`: `CLIENT_URL` and `CORS_ORIGINS` = `https://35-154-2-37.sslip.io`

Switching to the real domain: follow the steps above with the new name, change the redirect target in
`vfi-crm-default`, update the Meta webhook URL, and optionally `sudo certbot delete --cert-name 35-154-2-37.sslip.io`.

## What happens during a restart

One API process runs at a time, so nothing answers between the old one stopping and the new one
listening. `shutdown()` in `backend/src/server.js` keeps the stopping part short:

1. No new connections. Live streams (notifications, WhatsApp, distribution, IVR) are closed; browsers
   reconnect by themselves and refetch what they missed. Requests in progress are answered.
2. The workers (inbound leads, Shopify, Google Ads, campaigns, automations) finish the item in hand
   and take no new one. The rest stays queued for the new process.
3. Work nobody waits for, such as notification emails, finishes (`backend/src/utils/background-work.js`;
   wrap new fire-and-forget work in `inBackground()`).
4. The database closes and the process exits with code 0. After 10 s it is forced to exit (code 1,
   "Shutdown timed out" in the log).

Not waited for: long repeating reads (audience sync, template sync, Shopify catch-up) and large sends
started by a person (announcements, welcome emails, Meta history import). Avoid deploying during those
sends. Webhooks refused meanwhile are sent again by Meta, MyOperator and Shopify.

Measured on a Mac with browser streams open (2026-12-27): stopping went from 10 s to under 0.1 s. The
new process's start-up time is unchanged. Test: `backend/tests/graceful-shutdown.test.js`.

## Everyday commands (on the server)

| Task             | Command                                        |
| ---------------- | ---------------------------------------------- |
| Deploy an update | `bash /srv/vfi-crm/deploy/deploy.sh`           |
| Live API logs    | `pm2 logs vfi-crm-api`                         |
| API status       | `pm2 status`                                   |
| Restart the API  | `pm2 restart vfi-crm-api --update-env`         |
| Nginx logs       | `sudo tail -f /var/log/nginx/error.log`        |
| Roll back        | `git -C /srv/vfi-crm log --oneline -10`, then `bash /srv/vfi-crm/deploy/deploy.sh <commit>` |
| Backup status    | `cd /srv/vfi-crm/backend && npm run backup -- status` |
| Server lost      | [docs/disaster-recovery.md](../docs/disaster-recovery.md) |
| Locked out admin | `cd /srv/vfi-crm/backend && npm run reset-password -- --email …` |
