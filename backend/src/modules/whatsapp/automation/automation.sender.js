/**
 * Preparing and sending one automation message (called by automation.runner.js, and by the
 * preview with `deliver` never called).
 *
 * Built from the same pieces as the Template service (template-send.js): the brand's template
 * library row and its own template account, template-compat.js to check values and build Meta's
 * components, template-fields.js mappings, the shared prices (pricing.service.js). It sends like campaigns
 * do (campaign.sender.js) rather than through sendTemplateToLead, because:
 *   - order messages go to Shopify customers who often have no lead;
 *   - it must not move chats up the inbox (recordAutomationMessage);
 *   - an unanswered send must be reconcilable by its callback id, never retried.
 * Every send still goes through sendingContext (the brand's switch, number status, independent
 * lock, payment restriction, its own credentials and Messaging account). Automations only ever
 * use a brand's independent profile; a legacy (partner/Kaleyra-billed) brand is refused, and the
 * Messaging account must match the brand's independent lock.
 */
import { logger } from '#config/logger.js';
import { handleMarketingRefusal } from '#modules/audience/marketing-consent.js';
import { MetaGraphError } from '#modules/integration/meta/meta.graph.js';
import { linkEnding } from '#modules/integration/storefront/storefront.links.js';
import { decryptField } from '#utils/field-encryption.js';
import { loadSettings } from '../campaign/campaign.settings.js';
import { estimateMessage, marketOfContact, priceRecord } from '../pricing/pricing.service.js';
import { classifyFailure, recordSendAccepted, recordSendFailure, sendingContext } from '../send-status.js';
import { WhatsAppBrandSending } from '../send-status.model.js';
import { profileFor, SENDING_MODES } from '../sending-profile.js';
import {
  analyzeTemplate,
  buildComponents,
  checkValues,
  previewText,
  renderPreview,
} from '../template-compat.js';
import { resolveSlots } from '../template-fields.js';
import { templateMediaFor, whatsappMediaIdFor } from '../template-media.js';
import { WhatsAppTemplate } from '../template.model.js';
import * as graph from '../whatsapp.graph.js';
import { chatIsReadOnly, recordAutomationMessage, templateSourceForBrand } from '../whatsapp.service.js';
import { eligibility, marketingSkip, noRecipientReason, templateSources } from './automation.context.js';
import { canSuggest, isSuggestion, suggestFor, suggestionValues } from './automation.suggest.js';
import { triggerInfo } from './automation.triggers.js';

/** Meta echoes this back on every status webhook of the message (biz_opaque_callback_data). */
export const callbackFor = (sendId) => `vfi-automation:${sendId}`;
export function parseCallback(value) {
  const match = /^vfi-automation:([a-f\d]{24})$/i.exec(String(value ?? ''));
  return match ? match[1] : null;
}

// Refusals Meta documents as "try again later" (the message was not accepted).
const TRANSIENT_CODES = new Set([2, 131016]);
const PAIR_RATE_LIMIT = 131056;
// Fields holding a whole link: a button only takes the part after its own address.
const LINK_SOURCES = ['shop.link', 'suggest.link'];

function outcomeOf(error, kind) {
  if (kind === 'network') return 'unconfirmed';
  if (kind === 'rate_limit' || TRANSIENT_CODES.has(Number(error.code))) return 'retry';
  // An error page without one of Meta's codes: we can't tell whether it went.
  if (error instanceof MetaGraphError && error.status >= 500 && !error.code) return 'unconfirmed';
  return 'failed';
}

const errorRecord = (error, kind) => {
  const diagnostics = error instanceof MetaGraphError ? error.diagnostics() : {};
  return {
    code: Number.isFinite(Number(diagnostics.code)) ? Number(diagnostics.code) : null,
    subcode: Number.isFinite(Number(diagnostics.subcode)) ? Number(diagnostics.subcode) : null,
    kind,
    title:
      kind === 'network'
        ? 'No answer from WhatsApp: it may or may not have been sent'
        : String(diagnostics.title ?? diagnostics.message ?? error.message ?? 'Not sent').slice(0, 300),
  };
};

/**
 * The brand's independent profile, or why automations can't use it. Never legacy: a brand billed
 * through a partner (Kaleyra) can't send automations, and nothing falls back to another profile.
 */
export async function automationProfile(brand) {
  const profile = profileFor(brand);
  if (!profile || profile.mode !== SENDING_MODES.INDEPENDENT || !profile.valid) {
    return { problem: 'not_independent' };
  }
  if (!profile.phoneNumberId || !profile.messagingAccountId) return { problem: 'not_independent' };
  // The independent lock (send-status.js): once a brand has sent on its own Messaging account, a
  // different account is never used without a Developer releasing the lock.
  const lock = await WhatsAppBrandSending.findOne({ brand }).select('independentLock').lean();
  if (
    lock?.independentLock?.messagingAccountId &&
    lock.independentLock.messagingAccountId !== profile.messagingAccountId
  ) {
    return { problem: 'not_independent' };
  }
  return { profile };
}

