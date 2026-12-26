/**
 * WhatsApp → Templates: each brand's message templates, copied from Meta by polling.
 *
 * - Read-only towards Meta: it only lists templates (GET <account>/message_templates). Creating,
 *   editing and deleting templates is template-editor.js; migrating is not done in the CRM.
 * - A brand's templates come only from its own template account: the same account and credentials as
 *   the chat's "Send a template" (whatsapp.service.js templateSourceForBrand), never another brand's
 *   and never a fallback. An account that two brands would share is refused.
 * - Every row carries brand + account; lists show only the brand's current account's rows.
 * - A failed read keeps the last good copy and records why (shown with the last sync time).
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_BRAND_KEYS, LEAD_BRANDS } from '#constants/leads.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { withJobLease } from '#modules/system/job-lease.model.js';
import { ApiError } from '#utils/api-error.js';
import { escapeRegex } from '#utils/string.js';
import { VARIABLE_SOURCE_KEYS } from './template-fields.js';
import { profileFor, SENDING_MODES } from './sending-profile.js';
import * as graph from './whatsapp.graph.js';
import { analyzeTemplate } from './template-compat.js';
import {
  TEMPLATE_CATEGORIES,
  TEMPLATE_QUALITIES,
  TEMPLATE_STATUS_GROUPS,
  WhatsAppTemplate,
  WhatsAppTemplateEvent,
  WhatsAppTemplateSync,
} from './template.model.js';
import { forgetTemplates, templateSourceForBrand } from './whatsapp.service.js';

export const TEMPLATE_SYNC_EVERY_MS = 15 * 60 * 1000;
// A manual refresh right after another one just returns what was read.
const REFRESH_GAP_MS = 10 * 1000;
const FIRST_SYNC_DELAY_MS = 60 * 1000;
const FIELDS = 'id,name,language,status,category,components,quality_score,rejected_reason,parameter_format';

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const clip = (value, max) => (typeof value === 'string' && value ? value.slice(0, max) : null);

/** 'APPROVED' -> 'approved', 'IN_APPEAL' -> 'pending', anything unknown -> 'other'. */
export function statusGroup(status) {
  for (const [group, statuses] of Object.entries(TEMPLATE_STATUS_GROUPS)) {
    if (statuses.includes(status)) return group;
  }
  return 'other';
}

const placeholderKeys = (text) => [
  ...new Set([...String(text ?? '').matchAll(/\{\{\s*([\w]+)\s*\}\}/g)].map((match) => match[1])),
];

/** The sample values Meta was given for one part: positional (by "1", "2"…) or named. */
function examplesFor(component, part) {
  const example = component?.example ?? {};
  const named = example[`${part}_text_named_params`];
  if (Array.isArray(named)) {
    return Object.fromEntries(named.map((item) => [String(item.param_name), String(item.example ?? '')]));
  }
  const positional = part === 'body' ? example.body_text?.[0] : example.header_text;
  return Array.isArray(positional)
    ? Object.fromEntries(positional.map((value, index) => [String(index + 1), String(value ?? '')]))
    : {};
}

