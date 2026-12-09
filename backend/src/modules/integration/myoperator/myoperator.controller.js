import { config } from '#config/env.js';
import { ApiError } from '#utils/api-error.js';
import { processInboundLeadsSoon } from '../inbound-lead.worker.js';
import { recordMyOperatorEvent } from './myoperator.service.js';

/** POST: a MyOperator Webhooks v2 event. Answer 200 quickly (MyOperator retries anything else). */
export async function receiveMyOperatorEvent(req, res) {
  if (!config.myOperator.enabled) {
    throw ApiError.notFound('MyOperator is not set up on this server', { code: 'MYOPERATOR_NOT_CONFIGURED' });
  }
  const { queued, ignored } = await recordMyOperatorEvent(req.body, req.headers, req.log);
  res.status(200).json({ success: true, ...(ignored && { ignored }) });
  if (queued) processInboundLeadsSoon();
}
