/**
 * Turns queued inbound lead notifications into CRM leads.
 *
 * Runs inside the API process: every 30 seconds, and straight away when a webhook queues
 * something. Each notification is claimed atomically, so several API instances can run it
 * side by side without processing the same one twice. Failures are retried with back-off
 * (1 min, 5 min, 15 min, 1 h, 3 h, 6 h, 12 h, then daily), 10 attempts in all.
 */
import { logger } from '#config/logger.js';
import { LEAD_SOURCES } from '#constants/leads.js';
import { InboundLead, INBOUND_LEAD_STATUSES as STATUS } from './inbound-lead.model.js';
import { InboundLeadError } from './inbound-lead.service.js';
import { processGoogleLead } from './google/google.service.js';
import { processMetaLead } from './meta/meta.service.js';
import { processMyOperatorCall } from './myoperator/myoperator.service.js';
import { processWebsiteLead } from './website/website.service.js';
import { processWhatsAppMessage } from './whatsapp/whatsapp.webhook.js';

/**
 * One handler per source: (inboundLead) => { status: 'done', lead, outcome } | { status: 'ignored', note }.
 * Throws InboundLeadError (or anything else, treated as temporary) when it can't finish.
 */
const HANDLERS = {
  [LEAD_SOURCES.META]: processMetaLead,
  [LEAD_SOURCES.GOOGLE]: processGoogleLead,
  [LEAD_SOURCES.WEBSITE]: processWebsiteLead,
  [LEAD_SOURCES.IVR]: processMyOperatorCall,
  [LEAD_SOURCES.WHATSAPP]: processWhatsAppMessage,
};

const MINUTE = 60 * 1000;
const RETRY_DELAYS_MS = [1, 5, 15, 60, 180, 360, 720, 1440, 1440].map((minutes) => minutes * MINUTE);
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
// A worker that crashes mid-way releases its claim after this long.
const LOCK_MS = 5 * MINUTE;
const POLL_INTERVAL_MS = 30 * 1000;
const KEEP_FINISHED_MS = 90 * 24 * 60 * MINUTE;

let timer = null;
let running = null;
let runAgain = false;
let stopping = false;

/** Claims the next due notification (or one whose worker died). */
function claimNext() {
  const now = new Date();
  return InboundLead.findOneAndUpdate(
    {
      $or: [
        { status: STATUS.PENDING, nextAttemptAt: { $lte: now } },
        { status: STATUS.PROCESSING, lockedUntil: { $lte: now } },
      ],
    },
    {
      $set: { status: STATUS.PROCESSING, lockedUntil: new Date(now.getTime() + LOCK_MS) },
      $inc: { attempts: 1 },
    },
    { sort: { nextAttemptAt: 1 }, returnDocument: 'after' },
  );
}

const DUPLICATE_KEY = 11000;

async function markFinished(item, result) {
  const now = new Date();
  await InboundLead.updateOne(
    { _id: item._id, status: STATUS.PROCESSING },
    {
      $set: {
        status: result.status,
        lead: result.lead ?? null,
        outcome: result.outcome ?? null,
        note: result.note ?? null,
        // The lead is in the CRM (or deliberately skipped): don't keep a second copy of its answers.
        dataEnc: null,
        error: null,
        lockedUntil: null,
        processedAt: now,
        expiresAt: new Date(now.getTime() + KEEP_FINISHED_MS),
      },
    },
  );
  logger.info(
    {
      source: item.source,
      externalId: item.externalId,
      status: result.status,
      outcome: result.outcome,
      leadId: result.lead,
    },
    'Inbound lead processed',
  );
}

async function markFailed(item, error) {
  const retryable = error.retryable !== false;
  const giveUp = !retryable || item.attempts >= MAX_ATTEMPTS;
  const code = typeof error.code === 'string' ? error.code : 'UNEXPECTED_ERROR';
  const message = String(error.message ?? error).slice(0, 500);

  await InboundLead.updateOne(
    { _id: item._id, status: STATUS.PROCESSING },
    {
      $set: {
        status: giveUp ? STATUS.FAILED : STATUS.PENDING,
        nextAttemptAt: giveUp
          ? null
          : new Date(Date.now() + Math.max(RETRY_DELAYS_MS[item.attempts - 1], error.retryAfterMs ?? 0)),
        error: { code, message },
        lockedUntil: null,
      },
    },
  );

  const context = { source: item.source, externalId: item.externalId, attempts: item.attempts, code };
  if (!(error instanceof InboundLeadError))
    logger.error({ ...context, err: error }, 'Inbound lead: unexpected error');
  if (giveUp) logger.error(context, `Inbound lead failed: ${message}`);
  else logger.warn(context, `Inbound lead will be retried: ${message}`);
  return { status: giveUp ? STATUS.FAILED : STATUS.PENDING, error: { code, message } };
}

/** Runs the handler for a claimed notification and records the result. Never throws. */
async function processOne(item, handler = HANDLERS[item.source]) {
  try {
    if (!handler) {
      throw new InboundLeadError('NO_HANDLER', `No handler for source "${item.source}"`, {
        retryable: false,
      });
    }
    const result = await handler(item);
    await markFinished(item, result);
    return result;
  } catch (error) {
    return markFailed(item, error);
  }
}

/**
 * Records a lead and processes it at once with `handler`, for imports that already hold the
 * lead's data (no queueing, no second fetch). Returns null if this lead was received before;
 * otherwise the result: { status: 'done' | 'ignored' | 'failed' | 'pending', outcome?, error? }.
 *
 * It goes through the same records as the queue: if the import stops half-way, or the handler
 * fails with a temporary error, the worker picks the lead up later with the source's normal
 * handler (which must then honour whatever `payload` says, e.g. `history`).
 */
export async function recordAndProcessInboundLead({ source, externalId, payload = {} }, handler) {
  let item;
  try {
    const now = Date.now();
    item = await InboundLead.create({
      source,
      externalId,
      payload,
      status: STATUS.PROCESSING,
      attempts: 1,
      nextAttemptAt: new Date(now),
      lockedUntil: new Date(now + LOCK_MS),
    });
  } catch (error) {
    if (error.code === DUPLICATE_KEY) return null;
    throw error;
  }
  return processOne(item, handler);
}

/** Processes every due notification, one at a time. Resolves with how many it handled. */
export async function drainInboundLeads() {
  let handled = 0;
  while (!stopping) {
    const item = await claimNext();
    if (!item) break;
    await processOne(item);
    handled += 1;
  }
  return handled;
}

/**
 * Starts a run now, or right after the current one ends. Never rejects (it runs in the
 * background, and an unhandled rejection would stop the server).
 */
export function processInboundLeadsSoon() {
  if (running) {
    runAgain = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        runAgain = false;
        await drainInboundLeads();
      } while (runAgain && !stopping);
    } catch (error) {
      logger.error({ err: error }, 'Inbound lead worker run failed; will try again on the next tick');
    } finally {
      running = null;
    }
  })();
  return running;
}

export function startInboundLeadWorker() {
  stopping = false;
  timer = setInterval(processInboundLeadsSoon, POLL_INTERVAL_MS);
  timer.unref();
  processInboundLeadsSoon();
}

/** Stops polling and waits for the lead in progress to finish. */
export async function stopInboundLeadWorker() {
  stopping = true;
  clearInterval(timer);
  timer = null;
  await running;
}
