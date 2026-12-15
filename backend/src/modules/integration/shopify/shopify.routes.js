/**
 * POST /api/v1/webhooks/shopify: order webhooks from the brand stores.
 *
 * Shopify signs each delivery with the store app's client secret (HMAC-SHA256 of the raw body,
 * base64, in X-Shopify-Hmac-Sha256) and waits at most 5 seconds. So this only checks the
 * signature, saves the delivery (encrypted: it holds the buyer's contact details) and answers;
 * shopify.worker.js applies it. A retried delivery (same X-Shopify-Webhook-Id) is saved once.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import { ApiError } from '#utils/api-error.js';
import { encryptField } from '#utils/field-encryption.js';
import { storeFor } from './shopify.client.js';
import { ShopifyEvent, ShopifyStoreState } from './shopify.models.js';
import { processShopifyEventsSoon } from './shopify.worker.js';

// An order with many lines stays far below this (and nginx allows 1 MB).
const BODY_LIMIT = '1mb';

export function isValidShopifySignature(rawBody, header, secret) {
  if (!header || !secret) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  let given;
  try {
    given = Buffer.from(String(header), 'base64');
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function receive(req, res) {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const domain = req.get('x-shopify-shop-domain');
  const store = storeFor(domain);
  if (!store || !isValidShopifySignature(rawBody, req.get('x-shopify-hmac-sha256'), store.clientSecret)) {
    req.log.warn(
      { store: store?.domain ?? 'unknown' },
      'Shopify webhook refused: unknown store or bad signature',
    );
    throw ApiError.unauthorized('Invalid signature', { code: 'INVALID_SIGNATURE' });
  }

  const topic = String(req.get('x-shopify-topic') ?? '').slice(0, 80);
  const webhookId = String(req.get('x-shopify-webhook-id') ?? req.get('x-shopify-event-id') ?? '').slice(
    0,
    120,
  );
  if (!webhookId) throw ApiError.badRequest('Missing X-Shopify-Webhook-Id', { code: 'MISSING_WEBHOOK_ID' });

  let queued = false;
  try {
    await ShopifyEvent.create({
      store: store.domain,
      topic,
      webhookId,
      payloadEnc: encryptField(rawBody.toString('utf8')),
    });
    queued = true;
  } catch (error) {
    if (error?.code !== 11000) throw error; // 11000: a retry of a delivery we already have
  }
  res.status(200).json({ success: true, message: 'Received' });
  ShopifyStoreState.updateOne(
    { store: store.domain },
    { $set: { lastWebhookAt: new Date() } },
    { upsert: true },
  ).catch(() => {});
  if (queued) processShopifyEventsSoon();
}

const router = Router();
// Raw bytes: the signature is checked against the exact body Shopify sent.
router.post('/', express.raw({ type: () => true, limit: BODY_LIMIT }), receive);

export default router;
