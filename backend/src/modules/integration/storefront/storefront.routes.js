/**
 * POST /api/v1/webhooks/storefront: events from the shopping pixel on the brand websites
 * (storefront.service.js). Off (404) until STOREFRONT_TRACKING_KEYS is set.
 *
 * Shopify runs custom pixels in a sandboxed frame, so the Origin header doesn't name the website;
 * any page may call this, and the answer says nothing.
 */
import express, { Router } from 'express';
import { config } from '#config/env.js';
import { storefrontLimiter } from '#middlewares/rate-limiter.js';
import { ApiError } from '#utils/api-error.js';
import { recordStorefrontEvent } from './storefront.service.js';

const BODY_LIMIT = '8kb';
const router = Router();

router.use((_req, res, next) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' });
  res.removeHeader('Access-Control-Allow-Credentials');
  if (config.storefront.trackingKeys.size === 0)
    throw ApiError.notFound('Shopping events are not set up on this server', { code: 'STOREFRONT_OFF' });
  next();
});

// JSON sent as text/plain, so the browser needs no preflight request.
router.post(
  '/',
  storefrontLimiter,
  express.text({ type: () => true, limit: BODY_LIMIT }),
  async (req, res) => {
    await recordStorefrontEvent(typeof req.body === 'string' ? req.body : '');
    res.status(204).end();
  },
);

export default router;
