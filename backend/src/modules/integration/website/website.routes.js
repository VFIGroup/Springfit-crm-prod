import express, { Router } from 'express';
import { websiteLeadLimiter } from '#middlewares/rate-limiter.js';
import * as websiteController from './website.controller.js';

// An enquiry is a few hundred bytes.
const BODY_LIMIT = '16kb';

const router = Router();

// The script sends JSON as text/plain (a "simple" request: no CORS preflight needed).
router.post(
  '/',
  websiteLeadLimiter,
  express.text({ type: () => true, limit: BODY_LIMIT }),
  websiteController.receiveWebsiteLead,
);

export default router;
