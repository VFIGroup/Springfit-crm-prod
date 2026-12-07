import { config } from '#config/env.js';
import { ApiError } from '#utils/api-error.js';
import { sendSuccess } from '#utils/api-response.js';
import { processInboundLeadsSoon } from '../inbound-lead.worker.js';
import { isValidSignature, isValidVerifyToken, recordLeadgenNotifications } from './meta.service.js';

const MAX_CHALLENGE_LENGTH = 256;

function ensureConfigured() {
  if (!config.meta.webhookEnabled) {
    throw ApiError.notFound('Meta lead ads are not set up on this server', { code: 'META_NOT_CONFIGURED' });
  }
}

/** GET: Meta calls this once, when the callback URL is saved in the app dashboard. */
export function verifyWebhook(req, res) {
  ensureConfigured();
  const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = req.query;
  const valid =
    mode === 'subscribe' &&
    isValidVerifyToken(token) &&
    typeof challenge === 'string' &&
    challenge.length <= MAX_CHALLENGE_LENGTH;

  if (!valid) {
    req.log.warn('Meta webhook verification refused: the verify token does not match META_VERIFY_TOKEN');
    throw ApiError.forbidden('Webhook verification failed', { code: 'META_VERIFY_FAILED' });
  }
  req.log.info('Meta webhook verified');
  res.type('text/plain').send(challenge);
}

/** POST: new leads. Queue them and answer at once; the worker reads the details from Meta. */
export async function receiveWebhook(req, res) {
  ensureConfigured();
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!isValidSignature(rawBody, req.get('x-hub-signature-256'))) {
    req.log.warn('Meta webhook refused: invalid signature (check META_APP_SECRET)');
    throw ApiError.unauthorized('Invalid signature', { code: 'INVALID_SIGNATURE' });
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw ApiError.badRequest('Request body is not valid JSON', { code: 'INVALID_JSON' });
  }

  const { received, queued } = await recordLeadgenNotifications(payload, req.log);
  sendSuccess(res, { message: 'Received', data: { received, queued } });
  if (queued > 0) processInboundLeadsSoon();
}
