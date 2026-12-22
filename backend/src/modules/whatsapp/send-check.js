/**
 * Can the CRM send from each WhatsApp number? See docs/whatsapp.md ("Sending and billing").
 *
 * Receiving works on every number, but Meta only lets an app send from a WhatsApp account when the
 * one who pays for it allows it. Four of our accounts are billed on a partner's credit line
 * (Kaleyra, through ConvertWay), and Meta refuses our sends there with code 10 / subcode 2593181
 * until that credit line is replaced by our own card.
 *
 * The check sends Meta a message with no recipient. It can never be delivered: Meta either refuses
 * it for permission (we can't send) or complains that "to" is missing (we can). It runs at start,
 * every 30 minutes, on "Check now" (WhatsApp → AI assistant), and a real send's result updates it
 * too. So once the card swap is done, sending switches on by itself.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { MetaGraphError, graphPostJson } from '#modules/integration/meta/meta.graph.js';
import { credentialsFor } from './whatsapp.graph.js';

export const BILLED_BY_PARTNER_SUBCODE = 2593181;
const CHECK_EVERY_MS = 30 * 60 * 1000;

/** ok: can send. partner_billing: blocked by a partner's credit line. no_access: other refusal. */
export const SEND_STATUS = {
  OK: 'ok',
  PARTNER_BILLING: 'partner_billing',
  NO_ACCESS: 'no_access',
  UNKNOWN: 'unknown',
};

const statuses = new Map(); // phoneNumberId -> { status, checkedAt, detail }

/** What a Meta error means for sending from that number, or null when it says nothing. */
export function statusFromError(error) {
  if (!(error instanceof MetaGraphError)) return null;
  if (error.code === 10 && error.subcode === BILLED_BY_PARTNER_SUBCODE) return SEND_STATUS.PARTNER_BILLING;
  if (error.isTokenError || error.isPermissionError) return SEND_STATUS.NO_ACCESS;
  return null;
}

export function recordSendStatus(phoneNumberId, status, detail = null) {
  if (!status) return;
  statuses.set(String(phoneNumberId), { status, checkedAt: new Date(), detail });
}

/** A real message went out (or Meta refused it): what that says about the number. */
export function recordSendResult(phoneNumberId, error = null) {
  if (!error) recordSendStatus(phoneNumberId, SEND_STATUS.OK);
  else recordSendStatus(phoneNumberId, statusFromError(error), error.message);
}

export function sendStatusFor(phoneNumberId) {
  return statuses.get(String(phoneNumberId))?.status ?? SEND_STATUS.UNKNOWN;
}

/** Unknown counts as yes: Meta has the last word on a real send. */
export const canSendFrom = (phoneNumberId) =>
  ![SEND_STATUS.PARTNER_BILLING, SEND_STATUS.NO_ACCESS].includes(sendStatusFor(phoneNumberId));

/** Asks Meta, without sending anything (see the top of this file). */
export async function checkNumber(phoneNumberId) {
  try {
    await graphPostJson(
      `${phoneNumberId}/messages`,
      { messaging_product: 'whatsapp', type: 'text', text: { body: 'check' } },
      credentialsFor(phoneNumberId),
    );
    // Meta accepted a message without a recipient: shouldn't happen, but it means we may send.
    recordSendStatus(phoneNumberId, SEND_STATUS.OK);
  } catch (error) {
    const status =
      statusFromError(error) ??
      // "The parameter to is required": everything but the recipient was fine.
      (error instanceof MetaGraphError && error.code === 100 ? SEND_STATUS.OK : SEND_STATUS.UNKNOWN);
    recordSendStatus(phoneNumberId, status, status === SEND_STATUS.OK ? null : error.message);
  }
  return statuses.get(String(phoneNumberId));
}

export async function checkAllNumbers() {
  if (!config.whatsapp.enabled) return [];
  for (const phoneNumberId of config.whatsapp.numberBrands.keys()) {
    await checkNumber(phoneNumberId).catch((error) =>
      logger.warn({ err: error, phoneNumberId }, 'WhatsApp send check failed'),
    );
  }
  return sendStatusList();
}

/** For WhatsApp → AI assistant: every number, its brand and whether the CRM can send from it. */
export function sendStatusList() {
  return [...config.whatsapp.numberBrands].map(([phoneNumberId, brand]) => {
    const entry = statuses.get(phoneNumberId);
    return {
      phoneNumberId,
      brand,
      status: entry?.status ?? SEND_STATUS.UNKNOWN,
      checkedAt: entry?.checkedAt ?? null,
      detail: entry?.detail ?? null,
    };
  });
}

let timer = null;
export function startSendChecks() {
  if (config.isTest || !config.whatsapp.enabled) return;
  const run = () =>
    checkAllNumbers().catch((error) => logger.warn({ err: error }, 'WhatsApp send checks failed'));
  run();
  timer = setInterval(run, CHECK_EVERY_MS);
  timer.unref?.();
}
export function stopSendChecks() {
  clearInterval(timer);
  timer = null;
}

/** Tests: start from a clean slate. */
export function resetSendStatuses() {
  statuses.clear();
}
