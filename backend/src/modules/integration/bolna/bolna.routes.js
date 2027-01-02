/**
 * Bolna's webhook: POST /api/v1/webhooks/bolna, on every status change of an AI call.
 *
 * Bolna doesn't sign webhooks, so each agent sends our own secret in the x-crm-key header, and
 * even then only the call's id is used: the result is read from Bolna with our key. Answers 200
 * at once; a result that can't be read now is fetched by the worker within 10 minutes.
 */
import { timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import { config } from '#config/env.js';
import { webhookKeyLimiter } from '#middlewares/rate-limiter.js';
import { AI_CALL_STATES, AiCall } from '#modules/ai-call/ai-call.model.js';
import { syncExecution } from '#modules/ai-call/ai-call.results.js';
import { isExecutionId } from '#modules/ai-call/bolna.client.js';
import { brandForAgent } from '#modules/ai-call/bolna.result.js';
import { ApiError } from '#utils/api-error.js';
import { inBackground } from '#utils/background-work.js';

const router = Router();

function keyMatches(given) {
  const expected = Buffer.from(config.bolna.webhookKey);
  const received = Buffer.from(typeof given === 'string' ? given : '');
  return expected.length === received.length && timingSafeEqual(expected, received);
}

/**
 * Notes an answered call before asking Bolna about it, so that a restart or an outage at Bolna in
 * that moment can't lose it: the worker asks again for every call still without a result.
 */
async function noteIncoming(id, body) {
  const brand = brandForAgent(body.agent_id);
  if (!brand || body.telephony_data?.call_type !== 'inbound') return;
  await AiCall.updateOne(
    { executionId: id },
    {
      $setOnInsert: {
        direction: 'incoming',
        brand,
        agentId: String(body.agent_id).toLowerCase(),
        state: AI_CALL_STATES.ACTIVE,
        startedAt: new Date(),
      },
    },
    { upsert: true },
  ).catch((error) => {
    if (error.code !== 11000) throw error; // two deliveries at the same moment
  });
}

router.post('/', webhookKeyLimiter, express.json({ limit: '2mb' }), async (req, res) => {
  if (!config.bolna.configured || !config.bolna.webhookKey) {
    throw ApiError.notFound('Bolna is not set up on this server', { code: 'BOLNA_NOT_CONFIGURED' });
  }
  if (!keyMatches(req.get('x-crm-key'))) {
    req.log.warn('Bolna webhook refused: wrong x-crm-key header');
    throw ApiError.unauthorized('Invalid webhook key', { code: 'INVALID_WEBHOOK_KEY' });
  }
  const id = req.body?.id;
  if (!isExecutionId(id)) return res.status(200).json({ success: true, ignored: 'no call id' });
  await noteIncoming(id, req.body);
  res.status(200).json({ success: true });
  inBackground(syncExecution(id)).catch((error) =>
    req.log.warn({ reason: error.message }, 'AI call: result not read yet, the worker tries again'),
  );
});

export default router;
