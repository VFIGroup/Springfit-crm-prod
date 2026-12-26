/**
 * Writing WhatsApp templates in the CRM and sending them to Meta for review (WhatsApp →
 * Templates → New template, Edit, Duplicate, Delete). docs/whatsapp-templates.md, "Editor".
 *
 * - A template is written as a draft (kept in the CRM, per brand) and checked against Meta's
 *   rules as it is typed. Nothing goes to Meta until someone presses Submit.
 * - Submit, edit and delete are one call each to the brand's own template account, with the
 *   brand's own credentials (the account the library reads and chats send from): never another
 *   brand's, never retried. The library is read again straight after, so the new status shows.
 * - Meta's limits are checked before calling: 100 new templates an hour per account; an approved
 *   template can be edited once a day and 10 times in 30 days; an approved template's category,
 *   and any template's name and language, can't change.
 * - Everything is recorded in the template's history and in Admin → Activity logs. No tokens or
 *   Meta answers are stored; Meta's refusal is kept as its code and words.
 */
import { config } from '#config/env.js';
import { LEAD_BRANDS } from '#constants/leads.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { ApiError } from '#utils/api-error.js';
import { WhatsAppBrandSending } from './send-status.model.js';
import { profileFor } from './sending-profile.js';
import { syncBrandTemplates } from './template-library.js';
import { sampleHandleFor, templateMediaFor } from './template-media.js';
import {
  TEMPLATE_CATEGORIES,
  WhatsAppTemplate,
  WhatsAppTemplateDraft,
  WhatsAppTemplateEvent,
} from './template.model.js';
import * as graph from './whatsapp.graph.js';
import { templateSourceForBrand } from './whatsapp.service.js';

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const isObjectId = (value) => /^[a-f\d]{24}$/i.test(String(value ?? ''));
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Meta's limits for templates (Cloud API, 2026). */
export const TEMPLATE_LIMITS = Object.freeze({
  name: 512,
  body: 1024,
  headerText: 60,
  footer: 60,
  buttons: 10,
  buttonText: 25,
  urlButtons: 2,
  phoneButtons: 1,
  copyCodeButtons: 1,
  coupon: 15,
  url: 2000,
  sample: 200,
  createPerHour: 100,
  editsPerDay: 1,
  editsPer30Days: 10,
  templatesUnverified: 250,
});

/** Languages Meta accepts for templates (the ones VFI's brands use first). */
export const TEMPLATE_LANGUAGES = Object.freeze([
  { code: 'en', label: 'English' },
  { code: 'en_US', label: 'English (US)' },
  { code: 'en_GB', label: 'English (UK)' },
  { code: 'hi', label: 'Hindi' },
  { code: 'bn', label: 'Bengali' },
  { code: 'gu', label: 'Gujarati' },
  { code: 'kn', label: 'Kannada' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'mr', label: 'Marathi' },
  { code: 'pa', label: 'Punjabi' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'ur', label: 'Urdu' },
  { code: 'ar', label: 'Arabic' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'es', label: 'Spanish' },
]);
const LANGUAGE_CODES = new Set(TEMPLATE_LANGUAGES.map((language) => language.code));

const PLACEHOLDER = /\{\{\s*([^{}\s]*)\s*\}\}/g;
const variablesIn = (text) => [...String(text ?? '').matchAll(PLACEHOLDER)].map((match) => match[1]);
const unique = (list) => [...new Set(list)];

// ---- Checking a draft against Meta's rules ----

function problem(field, message) {
  return { field, message };
}

function checkVariables(text, part, format, problems) {
  const keys = variablesIn(text);
  if (keys.length === 0) return [];
  if (format === 'NAMED') {
    for (const key of keys) {
      if (!/^[a-z][a-z0-9_]*$/.test(key)) {
        problems.push(
          problem(
            part,
            `{{${key}}}: named blanks use lowercase letters, numbers and _ (like {{first_name}}).`,
          ),
        );
      }
    }
  } else {
    const numbers = keys.map(Number);
    if (numbers.some((n) => !Number.isInteger(n) || n < 1)) {
      problems.push(problem(part, 'Numbered blanks are {{1}}, {{2}} … (or switch to named blanks).'));
    } else {
      const distinct = unique(numbers).sort((a, b) => a - b);
      if (distinct.some((n, index) => n !== index + 1)) {
        problems.push(
          problem(part, `Number the blanks in order without gaps: {{1}} to {{${distinct.length}}}.`),
        );
      }
    }
  }
  return unique(keys);
}

/**
 * Meta's rules for a draft: { problems: [{ field, message }], warnings: [string] }. Problems stop
 * a submit; warnings don't.
 */
