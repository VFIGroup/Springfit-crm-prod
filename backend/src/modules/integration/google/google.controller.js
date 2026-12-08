import { config } from '#config/env.js';
import { ApiError } from '#utils/api-error.js';
import { sendSuccess } from '#utils/api-response.js';
import { processInboundLeadsSoon } from '../inbound-lead.worker.js';
import { recordGoogleLead } from './google.service.js';

/**
 * POST: a lead form submission from Google Ads. Queue it and answer at once; the worker adds it
 * to the CRM. The brand comes from the URL (/webhooks/google/<brand>).
 */
export async function receiveWebhook(req, res) {
  if (!config.google.webhookEnabled) {
    throw ApiError.notFound('Google Ads lead forms are not set up on this server', {
      code: 'GOOGLE_NOT_CONFIGURED',
    });
  }
  const { queued } = await recordGoogleLead(req.body, req.params.brand, req.log);
  sendSuccess(res, { message: 'Received', data: { queued } });
  if (queued) processInboundLeadsSoon();
}