/** One Meta template as a library row (or null if Meta's answer lacks the basics). */
export function toLibraryRow(template) {
  if (!template?.id || !template?.name || !template?.language || !template?.status) return null;
  const components = template.components ?? [];
  const header = components.find((part) => part.type === 'HEADER');
  const body = components.find((part) => part.type === 'BODY');
  const footer = components.find((part) => part.type === 'FOOTER');
  const buttons = components.find((part) => part.type === 'BUTTONS')?.buttons ?? [];

  const variables = [];
  for (const [part, component] of [
    ['header', header?.format === 'TEXT' ? header : null],
    ['body', body],
  ]) {
    if (!component) continue;
    const examples = examplesFor(component, part);
    for (const key of placeholderKeys(component.text)) {
      variables.push({ part, key, example: clip(examples[key], 1000) });
    }
  }
  const rowButtons = buttons.slice(0, 10).map((button, index) => {
    const dynamic = button.type === 'URL' && /\{\{/.test(button.url ?? '');
    const example = Array.isArray(button.example) ? button.example[0] : button.example;
    if (dynamic) variables.push({ part: `button-${index}`, key: '1', example: clip(example, 1000) });
    return {
      type: clip(button.type, 30) ?? 'UNKNOWN',
      text: clip(button.text, 200),
      url: clip(button.url, 2000),
      phone: clip(button.phone_number, 40),
      dynamic,
      example: clip(example, 2000),
    };
  });

  const quality = template.quality_score?.score;
  const analysis = analyzeTemplate({
    components,
    category: template.category,
    parameterFormat: template.parameter_format,
  });
  return {
    metaId: String(template.id),
    name: template.name.slice(0, 512),
    language: template.language.slice(0, 15),
    category: clip(template.category, 30),
    status: template.status.slice(0, 30),
    quality: TEMPLATE_QUALITIES.includes(quality) ? quality : 'UNKNOWN',
    rejectedReason:
      template.rejected_reason && template.rejected_reason !== 'NONE'
        ? clip(template.rejected_reason, 100)
        : null,
    parameterFormat: clip(template.parameter_format, 20),
    header: header ? { format: clip(header.format, 20) ?? 'TEXT', text: clip(header.text, 200) } : null,
    body: String(body?.text ?? '').slice(0, 2000),
    footer: clip(footer?.text, 200),
    buttons: rowButtons,
    variables,
    components: JSON.parse(JSON.stringify(components)),
    crmSendable: analysis.sendable,
    sendProblems: analysis.problems.map((problem) => problem.message),
  };
}

/**
 * A sync problem in words for the page (never a token, URL or Meta's raw payload). Only Meta's own
 * refusals are called "Meta error"; the CRM's setting problems are shown as they are.
 */
function describe(error, { fromMeta = false } = {}) {
  const message = clip(error?.userMessage ?? error?.message, 200) ?? 'Unknown error';
  if (!fromMeta || !error?.code) return message;
  return `Meta error ${error.code}${error.subcode ? `/${error.subcode}` : ''}: ${message}`;
}

async function recordFailure(brand, accountId, code, message, at) {
  await WhatsAppTemplateSync.updateOne(
    { brand },
    {
      $set: { lastAttemptAt: at, lastError: { code, message: message.slice(0, 300), at } },
      $setOnInsert: { accountId },
    },
    { upsert: true },
  );
  return { brand, ok: false, code, message };
}

async function syncNow(brand) {
  const at = new Date();
  let source;
  try {
    source = await templateSourceForBrand(brand);
  } catch (error) {
    return recordFailure(brand, null, 'config', describe(error), at);
  }
  if (!source) {
    return recordFailure(
      brand,
      null,
      'not_configured',
      `${brandLabel(brand)} has no WhatsApp number with sending on, so there is no template account to read.`,
      at,
    );
  }
  if (!source.accountId) {
    return recordFailure(
      brand,
      null,
      'no_account',
      `${brandLabel(brand)}'s template account could not be found.`,
      at,
    );
  }
  const accountId = String(source.accountId);
  // Strict isolation: an account that is another brand's template account is never read for this one.
  const sharedWith = LEAD_BRAND_KEYS.find(
    (other) => other !== brand && String(profileFor(other)?.templateAccountId ?? '') === accountId,
  );
  if (sharedWith) {
    return recordFailure(
      brand,
      accountId,
      'shared_account',
      `Template account ${accountId} is also ${brandLabel(sharedWith)}'s, so it was not read for ${brandLabel(brand)}.`,
      at,
    );
  }

  let templates;
  try {
    templates = await graph.fetchAllTemplates(accountId, { ...source.credentials, fields: FIELDS });
  } catch (error) {
    if (error instanceof graph.IncompleteTemplateList) {
      return recordFailure(brand, accountId, 'incomplete', describe(error), at);
    }
    return recordFailure(brand, accountId, 'meta_error', describe(error, { fromMeta: true }), at);
  }

  const rows = templates.map(toLibraryRow).filter(Boolean);
  const before = new Map(
    (await WhatsAppTemplate.find({ accountId, brand }).select('metaId status').lean()).map((row) => [
      row.metaId,
      row.status,
    ]),
  );
  if (rows.length) {
    await WhatsAppTemplate.bulkWrite(
      rows.map((row) => ({
        updateOne: {
          filter: { accountId, metaId: row.metaId },
          update: { $set: { ...row, brand, accountId, syncedAt: at }, $setOnInsert: { firstSeenAt: at } },
          upsert: true,
        },
      })),
    );
  }
  // Gone at Meta (not in the whole list it returned), from an account the brand no longer uses, or
  // stored under another brand before. A template Meta still returns is never removed, even when
  // this read could not use it (its stored copy stays).
  const returnedIds = templates.map((template) => String(template.id));
  await WhatsAppTemplate.deleteMany({
    $or: [
      { brand, accountId: { $ne: accountId } },
      { accountId, metaId: { $nin: returnedIds } },
      { accountId, brand: { $ne: brand } },
    ],
  });
  await WhatsAppTemplateSync.updateOne(
    { brand },
    { $set: { accountId, lastAttemptAt: at, lastSyncedAt: at, lastError: null, count: rows.length } },
    { upsert: true },
  );
  // Status changes Meta made (review results, pauses), in each template's history.
  const changes = rows.filter((row) => before.has(row.metaId) && before.get(row.metaId) !== row.status);
  if (changes.length) {
    await WhatsAppTemplateEvent.insertMany(
      changes.map((row) => ({
        brand,
        accountId,
        metaId: row.metaId,
        name: row.name,
        language: row.language,
        action: 'status_changed',
        from: before.get(row.metaId),
        to: row.status,
        detail: row.rejectedReason ? `Meta's reason: ${row.rejectedReason}` : null,
        at,
      })),
    );
  }
  forgetTemplates(accountId);
  return { brand, ok: true, accountId, count: rows.length };
}

const running = new Map(); // brand -> promise: one sync per brand at a time

/** Reads one brand's templates from Meta now (or joins the read already running). */
export function syncBrandTemplates(brand) {
  if (!running.has(brand)) {
    running.set(
      brand,
      syncNow(brand).finally(() => running.delete(brand)),
    );
  }
  return running.get(brand);
}

/** Does this brand have a WhatsApp number with sending on (so templates to read)? */
const sendingOn = (brand) => {
  const profile = profileFor(brand);
  return Boolean(
    config.whatsapp.enabled && profile?.phoneNumberId && profile.mode !== SENDING_MODES.DISABLED,
  );
};
const brandsWithNumbers = () => LEAD_BRAND_KEYS.filter(sendingOn);

/** Every brand with sending on, one after the other (the poller). */
export async function syncAllTemplates() {
  const results = [];
  for (const brand of brandsWithNumbers()) results.push(await syncBrandTemplates(brand));
  return results;
}

/** Manual refresh: reads again unless a read finished a few seconds ago. */
export async function refreshBrandTemplates(brand) {
  const sync = await WhatsAppTemplateSync.findOne({ brand }).lean();
  if (
    sync?.lastAttemptAt &&
    Date.now() - sync.lastAttemptAt.getTime() < REFRESH_GAP_MS &&
    !running.has(brand)
  ) {
    return { brand, ok: !sync.lastError, skipped: true };
  }
  return syncBrandTemplates(brand);
}

let timer = null;
let firstRun = null;
export function startTemplateSync() {
  if (config.isTest || !config.whatsapp.enabled) return;
  const run = () =>
    // One process at a time, when several share the database.
    withJobLease('whatsapp-template-sync', syncAllTemplates).catch((error) =>
      logger.warn({ err: error }, 'WhatsApp template sync failed'),
    );
  firstRun = setTimeout(run, FIRST_SYNC_DELAY_MS);
  firstRun.unref?.();
  timer = setInterval(run, TEMPLATE_SYNC_EVERY_MS);
  timer.unref?.();
}
export function stopTemplateSync() {
  clearTimeout(firstRun);
  clearInterval(timer);
  firstRun = null;
  timer = null;
}

const toDTO = (row) => ({
  id: String(row._id),
  metaId: row.metaId,
  name: row.name,
  language: row.language,
  category: row.category,
  status: row.status,
  statusGroup: statusGroup(row.status),
  quality: row.quality,
  rejectedReason: row.rejectedReason,
  parameterFormat: row.parameterFormat,
  header: row.header,
  body: row.body,
  footer: row.footer,
  buttons: row.buttons ?? [],
  variables: row.variables ?? [],
  crmSendable: row.crmSendable,
  sendProblems: row.sendProblems ?? [],
  slots: analyzeTemplate(row).slots.map(({ slot, label, kind, example }) => ({ slot, label, kind, example })),
  variableMap: row.variableMap ?? {},
  firstSeenAt: row.firstSeenAt,
  syncedAt: row.syncedAt,
});

/** Filters for one brand's current account. */
function libraryFilter(brand, accountId, { status, category, quality, sendable, q } = {}) {
  const filter = { brand, accountId };
  if (status)
    filter.status =
      status === 'other'
        ? { $nin: Object.values(TEMPLATE_STATUS_GROUPS).flat() }
        : { $in: TEMPLATE_STATUS_GROUPS[status] };
  if (category) filter.category = category;
  if (quality) filter.quality = quality;
  // "Usable in chats": approved, and the chat's "Send a template" can send it.
  if (sendable) Object.assign(filter, { crmSendable: true, $and: [{ status: 'APPROVED' }] });
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ name: pattern }, { body: pattern }];
  }
  return filter;
}

