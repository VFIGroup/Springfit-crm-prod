/**
 * PM2 process file for production. PM2 keeps the API running, restarts it if it crashes and
 * starts it again when the server reboots (after `pm2 startup` + `pm2 save`).
 *
 *   pm2 startOrReload ecosystem.config.cjs   # start, or restart with new code
 *   pm2 logs vfi-crm-api                     # live logs
 *   pm2 status
 *
 * Settings come from backend/.env (the app loads it itself).
 */
module.exports = {
  apps: [
    {
      name: 'vfi-crm-api',
      script: 'src/server.js',
      cwd: __dirname,
      // One process on purpose: rate limits, the role cache and the inbound-lead worker live in
      // memory. Running several needs those moved to Redis first.
      instances: 1,
      exec_mode: 'fork',
      env: { NODE_ENV: 'production' },
      max_memory_restart: '500M',
      // Longer than the app's own 10 s graceful shutdown, so in-flight requests can finish.
      kill_timeout: 12_000,
      restart_delay: 3_000,
      time: true,
    },
  ],
};
