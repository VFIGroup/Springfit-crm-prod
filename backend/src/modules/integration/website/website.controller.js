import { config } from '#config/env.js';
import { ApiError } from '#utils/api-error.js';
import { processInboundLeadsSoon } from '../inbound-lead.worker.js';
import { recordWebsiteLead } from './website.service.js';

/**
 * POST: an enquiry form submission from one of the brand websites. Queue it and answer at once.
 * The script sends it with navigator.sendBeacon, which ignores the answer.
 */
export async function receiveWebsiteLead(req, res) {
  if (!config.website.enabled) {
    throw ApiError.notFound('Website leads are not set up on this server', {
      code: 'WEBSITE_NOT_CONFIGURED',
    });
  }
  const rawBody = typeof req.body === 'string' ? req.body : '';
  const { queued } = await recordWebsiteLead(rawBody, req.headers, req.log);
  res.status(204).end();
  if (queued) processInboundLeadsSoon();
}
