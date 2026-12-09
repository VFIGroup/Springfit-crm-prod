import express, { Router } from 'express';
import { webhookKeyLimiter } from '#middlewares/rate-limiter.js';
import * as myOperatorController from './myoperator.controller.js';

const router = Router();

// Only refused calls count towards the limit, so real deliveries are never limited.
router.post(
  '/',
  webhookKeyLimiter,
  express.json({ limit: '256kb' }),
  myOperatorController.receiveMyOperatorEvent,
);

export default router;
