/**
 * The Template service: preparing and sending one approved WhatsApp template to one lead.
 * Used by the chat's "Send a template", and the documented entry point for Campaigns and
 * Automations (docs/whatsapp-templates.md, "Template service").
 *
 * Every send:
 * - uses only the lead's brand's own templates, from the account that brand sends templates from
 *   (another brand's template, or an old account's, is never found);
 * - fills the blanks from CRM records (the template's mapping, else a guess) unless the sender
 *   gave a value, and checks Meta's rules before anything goes to Meta;
 * - needs the sender to confirm the lead and the brand they saw;
 * - goes through the same gates and billing as every chat message (whatsapp.service.js deliver:
 *   the brand's switch, independent lock, payment restriction, the Messaging account it is billed
 *   on), so nothing here can send what a reply couldn't;
 * - is sent once: no retries, and a send key (optional) is claimed before Meta is called, so the
 *   same key never sends twice.
 */
import { LEAD_BRANDS } from '#constants/leads.js';
import { marketingBlock } from '#modules/audience/consent.service.js';
import { findLeadInScope } from '#modules/lead/lead.access.js';
import { ApiError } from '#utils/api-error.js';
import { loadSettings } from './campaign/campaign.settings.js';
import { estimateMessage, marketOfContact, priceRecord } from './pricing/pricing.service.js';
import { sendingBlock, sendingContext } from './send-status.js';
import { profileFor } from './sending-profile.js';
import {
  analyzeTemplate,
  buildComponents,
  checkValues,
  previewText,
  renderPreview,
} from './template-compat.js';
import { resolveSlots, sourceValues } from './template-fields.js';
import { refreshBrandTemplates } from './template-library.js';
import { templateMediaFor, whatsappMediaIdFor } from './template-media.js';
import { WhatsAppTemplate, WhatsAppTemplateSendKey, WhatsAppTemplateSync } from './template.model.js';
import {
  deliverMessage,
  isWindowOpen,
  sendTarget,
  targetForLead,
  templateSourceFor,
  templateSourceForBrand,
} from './whatsapp.service.js';

export const SEND_ORIGINS = Object.freeze(['chat', 'campaign', 'automation']);
const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const isObjectId = (value) => /^[a-f\d]{24}$/i.test(String(value ?? ''));

/** The account this chat's number sends templates from (never another brand's). */
async function templateAccountFor(target) {
  const source = await templateSourceFor(target.phoneNumberId);
  if (!source?.accountId) {
    throw ApiError.conflict(`${brandLabel(target.lead.brand)} has no template account to send from.`, {
      code: 'WHATSAPP_TEMPLATE_ACCOUNT',
    });
  }
  return String(source.accountId);
}

/** The brand's library row for `template` ({ id } or { name, language }), or 404. */
async function templateRow(target, template) {
  const accountId = await templateAccountFor(target);
  const brand = target.lead.brand;
  const filter = { brand, accountId };
  if (isObjectId(template?.id)) filter._id = template.id;
  else if (template?.name && template?.language)
    Object.assign(filter, { name: String(template.name), language: String(template.language) });
  else throw ApiError.badRequest('Choose a template.', { code: 'WHATSAPP_TEMPLATE' });
  const row = await WhatsAppTemplate.findOne(filter).lean();
  if (!row) {
    throw ApiError.notFound(`That template isn’t one of ${brandLabel(brand)}’s templates.`, {
      code: 'WHATSAPP_TEMPLATE',
    });
  }
  return row;
}

const recipientOf = (target) => ({
  leadId: String(target.lead._id),
  name: target.lead.name,
  phoneMasked: target.lead.phoneMasked,
  brand: target.lead.brand,
  brandLabel: brandLabel(target.lead.brand),
  sendingNumberEnding: String(target.phoneNumberId).slice(-4),
  messagingAccountId: profileFor(target.lead.brand)?.messagingAccountId ?? null,
});

const templateSummary = (row) => ({
  id: String(row._id),
  metaId: row.metaId,
  name: row.name,
  language: row.language,
  category: row.category,
  status: row.status,
  quality: row.quality,
});

/** The brand's templates for a lead's chat: approved ones, each with whether the CRM can send it. */
async function listFor(target) {
  const brand = target.lead.brand;
  const accountId = await templateAccountFor(target);
  // Never read yet (new brand, new server): read once now.
  if (!(await WhatsAppTemplateSync.exists({ brand, accountId }))) await refreshBrandTemplates(brand);
  const rows = await WhatsAppTemplate.find({ brand, accountId, status: 'APPROVED' })
    .sort({ name: 1, language: 1 })
    .lean();
  return {
    brand,
    brandLabel: brandLabel(brand),
    windowOpen: isWindowOpen(target.conversation),
    templates: rows.map((row) => {
      const analysis = analyzeTemplate(row);
      return {
        ...templateSummary(row),
        body: row.body,
        sendable: analysis.sendable,
        problems: analysis.problems.map((problem) => problem.message),
        media: analysis.media?.format ?? null,
        slots: analysis.slots.length,
        buttons: analysis.buttons.map((button) => ({ type: button.type, text: button.text })),
      };
    }),
  };
}

