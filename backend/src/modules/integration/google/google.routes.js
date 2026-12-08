import express, { Router } from 'express';
import { webhookKeyLimiter } from '#middlewares/rate-limiter.js';
import * as googleController from './google.controller.js';

// One lead form submission is a few kB.
const WEBHOOK_BODY_LIMIT = '256kb';

const router = Router();

// /webhooks/google/<brand> (one URL per brand), or /webhooks/google with GOOGLE_FORM_BRANDS.
router.post(
  ['/', '/:brand'],
  webhookKeyLimiter,
  express.json({ limit: WEBHOOK_BODY_LIMIT, type: () => true }),
  googleController.receiveWebhook,
);

export default router;
