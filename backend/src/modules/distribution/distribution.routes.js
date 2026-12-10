import { Router } from 'express';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { validate } from '#middlewares/validate.js';
import * as controller from './distribution.controller.js';
import { listEventsSchema, previewSchema, updateSettingsSchema } from './distribution.validation.js';

const router = Router();

// Super Admin only for now (the permission can be given to other roles later).
router.use(authenticate, requirePermission(PERMISSIONS.LEAD_DISTRIBUTION_MANAGE));
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/overview', controller.getOverview);
router.get('/status', controller.getStatus);
router.get('/settings', controller.getSettings);
router.patch('/settings', validate(updateSettingsSchema), controller.updateSettings);
router.get('/preview', validate(previewSchema), controller.preview);
router.get('/events', validate(listEventsSchema), controller.listEvents);
router.get('/stream', controller.stream);

export default router;
