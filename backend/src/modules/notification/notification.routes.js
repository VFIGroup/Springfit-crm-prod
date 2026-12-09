import { Router } from 'express';
import { authenticate } from '#middlewares/authenticate.js';
import { validate } from '#middlewares/validate.js';
import * as notificationController from './notification.controller.js';
import { listNotificationsSchema, notificationIdSchema } from './notification.validation.js';

const router = Router();

// Everyone signed in has an inbox; each person only ever sees their own notifications.
router.use(authenticate);
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/', validate(listNotificationsSchema), notificationController.listNotifications);
router.get('/unread-count', notificationController.getUnreadCount);
router.get('/stream', notificationController.stream);
router.post('/read-all', notificationController.markAllRead);
router.post('/:id/read', validate(notificationIdSchema), notificationController.markRead);

export default router;