export function validateDraft(draft, { original = null } = {}) {
  const problems = [];
  const warnings = [];
  const format = draft.parameterFormat === 'NAMED' ? 'NAMED' : 'POSITIONAL';
  const samples = draft.samples ?? {};

  if (!draft.name) problems.push(problem('name', 'Give the template a name.'));
  else if (!/^[a-z0-9_]+$/.test(draft.name))
    problems.push(problem('name', 'Names use lowercase letters, numbers and _ only (like order_update).'));
  else if (draft.name.length > TEMPLATE_LIMITS.name) problems.push(problem('name', 'The name is too long.'));
  if (!LANGUAGE_CODES.has(draft.language)) problems.push(problem('language', 'Choose a language.'));
  if (!TEMPLATE_CATEGORIES.includes(draft.category)) problems.push(problem('category', 'Choose a category.'));

  if (original) {
    if (draft.name !== original.name || draft.language !== original.language) {
      problems.push(problem('name', 'An existing template keeps its name and language.'));
    }
    if (original.status === 'APPROVED' && draft.category !== original.category) {
      problems.push(problem('category', 'An approved template keeps its category.'));
    }
  }

  if (draft.category === 'AUTHENTICATION') {
    // Meta writes the text of sign-in templates; only the options are ours.
    const minutes = draft.auth?.codeExpirationMinutes;
    if (
      minutes !== null &&
      minutes !== undefined &&
      (!Number.isInteger(minutes) || minutes < 1 || minutes > 90)
    ) {
      problems.push(problem('auth.codeExpirationMinutes', 'Codes expire after 1 to 90 minutes.'));
    }
    if ((draft.auth?.buttonText ?? '').length > TEMPLATE_LIMITS.buttonText) {
      problems.push(
        problem('auth.buttonText', `Button text is up to ${TEMPLATE_LIMITS.buttonText} characters.`),
      );
    }
    return { problems, warnings };
  }

  // Header
  const header = draft.header ?? { format: 'NONE' };
  let headerKeys = [];
  if (header.format === 'TEXT') {
    const text = header.text ?? '';
    if (!text.trim()) problems.push(problem('header.text', 'Type the header, or choose no header.'));
    if (text.length > TEMPLATE_LIMITS.headerText)
      problems.push(problem('header.text', `The header is up to ${TEMPLATE_LIMITS.headerText} characters.`));
    if (/[\n\r]/.test(text)) problems.push(problem('header.text', 'The header is one line.'));
    headerKeys = checkVariables(text, 'header.text', format, problems);
    if (variablesIn(text).length > 1) problems.push(problem('header.text', 'The header can have one blank.'));
  } else if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(header.format)) {
    if (!header.media) problems.push(problem('header.media', 'Choose a sample file for Meta’s review.'));
  }

  // Body
  const body = draft.body ?? '';
  if (!body.trim()) problems.push(problem('body', 'Type the message.'));
  if (body.length > TEMPLATE_LIMITS.body)
    problems.push(problem('body', `The message is up to ${TEMPLATE_LIMITS.body} characters.`));
  const bodyKeys = checkVariables(body, 'body', format, problems);
  if (bodyKeys.length > 0) {
    const trimmed = body.trim();
    if (/^\{\{[^{}]*\}\}/.test(trimmed) || /\{\{[^{}]*\}\}[.!?]?$/.test(trimmed)) {
      problems.push(problem('body', 'The message can’t start or end with a blank: add words around it.'));
    }
    if (/\}\}\s*\{\{/.test(body)) problems.push(problem('body', 'Put words between two blanks.'));
    const words = trimmed.replace(PLACEHOLDER, '').split(/\s+/).filter(Boolean).length;
    if (words < bodyKeys.length * 2 + 1) {
      warnings.push('Meta may reject a message with many blanks and few words: add more fixed text.');
    }
  }

  // Footer
  const footer = draft.footer ?? '';
  if (footer.length > TEMPLATE_LIMITS.footer)
    problems.push(problem('footer', `The footer is up to ${TEMPLATE_LIMITS.footer} characters.`));
  if (variablesIn(footer).length > 0) problems.push(problem('footer', 'The footer can’t have blanks.'));

  // Samples (Meta reviews the template with them)
  for (const [part, keys] of [
    ['header', headerKeys],
    ['body', bodyKeys],
  ]) {
    for (const key of keys) {
      const value = String(samples[`${part}:${key}`] ?? '').trim();
      if (!value) problems.push(problem(`samples.${part}:${key}`, `Give a sample for {{${key}}}.`));
      else if (value.length > TEMPLATE_LIMITS.sample)
        problems.push(problem(`samples.${part}:${key}`, 'Samples are short.'));
      else if (/[\n\t]|\s{5,}/.test(value))
        problems.push(problem(`samples.${part}:${key}`, 'Samples are one line.'));
    }
  }

  // Buttons
  const buttons = draft.buttons ?? [];
  if (buttons.length > TEMPLATE_LIMITS.buttons)
    problems.push(problem('buttons', `Up to ${TEMPLATE_LIMITS.buttons} buttons.`));
  const count = (type) => buttons.filter((button) => button.type === type).length;
  if (count('URL') > TEMPLATE_LIMITS.urlButtons)
    problems.push(problem('buttons', `Up to ${TEMPLATE_LIMITS.urlButtons} link buttons.`));
  if (count('PHONE_NUMBER') > TEMPLATE_LIMITS.phoneButtons)
    problems.push(problem('buttons', 'One call button.'));
  if (count('COPY_CODE') > TEMPLATE_LIMITS.copyCodeButtons)
    problems.push(problem('buttons', 'One copy-code button.'));
  if (count('COPY_CODE') > 0 && draft.category !== 'MARKETING')
    problems.push(problem('buttons', 'Copy-code (coupon) buttons are for marketing templates.'));
  // Quick replies sit together (all before or all after the other buttons).
  const kinds = buttons.map((button) => (button.type === 'QUICK_REPLY' ? 'q' : 'c')).join('');
  if (/q+c+q|c+q+c/.test(kinds))
    problems.push(problem('buttons', 'Keep quick replies together, before or after the other buttons.'));
  const texts = buttons.filter((button) => button.type !== 'COPY_CODE').map((button) => button.text?.trim());
  if (unique(texts).length !== texts.length)
    problems.push(problem('buttons', 'Each button needs its own text.'));
  buttons.forEach((button, index) => {
    const field = `buttons.${index}`;
    if (button.type !== 'COPY_CODE') {
      if (!button.text?.trim()) problems.push(problem(`${field}.text`, 'Type the button’s text.'));
      else if (button.text.length > TEMPLATE_LIMITS.buttonText)
        problems.push(
          problem(`${field}.text`, `Button text is up to ${TEMPLATE_LIMITS.buttonText} characters.`),
        );
    }
    if (button.type === 'URL') {
      const url = button.url ?? '';
      const dynamic = /\{\{/.test(url);
      if (!/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(url.replace(PLACEHOLDER, 'x')))
        problems.push(problem(`${field}.url`, 'Type a web address starting with https://.'));
      else if (url.length > TEMPLATE_LIMITS.url)
        problems.push(problem(`${field}.url`, 'The link is too long.'));
      if (dynamic) {
        if (!/^[^{}]+\{\{1\}\}$/.test(url))
          problems.push(
            problem(`${field}.url`, 'A link can end with {{1}} only (the part that changes per customer).'),
          );
        if (!button.example?.trim())
          problems.push(problem(`${field}.example`, 'Give a sample ending of the link.'));
      }
    }
    if (button.type === 'PHONE_NUMBER' && !/^\+[1-9]\d{6,19}$/.test(button.phone ?? ''))
      problems.push(problem(`${field}.phone`, 'Type the number with its country code, like +919876543210.'));
    if (button.type === 'COPY_CODE') {
      const code = button.example ?? '';
      if (!/^[A-Za-z0-9]{1,15}$/.test(code))
        problems.push(problem(`${field}.example`, 'A sample code of up to 15 letters and numbers.'));
    }
  });

  if (draft.category === 'UTILITY' && /\b(sale|offer|discount|% off|coupon|deal)\b/i.test(body)) {
    warnings.push('This reads like marketing: Meta may change a utility template with offers to marketing.');
  }
  return { problems, warnings };
}

// ---- The definition Meta receives ----

function sampleList(draft, part, keys) {
  return keys.map((key) => String(draft.samples?.[`${part}:${key}`] ?? '').trim());
}

/** The JSON for POST /<account>/message_templates (or the components of an edit). */
export function buildDefinition(draft, { headerHandle = null } = {}) {
  const named = draft.parameterFormat === 'NAMED';
  const components = [];
  if (draft.category === 'AUTHENTICATION') {
    components.push({
      type: 'BODY',
      add_security_recommendation: draft.auth?.securityRecommendation !== false,
    });
    if (draft.auth?.codeExpirationMinutes)
      components.push({ type: 'FOOTER', code_expiration_minutes: draft.auth.codeExpirationMinutes });
    components.push({
      type: 'BUTTONS',
      buttons: [
        {
          type: 'OTP',
          otp_type: 'COPY_CODE',
          ...(draft.auth?.buttonText && { text: draft.auth.buttonText }),
        },
      ],
    });
  } else {
    const header = draft.header ?? { format: 'NONE' };
    if (header.format === 'TEXT') {
      const keys = unique(variablesIn(header.text));
      components.push({
        type: 'HEADER',
        format: 'TEXT',
        text: header.text,
        ...(keys.length > 0 && {
          example: named
            ? {
                header_text_named_params: keys.map((key, i) => ({
                  param_name: key,
                  example: sampleList(draft, 'header', keys)[i],
                })),
              }
            : { header_text: sampleList(draft, 'header', keys) },
        }),
      });
    } else if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(header.format)) {
      components.push({ type: 'HEADER', format: header.format, example: { header_handle: [headerHandle] } });
    }
    const keys = unique(variablesIn(draft.body));
    components.push({
      type: 'BODY',
      text: draft.body,
      ...(keys.length > 0 && {
        example: named
          ? {
              body_text_named_params: keys.map((key, i) => ({
                param_name: key,
                example: sampleList(draft, 'body', keys)[i],
              })),
            }
          : { body_text: [sampleList(draft, 'body', keys)] },
      }),
    });
    if (draft.footer?.trim()) components.push({ type: 'FOOTER', text: draft.footer });
    if (draft.buttons?.length) {
      components.push({
        type: 'BUTTONS',
        buttons: draft.buttons.map((button) => {
          if (button.type === 'QUICK_REPLY') return { type: 'QUICK_REPLY', text: button.text };
          if (button.type === 'PHONE_NUMBER')
            return { type: 'PHONE_NUMBER', text: button.text, phone_number: button.phone };
          if (button.type === 'COPY_CODE') return { type: 'COPY_CODE', example: button.example };
          const dynamic = /\{\{1\}\}$/.test(button.url);
          return {
            type: 'URL',
            text: button.text,
            url: button.url,
            ...(dynamic && { example: [`${button.url.replace(/\{\{1\}\}$/, '')}${button.example}`] }),
          };
        }),
      });
    }
  }
  return {
    name: draft.name,
    language: draft.language,
    category: draft.category,
    ...(named && draft.category !== 'AUTHENTICATION' && { parameter_format: 'named' }),
    components,
  };
}