/** The send step's template, if this brand may still send it: { row, analysis } or { problem }. */
export async function templateFor(brand, step) {
  if (!step?.send?.templateId) return { problem: 'template_unavailable', message: 'No template chosen.' };
  const source = await templateSourceForBrand(brand).catch(() => null);
  if (!source?.accountId)
    return { problem: 'template_unavailable', message: 'The brand has no template account.' };
  const row = await WhatsAppTemplate.findOne({
    _id: step.send.templateId,
    brand,
    accountId: String(source.accountId),
  }).lean();
  if (!row)
    return { problem: 'template_unavailable', message: 'The template is no longer in the brand’s library.' };
  if (row.status !== 'APPROVED') {
    return {
      problem: 'template_unavailable',
      message: `Meta hasn’t approved the template (it is ${String(row.status).toLowerCase()}).`,
    };
  }
  const analysis = analyzeTemplate(row);
  if (!analysis.sendable) {
    return {
      problem: 'template_unavailable',
      message: analysis.problems[0]?.message ?? 'The CRM can’t send this template.',
    };
  }
  return { row, analysis };
}

/**
 * Everything about sending this step to this person, without sending:
 * { skip?, stop?, message?, template, category, values, preview, text, media, estimate, recipient }.
 * `skip`: the person doesn't get it (consent, missing value…). `stop`: the automation itself can't
 * go on (template withdrawn, wrong category): the runner pauses it.
 */
export async function prepareSend({ automation, step, subject, recipient }) {
  const found = await templateFor(automation.brand, step);
  if (found.problem) return { skip: found.problem, stop: found.problem, message: found.message };
  const { row, analysis } = found;
  const category = String(row.category ?? '').toUpperCase();
  const template = { id: String(row._id), name: row.name, language: row.language, category };
  if (!triggerInfo(automation.trigger.type)?.categories.includes(category)) {
    return {
      skip: 'category_not_allowed',
      stop: 'category_not_allowed',
      template,
      message: `${category.toLowerCase()} templates aren’t allowed for this trigger.`,
    };
  }
  if (!recipient) return { skip: noRecipientReason(subject), template };

  const blocked = await eligibility({ brand: automation.brand, phoneHash: recipient.phoneHash, category });
  const sources = await templateSources(subject);
  const mapping = { ...(row.variableMap ?? {}) };
  const overrides = {};
  for (const [slot, value] of Object.entries(step.send.mapping ?? {})) {
    if (value.source) mapping[slot] = value.source;
    if (value.text) overrides[slot] = value.text;
  }
  if (subject.kind === 'shopping') {
    // A link button nobody mapped leads back to what they left.
    for (const slot of analysis.slots)
      if (slot.kind === 'url' && !mapping[slot.slot] && !overrides[slot.slot])
        mapping[slot.slot] = 'shop.link';
  }
  // A suggestion: worked out only when the message has a blank for it.
  let offer;
  if (canSuggest(automation) && analysis.slots.some((slot) => isSuggestion(mapping[slot.slot]))) {
    offer = await suggestFor(subject);
    Object.assign(sources, suggestionValues(offer));
  }
  const slots = resolveSlots(analysis, { brand: automation.brand, mapping, sources, overrides });
  const values = Object.fromEntries(
    slots.map((slot) => {
      const fallback = step.send.mapping?.[slot.slot]?.fallback;
      return [slot.slot, slot.value || fallback || ''];
    }),
  );

  // Meta only takes the ending of a button's link: the link has to be on the button's own address.
  let linkProblem = null;
  for (const slot of slots.filter((item) => item.kind === 'url' && LINK_SOURCES.includes(item.source))) {
    if (slot.overridden) continue;
    const link = sources[slot.source];
    values[slot.slot] = linkEnding(slot.base, link) ?? '';
    if (!values[slot.slot]) {
      linkProblem = link
        ? `The button opens ${slot.base}…, which is not where the link leads. Use a template whose button starts with the brand’s website.`
        : 'There is no working link for the button.';
    }
  }

  let media = null;
  if (analysis.media) {
    media = step.send.mediaId
      ? await templateMediaFor(step.send.mediaId, automation.brand).catch(() => null)
      : null;
    if (!media) {
      return {
        skip: 'template_unavailable',
        stop: 'template_unavailable',
        template,
        message: 'The template needs a header file and none is set.',
      };
    }
  }
  const problems = checkValues(analysis, values, media && { mimeType: media.mimeType, size: media.size });
  const preview = renderPreview(analysis, values);
  const text = previewText(preview);

  const price = priceRecord(
    estimateMessage({ category, market: marketOfContact(recipient) }, await loadSettings()),
  );

  const base = {
    template,
    category,
    values,
    preview,
    text,
    media,
    analysis,
    row,
    estimate: price.estimate,
    price,
    recipient,
    slots,
  };
  if (blocked) return { ...base, skip: blocked };
  if (offer === null) return { ...base, skip: 'nothing_to_suggest' };
  if (problems.length) return { ...base, skip: 'missing_value', message: linkProblem ?? problems[0].message };
  return base;
}

