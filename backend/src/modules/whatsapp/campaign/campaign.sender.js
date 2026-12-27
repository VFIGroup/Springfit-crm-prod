/**
 * Sends one campaign recipient's template (called by campaign.engine.js only).
 *
 * Every send goes through the same gate as staff sends (sendingContext: the brand's own
 * credentials and Messaging account, the switch, the number's status). The Messaging account
 * must also be the one the campaign was launched on, so a campaign never bills another account.
 *
 * What a failure means for this recipient:
 *   sent     Meta returned a message id
 *   retry    a confirmed transient refusal (rate limit, "service unavailable"): Meta did not take
 *            it, so it is safe to try again later
 *   unknown  no answer (timeout, connection lost, a bare 5xx): it may have been sent, so it is
 *            NEVER retried; a status webhook carrying its callback id reconciles it
 *   failed   any other refusal (never retried)
 * and for the campaign (`stop`): pause on a refused/blocked number or a template problem.
 */
import { logger } from '#config/logger.js';
import { MetaGraphError } from '#modules/integration/meta/meta.graph.js';
import { decryptField, encryptField } from '#utils/field-encryption.js';
import { isRate, priceRecord } from '../pricing/pricing.service.js';
import { classifyFailure, recordSendAccepted, recordSendFailure, sendingContext } from '../send-status.js';
import * as graph from '../whatsapp.graph.js';
import { templateMediaFor, whatsappMediaIdFor } from '../template-media.js';
import { chatIsReadOnly, recordCampaignMessage } from '../whatsapp.service.js';
import { RECIPIENT_STATUSES as R } from './campaign.model.js';
import { componentsFor, needsHeaderMedia, renderText } from './campaign.variables.js';

/** Meta echoes this back on every status webhook of the message (biz_opaque_callback_data). */
export const callbackFor = (campaignId, recipientId) => `vfi-campaign:${campaignId}:${recipientId}`;
export function parseCallback(value) {
  const match = /^vfi-campaign:([a-f\d]{24}):([a-f\d]{24})$/i.exec(String(value ?? ''));
  return match ? { campaignId: match[1], recipientId: match[2] } : null;
}

// Refusals Meta documents as "try again later" (the message was not accepted).
const TRANSIENT_CODES = new Set([2, 131016]);
const PAIR_RATE_LIMIT = 131056;
/** "The recipient has chosen to stop marketing messages". */
export const MARKETING_STOPPED = 131050;

function outcomeOf(error, kind) {
  if (kind === 'network') return 'unknown';
  if (kind === 'rate_limit' || TRANSIENT_CODES.has(Number(error.code))) return 'retry';
  // An error page without one of Meta's codes: we can't tell whether it went.
  if (error instanceof MetaGraphError && error.status >= 500 && !error.code) return 'unknown';
  return 'failed';
}

function stopFor(kind, error) {
  if (kind === 'authorization' || kind === 'account' || kind === 'payment') {
    return {
      reason: 'sending_blocked',
      message: `WhatsApp refused to send from this number (Meta error ${error.code ?? '?'}${error.subcode ? `/${error.subcode}` : ''}). Check the Sending tab, then resume.`,
    };
  }
  if (kind === 'template') {
    return {
      reason: 'template_problem',
      message: `WhatsApp refused the template (Meta error ${error.code ?? '?'}). Check the template, then resume.`,
    };
  }
  return null;
}

const errorRecord = (error, kind) => {
  const diagnostics = error instanceof MetaGraphError ? error.diagnostics() : {};
  return {
    code: diagnostics.code ?? null,
    subcode: diagnostics.subcode ?? null,
    kind,
    title:
      kind === 'network'
        ? 'No answer from WhatsApp: it may or may not have been sent'
        : String(diagnostics.title ?? diagnostics.message ?? error.message ?? 'Not sent').slice(0, 300),
    fbtraceId: diagnostics.fbtraceId ?? null,
  };
};

/**
 * The header file as a WhatsApp media id for the campaign's number (uploaded once, then reused):
 * { media } or, when there is no usable file, { stop }.
 */
export async function headerMediaFor(campaign) {
  if (!needsHeaderMedia(campaign.template) || campaign.dryRun) return { media: null };
  try {
    const file = await templateMediaFor(campaign.headerMedia?.mediaId, campaign.brand);
    const context = await sendingContext(campaign.sending.phoneNumberId, 'template');
    const waMediaId = await whatsappMediaIdFor(file, context);
    return {
      media: {
        waMediaId,
        filename: file.filename,
        key: file.key,
        mimeType: file.mimeType,
        size: file.size,
      },
    };
  } catch (error) {
    logger.warn({ err: error, campaignId: String(campaign._id) }, 'Campaign header file not ready');
    return {
      stop: {
        reason: 'media_problem',
        message: `The header file could not be given to WhatsApp (${String(error.message).slice(0, 200)}). Nothing more was sent. Check the file, then resume.`,
      },
    };
  }
}

