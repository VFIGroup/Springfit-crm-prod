/**
 * Queueing inbound lead notifications, and the error type source handlers throw.
 * The worker that processes the queue is in inbound-lead.worker.js.
 */
import { InboundLead } from './inbound-lead.model.js';

const DUPLICATE_KEY = 11000;

/**
 * Thrown by a source handler when a notification can't become a lead (yet).
 *
 * retryable: true   a temporary or fixable problem (source API down, token expired, brand not
 *                   mapped): retried with back-off
 * retryable: false  the data itself is unusable (no valid phone number): marked failed at once
 */
export class InboundLeadError extends Error {
  constructor(code, message, { retryable = true } = {}) {
    super(message);
    this.name = 'InboundLeadError';
    this.code = code;
    this.retryable = retryable;
  }
}

/**
 * Stores a notification for the worker. Returns true if it is new, false if this exact one
 * (same source + id) was already queued, e.g. a webhook delivered twice.
 */
export async function enqueueInboundLead({ source, externalId, payload = {} }) {
  try {
    const result = await InboundLead.updateOne(
      { source, externalId },
      { $setOnInsert: { source, externalId, payload } },
      { upsert: true },
    );
    return result.upsertedCount > 0;
  } catch (error) {
    // Two deliveries of the same notification at the same moment: the other one stored it.
    if (error.code === DUPLICATE_KEY) return false;
    throw error;
  }
}