/**
 * The Templates page: every brand's sync state (with counts per status), and the chosen brand's
 * templates with the filters applied.
 */
export async function templateLibrary({ brand, ...filters } = {}) {
  const syncs = new Map((await WhatsAppTemplateSync.find().lean()).map((sync) => [sync.brand, sync]));
  const brands = [];
  for (const key of LEAD_BRAND_KEYS) {
    const sync = syncs.get(key);
    const profile = profileFor(key);
    const counts = Object.fromEntries(
      [...Object.keys(TEMPLATE_STATUS_GROUPS), 'other'].map((group) => [group, 0]),
    );
    if (sync?.accountId) {
      const byStatus = await WhatsAppTemplate.aggregate([
        { $match: { brand: key, accountId: sync.accountId } },
        { $group: { _id: '$status', n: { $sum: 1 } } },
      ]);
      for (const { _id, n } of byStatus) counts[statusGroup(_id)] += n;
    }
    brands.push({
      brand: key,
      label: brandLabel(key),
      connected: sendingOn(key),
      mode: profile?.mode ?? null,
      accountId: sync?.accountId ?? null,
      lastSyncedAt: sync?.lastSyncedAt ?? null,
      lastAttemptAt: sync?.lastAttemptAt ?? null,
      lastError: sync?.lastError
        ? { code: sync.lastError.code, message: sync.lastError.message, at: sync.lastError.at }
        : null,
      total: Object.values(counts).reduce((sum, n) => sum + n, 0),
      counts,
    });
  }
  const chosen = brands.find((item) => item.brand === brand) ?? null;
  const templates = chosen?.accountId
    ? (
        await WhatsAppTemplate.find(libraryFilter(brand, chosen.accountId, filters))
          .sort({ name: 1, language: 1 })
          .limit(1000)
          .lean()
      ).map(toDTO)
    : [];
  return {
    brands,
    brand: chosen?.brand ?? null,
    templates,
    categories: TEMPLATE_CATEGORIES,
    syncEveryMinutes: TEMPLATE_SYNC_EVERY_MS / 60000,
  };
}