/** Everything about sending this template to this lead, without sending it. */
async function prepareFor(target, actor, { template, values = {}, mediaId = null } = {}) {
  const { lead } = target;
  const row = await templateRow(target, template);
  const analysis = analyzeTemplate(row);
  const problems = [];
  if (row.status !== 'APPROVED') {
    problems.push({
      slot: null,
      code: 'not_approved',
      message: `Meta hasn’t approved this template (it is ${row.status.toLowerCase()}).`,
    });
  }
  for (const problem of analysis.problems)
    problems.push({ slot: null, code: 'unsupported', message: problem.message });

  const media = analysis.media && mediaId ? await templateMediaFor(mediaId, lead.brand) : null;
  const sources = await sourceValues(lead, actor);
  const slots = resolveSlots(analysis, {
    brand: lead.brand,
    mapping: row.variableMap ?? {},
    sources,
    overrides: values,
  });
  const filled = Object.fromEntries(slots.map((slot) => [slot.slot, slot.value]));
  problems.push(...checkValues(analysis, filled, media && { mimeType: media.mimeType, size: media.size }));

  // Marketing only goes to people who agreed to it (valid opt-in), never to someone who opted out
  // or is on the do-not-contact list. Utility and authentication templates are not marketing.
  if (row.category === 'MARKETING') {
    const blocked = await marketingBlock({ brand: lead.brand, phoneHash: lead.phoneHash });
    if (blocked) {
      problems.push({
        slot: null,
        code: { no_consent: 'no_consent', not_whatsapp: 'blocked' }[blocked.reason] ?? 'opted_out',
        message: blocked.message,
      });
    }
  }
  const block = await sendingBlock(target.phoneNumberId, 'template');
  if (block) problems.push({ slot: null, code: 'blocked', message: block.message });
  const windowOpen = isWindowOpen(target.conversation);
  return {
    row,
    analysis,
    media,
    values: filled,
    public: {
      template: templateSummary(row),
      recipient: recipientOf(target),
      slots,
      media: analysis.media
        ? {
            format: analysis.media.format,
            types: analysis.media.types,
            maxBytes: analysis.media.maxBytes,
            chosen: media
              ? {
                  id: String(media._id),
                  filename: media.filename,
                  mimeType: media.mimeType,
                  size: media.size,
                }
              : null,
          }
        : null,
      preview: renderPreview(analysis, filled),
      problems,
      canSend: problems.length === 0,
      windowOpen,
      estimate: estimateMessage(
        { category: row.category, market: marketOfContact(lead) },
        await loadSettings(),
      ),
    },
  };
}

/** Claims a send key, or returns what an earlier send with it did. */
async function claimSendKey(sendKey) {
  try {
    await WhatsAppTemplateSendKey.create({ key: sendKey, at: new Date() });
    return null;
  } catch (error) {
    if (error.code !== 11000) throw error;
    const earlier = await WhatsAppTemplateSendKey.findOne({ key: sendKey }).lean();
    return earlier ?? { state: 'sending' };
  }
}

