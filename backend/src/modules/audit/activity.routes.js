import { Router } from 'express';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { exportLimiter } from '#middlewares/rate-limiter.js';
import { validate } from '#middlewares/validate.js';
import * as activityController from './activity.controller.js';
import {
  exportActivitySchema,
  listActivitySchema,
  sessionParamSchema,
  summarySchema,
  userParamSchema,
} from './activity.validation.js';

/** Admin → Activity logs. Reading needs audit.view; signing people out also needs user.manage. */
const router = Router();

router.use(authenticate, requirePermission(PERMISSIONS.AUDIT_VIEW));

router.get('/catalog', activityController.catalog);
router.get('/', validate(listActivitySchema), activityController.list);
router.get('/summary', validate(summarySchema), activityController.summary);
router.get('/people', activityController.people);
router.get('/people/:userId', validate(userParamSchema), activityController.person);
router.get('/sessions', activityController.sessions);
router.delete(
  '/sessions/:sessionId',
  requirePermission(PERMISSIONS.USER_MANAGE),
  validate(sessionParamSchema),
  activityController.revokeSession,
);
router.post(
  '/people/:userId/sign-out',
  requirePermission(PERMISSIONS.USER_MANAGE),
  validate(userParamSchema),
  activityController.signOutEverywhere,
);
router.post('/export', exportLimiter, validate(exportActivitySchema), activityController.exportActivity);

export default router;
