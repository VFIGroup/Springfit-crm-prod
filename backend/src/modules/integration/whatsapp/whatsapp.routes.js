import express, { Router } from 'express';
import { config } from '#config/env.js';
import { ApiError } from '#utils/api-error.js';
import { sendSuccess } from '#utils/api-response.js';
import { processInboundLeadsSoon } from '../inbound-lead.worker.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isValidVerifyToken, recordWhatsAppWebhook } from './whatsapp.webhook.js';

// Meta batches messages and statuses; a batch stays far below this.
const WEBHOOK_BODY_LIMIT = '1mb';
const MAX_CHALLENGE_LENGTH = 256;

/**
 * Meta signs each call with the secret of the app it's for: the main app (META_APP_SECRET) or a
 * brand's own portfolio app (WHATSAPP_BRAND_APP_SECRETS).
 */
function isValidSignature(rawBody, header) {
  if (typeof header !== 'string' || !header.startsWith('sha256=')) return false;
  const given = Buffer.from(header);
  const secrets = [config.meta.appSecret, ...config.whatsapp.brandAppSecrets.values()].filter(Boolean);
  return secrets.some((secret) => {
    const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`);
    return expected.length === given.length && timingSafeEqual(expected, given);
  });
}

function ensureConfigured() {
  if (!config.whatsapp.webhookEnabled) {
    throw ApiError.notFound('WhatsApp is not set up on this server', { code: 'WHATSAPP_NOT_CONFIGURED' });
  }
}

/** GET: Meta calls this once, when the callback URL is saved in the app's WhatsApp settings. */
function verifyWebhook(req, res) {
  ensureConfigured();
  const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = req.query;
  const valid =
    mode === 'subscribe' &&
    isValidVerifyToken(token) &&
    typeof challenge === 'string' &&
    challenge.length <= MAX_CHALLENGE_LENGTH;
  if (!valid) {
    req.log.warn(
      'WhatsApp webhook verification refused: the verify token does not match WHATSAPP_VERIFY_TOKEN',
    );
    throw ApiError.forbidden('Webhook verification failed', { code: 'WHATSAPP_VERIFY_FAILED' });
  }
  req.log.info('WhatsApp webhook verified');
  res.type('text/plain').send(challenge);
}

/** POST: messages and delivery statuses. Queue them and answer at once (Meta retries otherwise). */
async function receiveWebhook(req, res) {
  ensureConfigured();
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!isValidSignature(rawBody, req.get('x-hub-signature-256'))) {
    req.log.warn('WhatsApp webhook refused: invalid signature (check META_APP_SECRET)');
    throw ApiError.unauthorized('Invalid signature', { code: 'INVALID_SIGNATURE' });
  }
  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw ApiError.badRequest('Request body is not valid JSON', { code: 'INVALID_JSON' });
  }
  const { received, queued } = await recordWhatsAppWebhook(payload, req.log);
  sendSuccess(res, { message: 'Received', data: { received, queued } });
  if (queued > 0) processInboundLeadsSoon();
}

const router = Router();
router.get('/', verifyWebhook);
// Raw bytes, not parsed JSON: the signature is checked against the exact body Meta sent.
router.post('/', express.raw({ type: () => true, limit: WEBHOOK_BODY_LIMIT }), receiveWebhook);

export default router;