async function sendFor(target, actor, input = {}) {
  const origin = SEND_ORIGINS.includes(input.origin) ? input.origin : 'chat';
  const sendKey = input.sendKey ? String(input.sendKey).slice(0, 120) : null;
  // The lead and brand the sender confirmed must be this lead's (a dialog left open while the
  // lead moved brand, or a campaign aimed at another brand, never sends).
  if (
    String(input.confirm?.leadId ?? '') !== String(target.lead._id) ||
    String(input.confirm?.brand ?? '') !== target.lead.brand
  ) {
    throw ApiError.conflict('Confirm the recipient and the brand before sending.', {
      code: 'WHATSAPP_CONFIRM',
    });
  }
  if (sendKey) {
    const earlier = await claimSendKey(sendKey);
    if (earlier)
      return {
        duplicate: true,
        state: earlier.state,
        messageId: earlier.message ? String(earlier.message) : null,
      };
  }
  const release = () =>
    sendKey ? WhatsAppTemplateSendKey.deleteOne({ key: sendKey, state: 'sending' }) : null;

  let prepared;
  let context;
  let waMediaId = null;
  try {
    prepared = await prepareFor(target, actor, input);
    if (!prepared.public.canSend) {
      const optedOut = prepared.public.problems.find((problem) => problem.code === 'opted_out');
      if (optedOut) throw ApiError.conflict(optedOut.message, { code: 'WHATSAPP_OPTED_OUT' });
      const noConsent = prepared.public.problems.find((problem) => problem.code === 'no_consent');
      if (noConsent) throw ApiError.conflict(noConsent.message, { code: 'WHATSAPP_NO_MARKETING_CONSENT' });
      const blocked = prepared.public.problems.find((problem) => problem.code === 'blocked');
      throw blocked
        ? ApiError.conflict(blocked.message, { code: 'WHATSAPP_SEND_BLOCKED' })
        : ApiError.badRequest('This template can’t be sent yet.', {
            code: 'WHATSAPP_TEMPLATE_INVALID',
            details: prepared.public.problems.map((problem) => ({
              field: problem.slot ?? 'template',
              message: problem.message,
            })),
          });
    }
    // The same gate as every send; nothing (not even the header file) goes to Meta if it says no.
    context = await sendingContext(target.phoneNumberId, 'template');
    if (prepared.media) {
      try {
        waMediaId = await whatsappMediaIdFor(prepared.media, context);
      } catch (error) {
        throw new ApiError(502, 'WhatsApp didn’t take the header file, so nothing was sent.', {
          code: 'WHATSAPP_MEDIA_UPLOAD',
          details: { metaCode: error.code ?? null },
        });
      }
    }
  } catch (error) {
    await release();
    throw error;
  }

  const { row, analysis, media, values } = prepared;
  const components = buildComponents(analysis, values, waMediaId && { waMediaId, filename: media.filename });
  try {
    const message = await deliverMessage(actor, target, {
      context,
      type: 'template',
      content: {
        text: previewText(prepared.public.preview),
        ...(media && { filename: media.filename }),
      },
      media: media
        ? { waMediaId, key: media.key, mimeType: media.mimeType, size: media.size, problem: null }
        : null,
      template: {
        name: row.name,
        language: row.language,
        metaId: row.metaId,
        category: row.category,
        origin,
        campaignId: input.campaignId ? String(input.campaignId).slice(0, 64) : null,
        automationId: input.automationId ? String(input.automationId).slice(0, 64) : null,
        ...priceRecord(prepared.public.estimate),
      },
      payload: {
        type: 'template',
        template: {
          name: row.name,
          language: { code: row.language },
          ...(components.length && { components }),
        },
      },
      sendKey,
    });
    if (sendKey)
      await WhatsAppTemplateSendKey.updateOne(
        { key: sendKey },
        { $set: { state: 'sent', message: message.id } },
      );
    return { duplicate: false, message };
  } catch (error) {
    // Meta was called (or may have been): the key stays used, so it is never sent again.
    if (sendKey) {
      await WhatsAppTemplateSendKey.updateOne(
        { key: sendKey },
        { $set: { state: 'failed', message: error.send?.failedMessageId ?? null } },
      );
    }
    throw error;
  }
}

// ---- For people (chat): the lead must be in their scope. ----

/** Approved templates of the lead's brand, with whether each can be sent from the CRM. */
export async function templatesForLead(actor, leadId) {
  return listFor(await sendTarget(actor, leadId));
}

/** What sending would do: filled values, preview, problems, recipient, estimate. Sends nothing. */
export async function prepareTemplateSend(actor, leadId, input) {
  return (await prepareFor(await sendTarget(actor, leadId), actor, input)).public;
}

/** Sends it (once). Returns { duplicate, message } (or { duplicate: true, state, messageId }). */
export async function sendTemplateMessage(actor, leadId, input) {
  return sendFor(await sendTarget(actor, leadId), actor, input);
}

// ---- For server code (Campaigns, Automations) that already decided who gets the message. ----

/**
 * The same, for a lead the caller already holds and may message (its own audience rules). `actor`
 * is the person the send is made for (campaign owner), or null for an automation.
 */
export async function prepareTemplateForLead(lead, input, { actor = null } = {}) {
  return (await prepareFor(await targetForLead(lead), actor, input)).public;
}

export async function sendTemplateToLead(lead, input, { actor = null } = {}) {
  return sendFor(await targetForLead(lead), actor, input);
}

/** A brand's approved templates the CRM can send (for building campaigns). */
export async function sendableTemplates(brand) {
  const source = await templateSourceForBrand(brand).catch(() => null);
  if (!source?.accountId) return [];
  const rows = await WhatsAppTemplate.find({
    brand,
    accountId: String(source.accountId),
    status: 'APPROVED',
    crmSendable: true,
  })
    .sort({ name: 1, language: 1 })
    .lean();
  return rows.map((row) => {
    const analysis = analyzeTemplate(row);
    return {
      ...templateSummary(row),
      media: analysis.media?.format ?? null,
      slots: analysis.slots.map(({ slot, label, kind, example }) => ({
        slot,
        label,
        kind,
        example,
        mappedTo: row.variableMap?.[slot] ?? null,
      })),
    };
  });
}

/** For lead-scoped callers that hold a lead id only. */
export const leadForSend = (actor, leadId) => findLeadInScope(actor, leadId);
