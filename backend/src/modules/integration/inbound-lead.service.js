/**
 * Queueing inbound lead notifications, and the error type source handlers throw.
 * The worker that processes the queue is in inbound-lead.worker.js.
 */
import { ingestLead } from '#modules/lead/lead-intake.service.js';
import { ApiError } from '#utils/api-error.js';
import { INBOUND_LEAD_STATUSES, InboundLead } from './inbound-lead.model.js';

const DUPLICATE_KEY = 11000;

/**
 * Thrown by a source handler when a notification can't become a lead (yet).
 *
 * retryable: true   a temporary or fixable problem (source API down, token expired, brand not
 *                   mapped): retried with back-off
 * retryable: false  the data itself is unusable (no valid phone number): marked failed at once
 */
export class InboundLeadError extends Error {
  /**
   * @param {object} [options]
   * @param {number} [options.retryAfterMs]  don't retry before this (e.g. the source is throttling us)
   * @param {object} [options.graph]         Meta's error { code, subcode, message }, when it came from Meta
   */
  constructor(code, message, { retryable = true, retryAfterMs = null, graph = null } = {}) {
    super(message);
    this.name = 'InboundLeadError';
    this.code = code;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
    this.graph = graph;
  }
}

/**
 * ingestLead() for a source handler: returns the worker's "done" result. Data ingestLead()
 * rejects (no valid phone number…) fails the notification for good instead of being retried.
 *
 * @param {object} input     ingestLead() input, mapped from the source's lead
 * @param {object} [options] ingestLead() options (e.g. { history: true })
 */
export async function ingestInboundLead(input, options) {
  try {
    const { lead, outcome } = await ingestLead(input, options);
    return { status: INBOUND_LEAD_STATUSES.DONE, lead: lead._id, outcome };
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 400) {
      const reasons = (error.details ?? []).map((detail) => `${detail.field}: ${detail.message}`).join('; ');
      throw new InboundLeadError('INVALID_LEAD', `Lead can't be added: ${reasons || error.message}`, {
        retryable: false,
      });
    }
    throw error;
  }
}

/**
 * Stores a notification for the worker. Returns true if it is new, false if this exact one
 * (same source + id) was already queued, e.g. a webhook delivered twice.
 *
 * @param {object} notification
 * @param {string} [notification.dataEnc]  the lead's answers, already encrypted (see the model)
 */
export async function enqueueInboundLead({ source, externalId, payload = {}, dataEnc = null }) {
  try {
    const result = await InboundLead.updateOne(
      { source, externalId },
      { $setOnInsert: { source, externalId, payload, dataEnc } },
      { upsert: true },
    );
    return result.upsertedCount > 0;
  } catch (error) {
    // Two deliveries of the same notification at the same moment: the other one stored it.
    if (error.code === DUPLICATE_KEY) return false;
    throw error;
  }
}
