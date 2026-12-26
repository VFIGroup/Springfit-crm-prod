/**
 * Developer → Backups, mounted at /api/v1/backups. Read-only on purpose: backups are made and tested
 * by the server's timers, and restoring is done by hand (docs/disaster-recovery.md), so a stolen
 * sign-in can't touch them.
 */
import { Router } from 'express';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { sendSuccess } from '#utils/api-response.js';
import { backupStatus } from './backup.health.js';

const router = Router();

router.use(authenticate, requirePermission(PERMISSIONS.INTEGRATION_MANAGE));

router.get('/', async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  sendSuccess(res, { data: await backupStatus() });
});

export default router;