/** A library template (Meta's components) as editor fields, for Edit and Duplicate. */
export function fieldsFromTemplate(row) {
  const components = row.components ?? [];
  const find = (type) => components.find((part) => part.type === type);
  const header = find('HEADER');
  const body = find('BODY');
  const footer = find('FOOTER');
  const buttons = find('BUTTONS')?.buttons ?? [];
  const named = String(row.parameterFormat ?? '').toUpperCase() === 'NAMED';
  const samples = {};
  const readExamples = (component, part) => {
    if (!component?.example) return;
    const keys = unique(variablesIn(component.text));
    const namedList = component.example[`${part}_text_named_params`];
    if (Array.isArray(namedList)) {
      for (const item of namedList) samples[`${part}:${item.param_name}`] = String(item.example ?? '');
      return;
    }
    const list = part === 'header' ? component.example.header_text : component.example.body_text?.[0];
    if (Array.isArray(list)) keys.forEach((key, i) => (samples[`${part}:${key}`] = String(list[i] ?? '')));
  };
  readExamples(header?.format === 'TEXT' ? header : null, 'header');
  readExamples(body, 'body');
  const fields = {
    name: row.name,
    language: row.language,
    category: TEMPLATE_CATEGORIES.includes(row.category) ? row.category : 'UTILITY',
    parameterFormat: named ? 'NAMED' : 'POSITIONAL',
    header: header
      ? {
          format: ['TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT'].includes(header.format) ? header.format : 'NONE',
          text: header.text ?? '',
          media: null,
        }
      : { format: 'NONE', text: '', media: null },
    body: body?.text ?? '',
    footer: footer?.text ?? '',
    buttons: buttons
      .filter((button) => ['QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'COPY_CODE'].includes(button.type))
      .map((button) => {
        const example = Array.isArray(button.example) ? button.example[0] : button.example;
        const dynamic = button.type === 'URL' && /\{\{1\}\}$/.test(button.url ?? '');
        const base = dynamic ? button.url.replace(/\{\{1\}\}$/, '') : '';
        return {
          type: button.type,
          text: button.text ?? '',
          url: button.url ?? null,
          phone: button.phone_number ?? null,
          example: dynamic && example?.startsWith(base) ? example.slice(base.length) : (example ?? null),
        };
      }),
    samples,
  };
  if (row.category === 'AUTHENTICATION') {
    const otp = buttons.find((button) => button.type === 'OTP');
    fields.auth = {
      securityRecommendation: Boolean(body?.add_security_recommendation ?? true),
      codeExpirationMinutes: footer?.code_expiration_minutes ?? null,
      buttonText: otp?.text ?? '',
    };
  }
  return fields;
}

// ---- Drafts ----

const EDITABLE = [
  'name',
  'language',
  'category',
  'parameterFormat',
  'header',
  'body',
  'footer',
  'buttons',
  'samples',
  'auth',
];

async function cleanFields(brand, input) {
  const fields = {};
  for (const key of EDITABLE) if (input[key] !== undefined) fields[key] = input[key];
  if (fields.name !== undefined) fields.name = String(fields.name).trim();
  if (fields.header) {
    const mediaId = fields.header.media ?? null;
    // A sample file must be the brand's own (and of the header's kind).
    if (mediaId && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(fields.header.format)) {
      const media = await templateMediaFor(mediaId, brand);
      if (media.kind !== fields.header.format)
        throw ApiError.badRequest(`Choose a ${fields.header.format.toLowerCase()} for this header.`, {
          code: 'VALIDATION_ERROR',
        });
      fields.header = { ...fields.header, media: media._id };
    } else fields.header = { ...fields.header, media: null };
  }
  if (fields.samples) {
    const samples = {};
    for (const [key, value] of Object.entries(fields.samples)) {
      if (/^(header|body):[\w]{1,60}$/.test(key) && typeof value === 'string')
        samples[key] = value.slice(0, 400);
    }
    fields.samples = samples;
  }
  return fields;
}

async function libraryFor(draft) {
  if (!draft.metaId && !draft.editOf?.metaId) return null;
  const row = await WhatsAppTemplate.findOne({
    brand: draft.brand,
    metaId: draft.metaId ?? draft.editOf.metaId,
  }).lean();
  return row
    ? {
        id: String(row._id),
        status: row.status,
        category: row.category,
        rejectedReason: row.rejectedReason ?? null,
        quality: row.quality ?? 'UNKNOWN',
      }
    : null;
}

async function originalOf(draft) {
  if (!draft.editOf?.metaId) return null;
  return WhatsAppTemplate.findOne({ brand: draft.brand, metaId: draft.editOf.metaId }).lean();
}

async function draftDTO(draft) {
  const media = draft.header?.media
    ? await templateMediaFor(draft.header.media, draft.brand).catch(() => null)
    : null;
  const check = validateDraft(draft, { original: await originalOf(draft) });
  return {
    id: String(draft._id),
    brand: draft.brand,
    brandLabel: brandLabel(draft.brand),
    name: draft.name,
    language: draft.language,
    category: draft.category,
    parameterFormat: draft.parameterFormat,
    header: {
      format: draft.header?.format ?? 'NONE',
      text: draft.header?.text ?? '',
      media: media
        ? {
            id: String(media._id),
            filename: media.filename,
            mimeType: media.mimeType,
            size: media.size,
            kind: media.kind,
          }
        : null,
    },
    body: draft.body,
    footer: draft.footer,
    buttons: (draft.buttons ?? []).map((button) => ({
      type: button.type,
      text: button.text ?? '',
      url: button.url ?? null,
      example: button.example ?? null,
      phone: button.phone ?? null,
    })),
    samples: draft.samples ?? {},
    auth: draft.auth ?? null,
    status: draft.status,
    editOf: draft.editOf?.metaId ? { metaId: draft.editOf.metaId } : null,
    metaId: draft.metaId ?? null,
    submittedAt: draft.submittedAt ?? null,
    lastError: draft.lastError ?? null,
    createdBy: draft.createdBy?.name ? { id: String(draft.createdBy._id), name: draft.createdBy.name } : null,
    updatedBy: draft.updatedBy?.name ? { id: String(draft.updatedBy._id), name: draft.updatedBy.name } : null,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    problems: check.problems,
    warnings: check.warnings,
    library: await libraryFor(draft),
  };
}

async function loadDraft(id) {
  const draft = isObjectId(id)
    ? await WhatsAppTemplateDraft.findById(id).populate('createdBy updatedBy', 'name').lean()
    : null;
  if (!draft) throw ApiError.notFound('Draft not found');
  return draft;
}

function event(draft, action, actor, extra = {}) {
  return WhatsAppTemplateEvent.create({
    brand: draft.brand,
    accountId: extra.accountId ?? draft.accountId ?? draft.editOf?.accountId ?? null,
    metaId: extra.metaId ?? draft.metaId ?? draft.editOf?.metaId ?? null,
    draft: draft._id ?? null,
    name: draft.name || null,
    language: draft.language || null,
    action,
    by: actor?.id ?? null,
    from: extra.from ?? null,
    to: extra.to ?? null,
    detail: extra.detail ? String(extra.detail).slice(0, 400) : null,
    at: new Date(),
  });
}

function audit(actor, action, draft, changes, requestInfo) {
  return recordAudit({
    actor,
    action,
    target: { type: 'WhatsAppTemplateDraft', id: draft._id },
    changes: { brand: draft.brand, template: `${draft.name || '(no name)'} (${draft.language})`, ...changes },
    requestInfo,
  });
}

export async function listDrafts({ brand, status } = {}) {
  const filter = { brand };
  if (status === 'open') filter.status = { $in: ['draft', 'failed', 'submitting'] };
  else if (status) filter.status = status;
  const drafts = await WhatsAppTemplateDraft.find(filter)
    .sort({ updatedAt: -1 })
    .limit(200)
    .populate('createdBy updatedBy', 'name')
    .lean();
  return Promise.all(drafts.map(draftDTO));
}

export async function getDraft(id) {
  return draftDTO(await loadDraft(id));
}

/** Checks fields as typed, without saving (the editor's live checks). */
export async function checkDraft(input) {
  const fields = await cleanFields(input.brand, input);
  const original = input.editOf
    ? await WhatsAppTemplate.findOne({ brand: input.brand, metaId: input.editOf }).lean()
    : null;
  return validateDraft({ brand: input.brand, ...fields }, { original });
}

export async function createDraft(actor, input, requestInfo) {
  const fields = await cleanFields(input.brand, input);
  const draft = await WhatsAppTemplateDraft.create({
    brand: input.brand,
    ...fields,
    createdBy: actor?.id ?? null,
    updatedBy: actor?.id ?? null,
  });
  await event(draft, 'draft_created', actor);
  await audit(actor, AUDIT_ACTIONS.WHATSAPP_TEMPLATE_DRAFT, draft, { step: 'created' }, requestInfo);
  return getDraft(draft._id);
}

export async function updateDraft(actor, id, input, requestInfo) {
  const draft = await loadDraft(id);
  if (!['draft', 'failed'].includes(draft.status))
    throw ApiError.conflict(
      'This template went to Meta: duplicate it, or edit the template from the library.',
      {
        code: 'WHATSAPP_TEMPLATE_SUBMITTED',
      },
    );
  const fields = await cleanFields(draft.brand, input);
  if (draft.editOf?.metaId) {
    // An edit keeps the template's name and language.
    delete fields.name;
    delete fields.language;
  }
  await WhatsAppTemplateDraft.updateOne(
    { _id: draft._id },
    { $set: { ...fields, updatedBy: actor?.id ?? null } },
  );
  await event(draft, 'draft_updated', actor);
  await audit(actor, AUDIT_ACTIONS.WHATSAPP_TEMPLATE_DRAFT, draft, { step: 'saved' }, requestInfo);
  return getDraft(draft._id);
}

export async function deleteDraft(actor, id, requestInfo) {
  const draft = await loadDraft(id);
  if (draft.status === 'submitting') throw ApiError.conflict('This draft is being sent to Meta right now.');
  await WhatsAppTemplateDraft.deleteOne({ _id: draft._id });
  await event(draft, 'draft_deleted', actor);
  await audit(actor, AUDIT_ACTIONS.WHATSAPP_TEMPLATE_DRAFT, draft, { step: 'deleted' }, requestInfo);
}

async function libraryRow(templateId) {
  const row = isObjectId(templateId) ? await WhatsAppTemplate.findById(templateId).lean() : null;
  if (!row) throw ApiError.notFound('Template not found');
  return row;
}

/** A new draft with a library template's (or a draft's) content, under a new name. */
export async function duplicate(actor, { templateId, draftId, name }, requestInfo) {
  let source;
  if (templateId) {
    const row = await libraryRow(templateId);
    source = { brand: row.brand, ...fieldsFromTemplate(row) };
  } else {
    const draft = await loadDraft(draftId);
    source = { ...draft, header: { ...draft.header } };
  }
  const copyName = String(name ?? `${source.name}_copy`)
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .slice(0, TEMPLATE_LIMITS.name);
  const draft = await WhatsAppTemplateDraft.create({
    brand: source.brand,
    name: copyName,
    language: source.language,
    category: source.category,
    parameterFormat: source.parameterFormat,
    header: {
      format: source.header?.format ?? 'NONE',
      text: source.header?.text ?? '',
      media: source.header?.media ?? null,
    },
    body: source.body,
    footer: source.footer,
    buttons: source.buttons,
    samples: source.samples,
    ...(source.auth && { auth: source.auth }),
    createdBy: actor?.id ?? null,
    updatedBy: actor?.id ?? null,
  });
  await event(draft, 'duplicated', actor, {
    detail: `from ${source.name} (${source.language})`,
    metaId: null,
  });
  await audit(
    actor,
    AUDIT_ACTIONS.WHATSAPP_TEMPLATE_DRAFT,
    draft,
    { step: 'duplicated', from: source.name },
    requestInfo,
  );
  return getDraft(draft._id);
}

const EDITABLE_STATUSES = ['APPROVED', 'REJECTED', 'PAUSED'];

/** A draft that changes an existing template (opened by Edit in the library). */
export async function draftForEdit(actor, templateId, requestInfo) {
  const row = await libraryRow(templateId);
  if (!EDITABLE_STATUSES.includes(row.status))
    throw ApiError.conflict(
      `Meta lets you edit approved, rejected or paused templates; this one is ${row.status.toLowerCase()}.`,
      {
        code: 'WHATSAPP_TEMPLATE_NOT_EDITABLE',
      },
    );
  const open = await WhatsAppTemplateDraft.findOne({
    brand: row.brand,
    'editOf.metaId': row.metaId,
    status: { $in: ['draft', 'failed'] },
  }).lean();
  if (open) return getDraft(open._id);
  const draft = await WhatsAppTemplateDraft.create({
    brand: row.brand,
    ...fieldsFromTemplate(row),
    editOf: { metaId: row.metaId, accountId: row.accountId },
    createdBy: actor?.id ?? null,
    updatedBy: actor?.id ?? null,
  });
  await event(draft, 'draft_created', actor, { detail: 'edit of the approved template' });
  await audit(actor, AUDIT_ACTIONS.WHATSAPP_TEMPLATE_DRAFT, draft, { step: 'edit started' }, requestInfo);
  return getDraft(draft._id);
}

// ---- Sending to Meta ----

/** The brand's template account and credentials, or why there are none. */
async function accountFor(brand) {
  // A brand switched off in WhatsApp → Sending is left alone at Meta too.
  if (await WhatsAppBrandSending.exists({ brand, enabled: false })) {
    throw ApiError.conflict(
      `Sending is switched off for ${brandLabel(brand)}: its templates can’t be changed at Meta now.`,
      {
        code: 'WHATSAPP_BRAND_OFF',
      },
    );
  }
  let source;
  try {
    source = await templateSourceForBrand(brand);
  } catch (error) {
    throw ApiError.conflict(error.message, { code: 'WHATSAPP_SENDING_CONFIG' });
  }
  if (!source?.accountId || !source.credentials?.token) {
    throw ApiError.conflict(
      `${brandLabel(brand)} has no template account the CRM can use (sending is off or not set up).`,
      {
        code: 'WHATSAPP_TEMPLATE_ACCOUNT',
      },
    );
  }
  return source;
}

const recentEvents = (filter, ms) =>
  WhatsAppTemplateEvent.countDocuments({ ...filter, at: { $gte: new Date(Date.now() - ms) } });

function metaFailure(error) {
  const code = [error.code, error.subcode].filter(Boolean).join('/') || null;
  const words = error.userMessage || error.userTitle || error.message || 'Meta refused it';
  return { code: code ? String(code).slice(0, 40) : 'meta', message: String(words).slice(0, 400) };
}

/**
 * Sends a draft to Meta for review: a new template, or the changes to an existing one. One call,
 * never retried. Returns the draft (status submitted, with Meta's id and first status).
 */
export async function submitDraft(actor, id, requestInfo) {
  const current = await loadDraft(id);
  const original = await originalOf(current);
  const { problems } = validateDraft(current, { original });
  if (problems.length > 0) {
    throw ApiError.badRequest('Fix the template before sending it to Meta.', {
      code: 'WHATSAPP_TEMPLATE_INVALID',
      details: problems,
    });
  }
  const source = await accountFor(current.brand);
  const accountId = String(source.accountId);
  if (current.editOf?.metaId) {
    if (!original) throw ApiError.notFound('The template being edited is no longer in the library.');
    if (String(original.accountId) !== accountId)
      throw ApiError.conflict(
        `This template belongs to ${brandLabel(current.brand)}'s previous template account.`,
        {
          code: 'WHATSAPP_TEMPLATE_ACCOUNT',
        },
      );
    if (original.status === 'APPROVED') {
      const filter = { brand: current.brand, metaId: original.metaId, action: 'edited' };
      if ((await recentEvents(filter, DAY)) >= TEMPLATE_LIMITS.editsPerDay)
        throw ApiError.tooManyRequests(
          'Meta allows one edit a day to an approved template. Try again tomorrow.',
          {
            code: 'WHATSAPP_TEMPLATE_EDIT_LIMIT',
          },
        );
      if ((await recentEvents(filter, 30 * DAY)) >= TEMPLATE_LIMITS.editsPer30Days)
        throw ApiError.tooManyRequests('Meta allows 10 edits in 30 days to an approved template.', {
          code: 'WHATSAPP_TEMPLATE_EDIT_LIMIT',
        });
    }
  } else {
    const taken = await WhatsAppTemplate.exists({
      brand: current.brand,
      accountId,
      name: current.name,
      language: current.language,
    });
    const pending = await WhatsAppTemplateDraft.exists({
      _id: { $ne: current._id },
      brand: current.brand,
      name: current.name,
      language: current.language,
      'editOf.metaId': { $exists: false },
      // Sent but not read back yet (a template deleted later frees its name again).
      $or: [
        { status: 'submitting' },
        { status: 'submitted', submittedAt: { $gte: new Date(Date.now() - HOUR) } },
      ],
    });
    if (taken || pending)
      throw ApiError.conflict(
        `${brandLabel(current.brand)} already has “${current.name}” in this language. Choose another name.`,
        {
          code: 'WHATSAPP_TEMPLATE_NAME_TAKEN',
        },
      );
    const created = await recentEvents({ accountId, action: 'submitted' }, HOUR);
    if (created >= TEMPLATE_LIMITS.createPerHour)
      throw ApiError.tooManyRequests('Meta allows 100 new templates an hour per account. Try again later.', {
        code: 'WHATSAPP_TEMPLATE_RATE',
      });
  }

  // Claim it: two presses (or two people) never send it twice.
  const draft = await WhatsAppTemplateDraft.findOneAndUpdate(
    { _id: current._id, status: { $in: ['draft', 'failed'] } },
    { $set: { status: 'submitting', updatedBy: actor?.id ?? null } },
    { new: true },
  ).lean();
  if (!draft)
    throw ApiError.conflict('This draft is already being sent, or was sent.', {
      code: 'WHATSAPP_TEMPLATE_SUBMITTED',
    });

  const editing = Boolean(draft.editOf?.metaId);
  let headerHandle = null;
  try {
    if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(draft.header?.format)) {
      const media = await templateMediaFor(draft.header.media, draft.brand);
      const appId = profileFor(draft.brand)?.appId ?? config.meta?.login?.appId ?? null;
      if (!appId)
        throw ApiError.conflict(
          `${brandLabel(draft.brand)} has no Meta app id (WHATSAPP_APP_IDS), needed to upload the sample file.`,
          {
            code: 'WHATSAPP_TEMPLATE_APP',
          },
        );
      headerHandle = await sampleHandleFor(media, { appId, credentials: source.credentials });
    }
    const definition = buildDefinition(draft, { headerHandle });
    let answer;
    if (editing) {
      const changes = { components: definition.components };
      if (original.status !== 'APPROVED' && definition.category !== original.category)
        changes.category = definition.category;
      if (definition.parameter_format) changes.parameter_format = definition.parameter_format;
      answer = await graph.editTemplate(draft.editOf.metaId, changes, source.credentials);
    } else {
      answer = await graph.createTemplate(accountId, definition, source.credentials);
    }
    const metaId = editing ? draft.editOf.metaId : String(answer?.id ?? '');
    if (!metaId) throw new Error('Meta did not return the template id');
    const status = editing ? 'PENDING' : String(answer?.status ?? 'PENDING').slice(0, 30);
    await WhatsAppTemplateDraft.updateOne(
      { _id: draft._id },
      {
        $set: {
          status: 'submitted',
          metaId,
          accountId,
          submittedAt: new Date(),
          submittedBy: actor?.id ?? null,
          lastError: null,
        },
      },
    );
    await event(draft, editing ? 'edited' : 'submitted', actor, { metaId, accountId, to: status });
    await audit(
      actor,
      editing ? AUDIT_ACTIONS.WHATSAPP_TEMPLATE_EDIT : AUDIT_ACTIONS.WHATSAPP_TEMPLATE_SUBMIT,
      draft,
      { metaId, category: draft.category, status },
      requestInfo,
    );
  } catch (error) {
    const failure =
      error instanceof ApiError ? { code: error.code ?? 'crm', message: error.message } : metaFailure(error);
    await WhatsAppTemplateDraft.updateOne(
      { _id: draft._id },
      { $set: { status: 'failed', lastError: { ...failure, at: new Date() } } },
    );
    await event(draft, editing ? 'edit_failed' : 'submit_failed', actor, {
      accountId,
      detail: `${failure.code}: ${failure.message}`,
    });
    await audit(
      actor,
      editing ? AUDIT_ACTIONS.WHATSAPP_TEMPLATE_EDIT : AUDIT_ACTIONS.WHATSAPP_TEMPLATE_SUBMIT,
      draft,
      { failed: failure.code },
      requestInfo,
    );
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, `Meta didn’t take the template: ${failure.message}`, {
      code: 'WHATSAPP_TEMPLATE_META',
      details: { metaCode: failure.code },
    });
  }
  // Read the brand's templates again so the new status shows (a failed read changes nothing).
  await syncBrandTemplates(draft.brand).catch(() => null);
  return getDraft(draft._id);
}