/** The price kept on the chat message: this recipient's rate and where it came from. */
function priceOf(campaign, recipient) {
  const kept = campaign.cost?.rates?.find((row) => row.market === recipient.market);
  const rate = recipient.rate ?? (campaign.cost?.rates ? null : campaign.cost?.rate);
  return priceRecord({
    amount: isRate(rate) ? rate : null,
    rate: isRate(rate) ? rate : null,
    source: isRate(rate) ? (kept?.source ?? campaign.cost?.rateSource ?? null) : null,
    market: recipient.market ?? null,
  });
}

/**
 * @param {object} campaign
 * @param {object} recipient
 * @param {{ phone: string, media: object|null }} to  the number (E.164) and headerMediaFor()'s file
 * @returns {Promise<{ outcome, waMessageId?, error?, stop?, retryAfterMs?, slowDown?, marketingStopped? }>}
 *   `stop` before anything reached Meta (blocked gate) leaves the recipient untouched.
 */
export async function sendToRecipient(campaign, recipient, { phone, media = null }) {
  const values = JSON.parse(decryptField(recipient.valuesEnc));
  const text = renderText(campaign.template, values);

  if (campaign.dryRun) {
    // Nothing leaves the CRM: a made-up id, no chat message, no number status change.
    return { outcome: 'sent', waMessageId: `dryrun.${recipient._id}`, text };
  }

  if (await chatIsReadOnly(campaign.sending.phoneNumberId, recipient.phoneHash)) {
    return { outcome: 'skipped', skipReason: 'read_only_chat' };
  }

  let context;
  try {
    context = await sendingContext(campaign.sending.phoneNumberId, 'template');
  } catch (error) {
    return {
      outcome: 'not_attempted',
      stop: {
        reason: 'sending_blocked',
        message: error.message ?? 'Sending is not allowed from this number.',
      },
    };
  }
  if (!context.messagingAccountId || context.messagingAccountId !== campaign.sending.messagingAccountId) {
    return {
      outcome: 'not_attempted',
      stop: {
        reason: 'profile_changed',
        message: 'The brand’s Messaging account is not the one this campaign was launched on.',
      },
    };
  }

  const components = componentsFor(campaign.template, values, media);
  const payload = {
    type: 'template',
    template: {
      name: campaign.template.name,
      language: { code: campaign.template.language },
      ...(components.length && { components }),
    },
    biz_opaque_callback_data: callbackFor(campaign._id, recipient._id),
  };

  let waMessageId;
  try {
    waMessageId = await graph.sendMessage(context, phone, payload);
  } catch (error) {
    const kind = await recordSendFailure(context, 'template', error).catch((failure) => {
      logger.error({ err: failure }, 'Could not record the campaign send failure');
      return classifyFailure(error);
    });
    const outcome = outcomeOf(error, kind);
    const code = Number(error.code);
    return {
      outcome,
      error: errorRecord(error, kind),
      stop: stopFor(kind, error),
      slowDown: kind === 'rate_limit',
      retryAfterMs: code === PAIR_RATE_LIMIT ? 10 * 60_000 : 30_000,
      // They turned marketing messages off in WhatsApp: an opt-out (the Audience module keeps it).
      marketingStopped: code === MARKETING_STOPPED,
    };
  }

  await recordSendAccepted(context, 'template').catch((failure) =>
    logger.error({ err: failure }, 'Could not record the campaign send'),
  );
  // On the customer's chat (without moving it up the inbox). A failure here never undoes the send.
  await recordCampaignMessage({
    phoneNumberId: context.phoneNumberId,
    brand: campaign.brand,
    phoneHash: recipient.phoneHash,
    phoneEnc: encryptField(phone),
    leadId: recipient.lead,
    waMessageId,
    text,
    template: {
      name: campaign.template.name,
      language: campaign.template.language,
      metaId: campaign.template.metaId,
      category: campaign.template.category,
      ...priceOf(campaign, recipient),
    },
    media,
    messagingAccountId: context.messagingAccountId,
    campaignId: campaign._id,
  }).catch((failure) => logger.error({ err: failure }, 'Could not keep the campaign message on the chat'));
  return { outcome: R.SENT, waMessageId, text };
}