/**
 * Which CRM field fills each blank of a template ({ "body:1": "lead.first_name" }; a blank left
 * out is guessed, or typed by whoever sends). Kept across reads from Meta.
 */
export async function setVariableMap(actor, templateId, mapping, requestInfo) {
  const row = /^[a-f\d]{24}$/i.test(String(templateId))
    ? await WhatsAppTemplate.findById(templateId).lean()
    : null;
  if (!row) throw ApiError.notFound('Template not found');
  const slots = new Set(
    analyzeTemplate(row)
      .slots.filter((slot) => slot.kind === 'text')
      .map((slot) => slot.slot),
  );
  const clean = {};
  for (const [slot, source] of Object.entries(mapping ?? {})) {
    if (!source) continue;
    if (!slots.has(slot))
      throw ApiError.badRequest(`“${slot}” isn’t a blank of this template.`, { code: 'VALIDATION_ERROR' });
    if (!VARIABLE_SOURCE_KEYS.includes(source))
      throw ApiError.badRequest(`“${source}” isn’t a CRM field.`, { code: 'VALIDATION_ERROR' });
    clean[slot] = source;
  }
  await WhatsAppTemplate.updateOne({ _id: row._id }, { $set: { variableMap: clean } });
  await WhatsAppTemplateEvent.create({
    brand: row.brand,
    accountId: row.accountId,
    metaId: row.metaId,
    name: row.name,
    language: row.language,
    action: 'mapping_changed',
    by: actor?.id ?? null,
    detail:
      Object.entries(clean)
        .map(([slot, source]) => `${slot} ← ${source}`)
        .join(', ')
        .slice(0, 400) || 'cleared',
    at: new Date(),
  });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_TEMPLATE_MAPPING,
    target: { type: 'WhatsAppTemplate', id: row._id },
    changes: { brand: row.brand, template: `${row.name} (${row.language})`, mapping: clean },
    requestInfo,
  });
  return { variableMap: clean };
}