/**
 * Deletes one template (this language) at Meta. The name must be typed to confirm. Meta keeps a
 * deleted name for 30 days: it can't be used for a new template until then.
 */
export async function deleteLibraryTemplate(actor, templateId, { confirmName }, requestInfo) {
  const row = await libraryRow(templateId);
  if (confirmName !== row.name)
    throw ApiError.badRequest('Type the template’s name to delete it.', { code: 'WHATSAPP_CONFIRM' });
  const source = await accountFor(row.brand);
  if (String(source.accountId) !== String(row.accountId))
    throw ApiError.conflict(
      `This template belongs to ${brandLabel(row.brand)}'s previous template account.`,
      {
        code: 'WHATSAPP_TEMPLATE_ACCOUNT',
      },
    );
  const target = {
    _id: null,
    brand: row.brand,
    name: row.name,
    language: row.language,
    metaId: row.metaId,
    accountId: row.accountId,
  };
  try {
    await graph.deleteTemplate(row.accountId, { metaId: row.metaId, name: row.name }, source.credentials);
  } catch (error) {
    const failure = metaFailure(error);
    await event(target, 'delete_failed', actor, { detail: `${failure.code}: ${failure.message}` });
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.WHATSAPP_TEMPLATE_DELETE,
      target: { type: 'WhatsAppTemplate', id: row._id },
      changes: { brand: row.brand, template: `${row.name} (${row.language})`, failed: failure.code },
      requestInfo,
    });
    throw new ApiError(502, `Meta didn’t delete the template: ${failure.message}`, {
      code: 'WHATSAPP_TEMPLATE_META',
    });
  }
  await WhatsAppTemplate.deleteOne({ _id: row._id });
  await event(target, 'deleted', actor, { from: row.status });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_TEMPLATE_DELETE,
    target: { type: 'WhatsAppTemplate', id: row._id },
    changes: { brand: row.brand, template: `${row.name} (${row.language})`, metaId: row.metaId },
    requestInfo,
  });
  await syncBrandTemplates(row.brand).catch(() => null);
}