/**
 * Sends a prepared message. `sendId` is the claimed WhatsAppAutomationSend (its callback id).
 * @returns {{ outcome: 'sent'|'dry_run'|'skipped'|'failed'|'unconfirmed'|'retry'|'not_attempted',
 *   waMessageId?, error?, stop?, skipReason?, retryAfterMs?, phoneNumberId?, messagingAccountId? }}
 * 'not_attempted' (with `stop`): nothing reached Meta (sending gate said no).
 */
export async function deliverSend({ automation, run, prepared, sendId, dryRun }) {
  const { profile, problem } = await automationProfile(automation.brand);
  if (problem) return { outcome: 'not_attempted', stop: 'not_independent' };
  const phoneNumberId = String(profile.phoneNumberId);
  if (await chatIsReadOnly(phoneNumberId, prepared.recipient.phoneHash)) {
    return { outcome: 'skipped', skipReason: 'read_only_chat' };
  }
  // Consent again, in this job, just before the send (a STOP may have arrived since it was planned).
  if (prepared.category === 'MARKETING') {
    const blocked = await marketingSkip({ brand: automation.brand, phoneHash: prepared.recipient.phoneHash });
    if (blocked) return { outcome: 'skipped', skipReason: blocked };
  }
  if (dryRun) {
    // Nothing leaves the CRM: no Meta call, no chat message, no number status change.
    return { outcome: 'dry_run', phoneNumberId, messagingAccountId: profile.messagingAccountId };
  }

  let context;
  try {
    context = await sendingContext(phoneNumberId, 'template');
  } catch (error) {
    logger.info(
      { automationId: String(automation._id), reason: error.details?.reason },
      'Automation send blocked by the sending gate',
    );
    return { outcome: 'not_attempted', stop: 'sending_blocked' };
  }
  if (!context.messagingAccountId || context.messagingAccountId !== profile.messagingAccountId) {
    return { outcome: 'not_attempted', stop: 'not_independent' };
  }

  let waMedia = null;
  if (prepared.media) {
    try {
      waMedia = {
        waMediaId: await whatsappMediaIdFor(prepared.media, context),
        filename: prepared.media.filename,
      };
    } catch (error) {
      logger.warn(
        { err: error, automationId: String(automation._id) },
        'Automation header file not taken by WhatsApp',
      );
      return { outcome: 'not_attempted', stop: 'template_unavailable' };
    }
  }
  const components = buildComponents(prepared.analysis, prepared.values, waMedia);
  const payload = {
    type: 'template',
    template: {
      name: prepared.row.name,
      language: { code: prepared.row.language },
      ...(components.length && { components }),
    },
    biz_opaque_callback_data: callbackFor(sendId),
  };

  let waMessageId;
  const phone = decryptField(prepared.recipient.phoneEnc);
  try {
    waMessageId = await graph.sendMessage(context, phone, payload);
  } catch (error) {
    const kind = await recordSendFailure(context, 'template', error).catch((failure) => {
      logger.error({ err: failure }, 'Could not record the automation send failure');
      return classifyFailure(error);
    });
    const outcome = outcomeOf(error, kind);
    if (Number(error.code) === 131050) {
      // They stopped marketing messages in WhatsApp: an opt-out (kept by the Audience module).
      await handleMarketingRefusal({
        brand: automation.brand,
        phoneHash: prepared.recipient.phoneHash,
        code: error.code,
        ref: `automation:${automation._id}`,
      }).catch((failure) => logger.error({ err: failure }, 'Automation opt-out (refused send) not saved'));
    }
    let stop = null;
    if (['authorization', 'account', 'payment'].includes(kind)) stop = 'sending_blocked';
    else if (kind === 'template') stop = 'template_unavailable';
    return {
      outcome,
      error: errorRecord(error, kind),
      stop,
      retryAfterMs: Number(error.code) === PAIR_RATE_LIMIT ? 10 * 60_000 : 60_000,
      phoneNumberId,
      messagingAccountId: context.messagingAccountId,
    };
  }

  await recordSendAccepted(context, 'template').catch((failure) =>
    logger.error({ err: failure }, 'Could not record the automation send'),
  );
  await recordAutomationMessage({
    phoneNumberId,
    brand: automation.brand,
    phoneHash: prepared.recipient.phoneHash,
    phoneEnc: prepared.recipient.phoneEnc,
    leadId: prepared.recipient.leadId,
    waMessageId,
    text: prepared.text,
    template: {
      name: prepared.row.name,
      language: prepared.row.language,
      metaId: prepared.row.metaId,
      category: prepared.category,
      ...prepared.price,
    },
    media:
      waMedia && prepared.media
        ? {
            ...waMedia,
            key: prepared.media.key,
            mimeType: prepared.media.mimeType,
            size: prepared.media.size,
          }
        : null,
    messagingAccountId: context.messagingAccountId,
    automationId: automation._id,
  }).catch((failure) =>
    logger.error(
      { err: failure, runId: String(run._id) },
      'Could not keep the automation message on the chat',
    ),
  );
  return { outcome: 'sent', waMessageId, phoneNumberId, messagingAccountId: context.messagingAccountId };
}