/** A template's (or draft's) history, newest first. */
export async function templateHistory({ templateId, draftId }) {
  let filter;
  if (templateId) {
    const row = await libraryRow(templateId);
    const drafts = await WhatsAppTemplateDraft.find(
      { brand: row.brand, $or: [{ metaId: row.metaId }, { 'editOf.metaId': row.metaId }] },
      '_id',
    ).lean();
    filter = {
      brand: row.brand,
      $or: [{ metaId: row.metaId }, { draft: { $in: drafts.map((d) => d._id) } }],
    };
  } else {
    const draft = await loadDraft(draftId);
    filter = {
      brand: draft.brand,
      $or: [{ draft: draft._id }, ...(draft.metaId ? [{ metaId: draft.metaId }] : [])],
    };
  }
  const events = await WhatsAppTemplateEvent.find(filter)
    .sort({ at: -1 })
    .limit(200)
    .populate('by', 'name')
    .lean();
  return events.map((item) => ({
    id: String(item._id),
    action: item.action,
    at: item.at,
    by: item.by?.name ? { id: String(item.by._id), name: item.by.name } : null,
    from: item.from,
    to: item.to,
    detail: item.detail,
  }));
}

/** What the editor needs to know: languages, categories and Meta's limits. */
export function editorOptions() {
  return { languages: TEMPLATE_LANGUAGES, categories: TEMPLATE_CATEGORIES, limits: TEMPLATE_LIMITS };
}
