/**
 * WhatsApp automations: building, approval, switching on and off, results, journeys and previews
 * (docs/whatsapp-automations.md). The engine that runs them is automation.engine.js.
 *
 * Access:
 *   - Permissions: automation.view / create / approve / activate / manage (separate on purpose).
 *   - Brands: the same rule as campaigns (all-scope: every brand; region: its teams' brands; team
 *     or own: their team's brand). Other brands' automations look missing (404).
 *   - People: journeys show a lead's name only to people who can open that lead, and a customer's
 *     name only with customer.view; everyone else sees the masked number. Never a full number.
 */
import { CROSS_SELL } from '#constants/cross-sell.js';
import { LEAD_BRANDS } from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { Customer } from '#modules/customer/customer.model.js';
import { Order } from '#modules/customer/order.model.js';
import { findLeadInScope, leadAccessFilter } from '#modules/lead/lead.access.js';
import { Lead } from '#modules/lead/lead.model.js';
import { config } from '#config/env.js';
import { deliveriesFrom } from '#modules/integration/shopify/shopify.deliveries.js';
import { shoppingFeeds } from '#modules/integration/storefront/checkout.service.js';
import { buildPixelCode } from '#modules/integration/storefront/pixel-code.js';
import { redactLink, websiteOf } from '#modules/integration/storefront/storefront.links.js';
import { ShopifyCheckout, StorefrontVisitor } from '#modules/integration/storefront/storefront.models.js';
import { hasPermission } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { escapeRegex } from '#utils/string.js';
import { campaignBrandsFor } from '../campaign/campaign.service.js';
import { loadSettings } from '../campaign/campaign.settings.js';
import { calculatedCost, chargeOf, roundInr } from '../pricing/pricing.service.js';
import { analyzeTemplate, renderPreview } from '../template-compat.js';
import { WhatsAppTemplate } from '../template.model.js';
import { templateSourceForBrand } from '../whatsapp.service.js';
import {
  conditionValues,
  loadSubject,
  recipientOf,
  stillApplies,
  AUTOMATION_VARIABLE_SOURCES,
} from './automation.context.js';
import {
  AUTOMATION_MODES,
  AUTOMATION_STATUSES as S,
  RUN_STATUSES,
  SEND_STATUSES,
  SKIP_REASONS,
  WhatsAppAutomation,
  WhatsAppAutomationRun,
  WhatsAppAutomationSend,
} from './automation.model.js';
import { forgetActiveAutomations } from './automation.observers.js';
import { cancelRuns, quietUntil } from './automation.runner.js';
import { shoppingStops } from './automation.shopping.js';
import { automationProfile, prepareSend } from './automation.sender.js';
import { canSuggest, isSuggestion, suggestionsOf } from './automation.suggest.js';
import {
  automationSettingsDTO,
  brandEnabled,
  convertwayCleared,
  loadAutomationSettings,
  serverMode,
  triggerEnabled,
} from './automation.settings.js';
import {
  CONDITION_FIELDS,
  CONDITION_OPS,
  checkSteps,
  compile,
  evaluate,
  MAX_DEPTH,
  MAX_STEPS,
  sendSteps,
  WAIT_UNITS,
} from './automation.steps.js';
import {
  AVAILABILITY,
  isAvailable,
  TRIGGER_GROUPS,
  triggerCatalog,
  triggerConfig,
  triggerInfo,
} from './automation.triggers.js';

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const person = (actor) => ({ id: actor.id, name: actor.name });
const can = (actor, permission) => hasPermission(actor, permission);
const ATTRIBUTION_DAYS = 7;
const DAY = 86_400_000;
const DELIVERIES_SEEN_DAYS = 30;
const HOLDS_BACK = ['brand_switch', 'trigger_switch', 'deliveries_seen'];
const EDITABLE = [S.DRAFT, S.PENDING_APPROVAL, S.APPROVED, S.PAUSED];
const DELIVERED_LIKE = [SEND_STATUSES.DELIVERED, SEND_STATUSES.READ];
const SENT_LIKE = [SEND_STATUSES.SENT, SEND_STATUSES.DELIVERED, SEND_STATUSES.READ];

// ---- Access ----

export const automationBrandsFor = (actor) => campaignBrandsFor(actor);

async function assertBrand(actor, brand) {
  if (!(await automationBrandsFor(actor)).includes(brand)) {
    throw ApiError.forbidden(`You can’t run automations for ${brandLabel(brand)}.`, {
      code: 'AUTOMATION_BRAND',
    });
  }
}

async function loadAutomation(actor, id) {
  const brands = await automationBrandsFor(actor);
  const automation = await WhatsAppAutomation.findOne({ _id: id, brand: { $in: brands } });
  if (!automation) throw ApiError.notFound('Automation not found');
  return automation;
}

const audit = (actor, action, automation, changes, requestInfo) =>
  recordAudit({
    actor,
    action,
    target: { type: 'WhatsAppAutomation', id: String(automation._id) },
    changes: { name: automation.name, brand: automation.brand, ...changes },
    requestInfo,
  });

const pushHistory = (automation, actor, action, note = null) => {
  automation.history.push({
    at: new Date(),
    by: actor ? person(actor) : null,
    action,
    note,
    version: automation.version,
  });
  if (automation.history.length > 100) automation.history.splice(0, automation.history.length - 100);
};

// ---- Catalog ----

export async function automationMeta(actor) {
  const brands = await automationBrandsFor(actor);
  const settings = await loadAutomationSettings();
  const profiles = {};
  for (const brand of brands) profiles[brand] = !(await automationProfile(brand)).problem;
  return {
    serverMode: serverMode(),
    brands: brands.map((key) => ({
      key,
      label: brandLabel(key),
      independent: profiles[key],
      enabled: brandEnabled(settings, key),
    })),
    triggerGroups: TRIGGER_GROUPS,
    triggers: triggerCatalog().map((trigger) => ({
      ...trigger,
      enabled: triggerEnabled(settings, trigger.key),
    })),
    conditionFields: CONDITION_FIELDS,
    conditionOps: CONDITION_OPS,
    variableSources: AUTOMATION_VARIABLE_SOURCES,
    waitUnits: Object.keys(WAIT_UNITS),
    limits: { maxSteps: MAX_STEPS, maxDepth: MAX_DEPTH },
    skipReasons: SKIP_REASONS,
    attributionDays: ATTRIBUTION_DAYS,
    canApproveOwn: !settings.separateApprover,
  };
}

/** The brand's approved templates with a preview of each (blanks shown as {{1}}). */
export async function automationTemplates(actor, brand) {
  await assertBrand(actor, brand);
  const source = await templateSourceForBrand(brand).catch(() => null);
  if (!source?.accountId) return [];
  const rows = await WhatsAppTemplate.find({ brand, accountId: String(source.accountId), status: 'APPROVED' })
    .sort({ name: 1, language: 1 })
    .lean();
  return rows.map((row) => {
    const analysis = analyzeTemplate(row);
    return {
      id: String(row._id),
      name: row.name,
      language: row.language,
      category: String(row.category ?? '').toUpperCase(),
      quality: row.quality ?? null,
      sendable: analysis.sendable,
      problems: analysis.problems.map((problem) => problem.message),
      media: analysis.media?.format ?? null,
      slots: analysis.slots.map(({ slot, label, kind, example }) => ({
        slot,
        label,
        kind,
        example: example ?? null,
        mappedTo: row.variableMap?.[slot] ?? null,
      })),
      preview: renderPreview(
        analysis,
        Object.fromEntries(analysis.slots.map((slot) => [slot.slot, slot.example ?? ''])),
      ),
    };
  });
}

// ---- DTOs ----

function automationDTO(doc, { stats = null, actor = null } = {}) {
  const automation = doc.toObject ? doc.toObject() : doc;
  const info = triggerInfo(automation.trigger?.type);
  return {
    id: String(automation._id),
    name: automation.name,
    description: automation.description ?? '',
    brand: automation.brand,
    brandLabel: brandLabel(automation.brand),
    trigger: {
      type: automation.trigger.type,
      label: info?.label ?? automation.trigger.type,
      group: info?.group ?? null,
      availability: info?.availability ?? null,
      config: triggerConfig(automation.trigger.type, automation.trigger.config),
    },
    steps: automation.steps ?? [],
    quietHours: automation.quietHours,
    frequency: automation.frequency,
    status: automation.status,
    mode: automation.mode,
    version: automation.version,
    approval: {
      state: automation.approval?.state ?? 'none',
      version: automation.approval?.version ?? null,
      current:
        automation.approval?.state === 'approved' && automation.approval?.version === automation.version,
      requestedBy: automation.approval?.requestedBy?.name ?? null,
      requestedAt: automation.approval?.requestedAt ?? null,
      decidedBy: automation.approval?.decidedBy?.name ?? null,
      decidedAt: automation.approval?.decidedAt ?? null,
      note: automation.approval?.note ?? null,
    },
    activatedAt: automation.activatedAt,
    activatedBy: automation.activatedBy?.name ?? null,
    pausedAt: automation.pausedAt,
    pauseReason: automation.pauseReason,
    archivedAt: automation.archivedAt,
    createdBy: automation.createdBy?.name ?? null,
    updatedBy: automation.updatedBy?.name ?? null,
    createdAt: automation.createdAt,
    updatedAt: automation.updatedAt,
    counters: automation.stats ?? {},
    ...(stats && { stats }),
    ...(actor && {
      history: (automation.history ?? [])
        .slice(-30)
        .reverse()
        .map((entry) => ({
          at: entry.at,
          by: entry.by?.name ?? null,
          action: entry.action,
          note: entry.note,
          version: entry.version,
        })),
    }),
  };
}

// ---- Numbers ----

const emptyStats = () => ({
  triggered: 0,
  sent: 0,
  delivered: 0,
  read: 0,
  failed: 0,
  unconfirmed: 0,
  skipped: 0,
  dryRun: 0,
  // Rate × messages sent, and how many of them had no rate (not in the sum).
  estimatedCost: 0,
  costUnknown: 0,
  // Delivered messages Meta calls chargeable × the rate they were sent at; how many had no rate, and
  // how many delivered ones Meta hasn't reported on.
  recordedCost: 0,
  recordedUnknown: 0,
  unreported: 0,
});

function rangeOf({ from, to } = {}) {
  const range = {};
  if (from) range.$gte = new Date(/^\d{4}-\d{2}-\d{2}$/.test(from) ? `${from}T00:00:00+05:30` : from);
  if (to) range.$lte = new Date(/^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to}T23:59:59.999+05:30` : to);
  return Object.keys(range).length ? range : null;
}

/** Message and journey numbers per automation id (Map), within an optional date range. */
async function statsFor(ids, range) {
  const out = new Map(ids.map((id) => [String(id), emptyStats()]));
  if (ids.length === 0) return out;
  const sendMatch = { automation: { $in: ids }, ...(range && { at: range }) };
  const settings = await loadSettings();
  const [sends, runs] = await Promise.all([
    WhatsAppAutomationSend.aggregate([
      { $match: sendMatch },
      {
        $group: {
          _id: {
            automation: '$automation',
            status: '$status',
            dryRun: '$dryRun',
            category: '$template.category',
            billable: '$billable',
            pricingType: '$pricingType',
            pricingCategory: '$pricingCategory',
            rate: '$rate',
            market: '$market',
          },
          at: { $max: '$at' },
          count: { $sum: 1 },
          estimate: { $sum: { $ifNull: ['$estimate', 0] } },
          noEstimate: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$estimate', null] }, null] }, 1, 0] } },
        },
      },
    ]),
    WhatsAppAutomationRun.aggregate([
      { $match: { automation: { $in: ids }, ...(range && { createdAt: range }) } },
      { $group: { _id: '$automation', count: { $sum: 1 } } },
    ]),
  ]);
  for (const row of runs) out.get(String(row._id)).triggered = row.count;
  for (const row of sends) {
    const stats = out.get(String(row._id.automation));
    const { status, dryRun, category, billable, pricingType, pricingCategory, rate, market } = row._id;
    if (dryRun) {
      if (status === SEND_STATUSES.DRY_RUN) stats.dryRun += row.count;
      else if (status === SEND_STATUSES.SKIPPED) stats.skipped += row.count;
      continue;
    }
    if (SENT_LIKE.includes(status)) {
      stats.sent += row.count;
      stats.estimatedCost += row.estimate;
      stats.costUnknown += row.noEstimate;
    }
    if (DELIVERED_LIKE.includes(status)) {
      stats.delivered += row.count;
      // Meta charges for delivered messages only.
      const pricing = { type: pricingType, billable, category: pricingCategory };
      if (chargeOf(pricing) === null) stats.unreported += row.count;
      else {
        const each = calculatedCost({ pricing, category, rate, market, at: row.at }, settings);
        if (each === null) stats.recordedUnknown += row.count;
        else stats.recordedCost += each * row.count;
      }
    }
    if (status === SEND_STATUSES.READ) stats.read += row.count;
    if (status === SEND_STATUSES.FAILED) stats.failed += row.count;
    if (status === SEND_STATUSES.UNCONFIRMED) stats.unconfirmed += row.count;
    if (status === SEND_STATUSES.SKIPPED) stats.skipped += row.count;
  }
  for (const stats of out.values()) {
    stats.estimatedCost = roundInr(stats.estimatedCost);
    stats.recordedCost = roundInr(stats.recordedCost);
  }
  return out;
}

/**
 * Conversions where they can be measured, last touch within ATTRIBUTION_DAYS after a journey's
 * first message actually sent (dry runs never count): a lead marked Sale (sale total), or for order
 * journeys a new order from the same customer (order total). Only triggers that may send marketing
 * are measured; order updates aren't selling anything.
 */
async function attributionFor(ids, range) {
  const out = new Map(ids.map((id) => [String(id), { conversions: 0, revenue: 0, measured: false }]));
  if (ids.length === 0) return out;
  const automations = await WhatsAppAutomation.find({ _id: { $in: ids } })
    .select('trigger.type')
    .lean();
  const measured = automations.filter((automation) =>
    triggerInfo(automation.trigger.type)?.categories.includes('MARKETING'),
  );
  if (measured.length === 0) return out;
  for (const automation of measured) out.get(String(automation._id)).measured = true;
  const firsts = await WhatsAppAutomationSend.aggregate([
    {
      $match: {
        automation: { $in: measured.map((automation) => automation._id) },
        dryRun: false,
        status: { $in: SENT_LIKE },
        ...(range && { at: range }),
      },
    },
    { $sort: { at: 1 } },
    {
      $group: {
        _id: '$run',
        automation: { $first: '$automation' },
        at: { $first: '$at' },
        lead: { $first: '$lead' },
        customer: { $first: '$customer' },
        order: { $first: '$order' },
        brand: { $first: '$brand' },
        phoneHash: { $first: '$phoneHash' },
        trigger: { $first: '$trigger' },
      },
    },
    { $limit: 20_000 },
  ]);
  if (firsts.length === 0) return out;
  // Someone reminded about a cart often becomes a customer only with that order.
  const unknown = firsts.filter((row) => !row.customer && triggerInfo(row.trigger)?.subject === 'shopping');
  if (unknown.length) {
    const hashes = unknown.map((row) => row.phoneHash);
    const customers = await Customer.find({
      $or: [{ phoneHash: { $in: hashes } }, { altPhoneHash: { $in: hashes } }],
    })
      .select('phoneHash altPhoneHash')
      .lean();
    const idOf = new Map();
    for (const customer of customers) {
      if (customer.altPhoneHash) idOf.set(customer.altPhoneHash, customer._id);
    }
    for (const customer of customers) idOf.set(customer.phoneHash, customer._id);
    for (const row of unknown) row.customer = idOf.get(row.phoneHash) ?? null;
  }
  const leadIds = firsts.map((row) => row.lead).filter(Boolean);
  const customerIds = firsts.map((row) => row.customer).filter(Boolean);
  const minAt = new Date(Math.min(...firsts.map((row) => row.at.getTime())));
  const [leads, orders] = await Promise.all([
    leadIds.length
      ? Lead.find({ _id: { $in: leadIds }, 'sale.at': { $gte: minAt } })
          .select('sale.at sale.total')
          .lean()
      : [],
    customerIds.length
      ? Order.find({ customer: { $in: customerIds }, placedAt: { $gte: minAt }, cancelledAt: null })
          .select('customer brand placedAt total')
          .lean()
      : [],
  ]);
  const saleOf = new Map(leads.map((lead) => [String(lead._id), lead.sale]));
  const ordersOf = new Map();
  for (const order of orders) {
    const key = String(order.customer);
    if (!ordersOf.has(key)) ordersOf.set(key, []);
    ordersOf.get(key).push(order);
  }
  for (const row of firsts) {
    const result = out.get(String(row.automation));
    const start = row.at.getTime();
    const end = start + ATTRIBUTION_DAYS * DAY;
    const sale = row.lead ? saleOf.get(String(row.lead)) : null;
    if (sale && sale.at.getTime() > start && sale.at.getTime() <= end) {
      result.conversions += 1;
      result.revenue += sale.total ?? 0;
      continue;
    }
    const order = (row.customer ? (ordersOf.get(String(row.customer)) ?? []) : []).find(
      (candidate) =>
        String(candidate._id) !== String(row.order) &&
        candidate.brand === row.brand &&
        candidate.placedAt.getTime() > start &&
        candidate.placedAt.getTime() <= end,
    );
    if (order) {
      result.conversions += 1;
      result.revenue += order.total ?? 0;
    }
  }
  for (const result of out.values()) result.revenue = Math.round(result.revenue);
  return out;
}

// ---- Lists ----

function listFilter(brands, query) {
  const filter = { brand: { $in: query.brand ? brands.filter((brand) => brand === query.brand) : brands } };
  if (query.status) filter.status = query.status;
  else filter.status = { $ne: S.ARCHIVED };
  if (query.status === 'all') delete filter.status;
  if (query.trigger) filter['trigger.type'] = query.trigger;
  if (query.q) filter.name = { $regex: escapeRegex(query.q), $options: 'i' };
  return filter;
}

export async function listAutomations(actor, query) {
  const brands = await automationBrandsFor(actor);
  const filter = listFilter(brands, query);
  const [total, docs] = await Promise.all([
    WhatsAppAutomation.countDocuments(filter),
    WhatsAppAutomation.find(filter).sort({ updatedAt: -1 }).skip(skipFor(query)).limit(query.limit).lean(),
  ]);
  const range = rangeOf(query);
  const ids = docs.map((doc) => doc._id);
  const [stats, attribution] = await Promise.all([statsFor(ids, range), attributionFor(ids, range)]);
  return {
    items: docs.map((doc) => ({
      ...automationDTO(doc, {
        stats: { ...stats.get(String(doc._id)), ...attribution.get(String(doc._id)) },
      }),
      steps: undefined,
      stepCount: sendSteps(doc.steps).length,
    })),
    pagination: paginationMeta(query, total),
  };
}

export async function automationSummary(actor, query) {
  const brands = await automationBrandsFor(actor);
  const scope = { brand: { $in: query.brand ? brands.filter((brand) => brand === query.brand) : brands } };
  const range = rangeOf(query);
  const docs = await WhatsAppAutomation.find(scope).select('_id status').lean();
  const byStatus = Object.fromEntries(Object.values(S).map((status) => [status, 0]));
  for (const doc of docs) byStatus[doc.status] += 1;
  const ids = docs.map((doc) => doc._id);
  const [stats, attribution] = await Promise.all([statsFor(ids, range), attributionFor(ids, range)]);
  const totals = emptyStats();
  let conversions = 0;
  let revenue = 0;
  let measured = false;
  for (const id of ids) {
    const row = stats.get(String(id));
    for (const key of Object.keys(totals)) totals[key] += row[key];
    const attributed = attribution.get(String(id));
    conversions += attributed.conversions;
    revenue += attributed.revenue;
    measured ||= attributed.measured;
  }
  totals.estimatedCost = roundInr(totals.estimatedCost);
  totals.recordedCost = roundInr(totals.recordedCost);
  return {
    serverMode: serverMode(),
    byStatus,
    totals: { ...totals, conversions, revenue, attributionMeasured: measured },
    attributionDays: ATTRIBUTION_DAYS,
  };
}

// ---- Building ----

function cleanBody(body, trigger) {
  const out = {};
  if (body.steps !== undefined) {
    const { steps, problems } = checkSteps(body.steps, { trigger });
    if (problems.length) {
      throw ApiError.badRequest('Some steps need attention.', {
        code: 'AUTOMATION_STEPS',
        details: problems.map((problem) => ({
          field: problem.stepId ? `steps.${problem.stepId}` : 'steps',
          message: problem.message,
        })),
      });
    }
    out.steps = steps;
  }
  if (body.quietHours !== undefined) out.quietHours = body.quietHours;
  if (body.frequency !== undefined) out.frequency = body.frequency;
  return out;
}

export async function createAutomation(actor, body, requestInfo) {
  await assertBrand(actor, body.brand);
  const info = triggerInfo(body.trigger.type);
  const automation = new WhatsAppAutomation({
    name: body.name,
    description: body.description ?? '',
    brand: body.brand,
    trigger: { type: body.trigger.type, config: triggerConfig(body.trigger.type, body.trigger.config) },
    quietHours: { enabled: info?.quietHoursDefault ?? true },
    ...cleanBody(body, body.trigger.type),
    createdBy: person(actor),
    updatedBy: person(actor),
  });
  pushHistory(automation, actor, 'created');
  await automation.save();
  await audit(
    actor,
    AUDIT_ACTIONS.WHATSAPP_AUTOMATION_CREATE,
    automation,
    { trigger: body.trigger.type },
    requestInfo,
  );
  return automationDTO(automation, { actor });
}

export async function updateAutomation(actor, id, body, requestInfo) {
  const automation = await loadAutomation(actor, id);
  if (!EDITABLE.includes(automation.status)) {
    throw ApiError.conflict(
      automation.status === S.ACTIVE
        ? 'Pause the automation before changing it.'
        : 'Archived automations can’t be changed.',
      { code: 'AUTOMATION_NOT_EDITABLE' },
    );
  }
  const trigger = body.trigger?.type ?? automation.trigger.type;
  const changes = {};
  if (body.name !== undefined && body.name !== automation.name) {
    changes.name = { from: automation.name, to: body.name };
    automation.name = body.name;
  }
  if (body.description !== undefined) automation.description = body.description;
  const content = cleanBody(body, trigger);
  let behaviour = false;
  if (body.trigger) {
    automation.trigger = { type: trigger, config: triggerConfig(trigger, body.trigger.config) };
    behaviour = true;
    changes.trigger = trigger;
  }
  for (const [key, value] of Object.entries(content)) {
    automation[key] = value;
    behaviour = true;
    changes[key] = 'changed';
  }
  if (behaviour) {
    automation.version += 1;
    const wasRunning = automation.status === S.PAUSED;
    automation.status = S.DRAFT;
    automation.mode = null;
    automation.approval = { state: 'none' };
    pushHistory(
      automation,
      actor,
      'edited',
      wasRunning ? 'Changed while paused: its journeys were ended and it needs approval again.' : null,
    );
    if (wasRunning) await cancelRuns({ automation: automation._id }, 'automation_changed');
    forgetActiveAutomations();
  }
  automation.updatedBy = person(actor);
  await automation.save();
  await audit(
    actor,
    AUDIT_ACTIONS.WHATSAPP_AUTOMATION_UPDATE,
    automation,
    { ...changes, version: automation.version },
    requestInfo,
  );
  return getAutomation(actor, automation._id);
}

export async function duplicateAutomation(actor, id, requestInfo) {
  const source = await loadAutomation(actor, id);
  const copy = new WhatsAppAutomation({
    name: `${source.name} (copy)`.slice(0, 120),
    description: source.description,
    brand: source.brand,
    trigger: source.trigger,
    steps: source.steps,
    quietHours: source.quietHours,
    frequency: source.frequency,
    createdBy: person(actor),
    updatedBy: person(actor),
  });
  pushHistory(copy, actor, 'created', `Copied from “${source.name}”`);
  await copy.save();
  await audit(
    actor,
    AUDIT_ACTIONS.WHATSAPP_AUTOMATION_CREATE,
    copy,
    { copiedFrom: String(source._id) },
    requestInfo,
  );
  return automationDTO(copy, { actor });
}

// ---- Readiness ----

/** What switching it on (as `mode`) needs, each with ok and a message. */
async function readiness(automation, mode) {
  const checks = [];
  const add = (key, ok, message) => checks.push({ key, ok: Boolean(ok), message });
  const settings = await loadAutomationSettings();
  const info = triggerInfo(automation.trigger.type);
  add(
    'trigger',
    isAvailable(automation.trigger.type),
    info?.availability === AVAILABILITY.AVAILABLE
      ? `${info.label} is available.`
      : `${info?.label ?? 'This trigger'} isn’t available: ${info?.needs ?? ''}`,
  );
  const { problems } = checkSteps(automation.steps, {
    trigger: automation.trigger.type,
    forActivation: true,
  });
  add('steps', problems.length === 0, problems.length ? problems[0].message : 'Steps are complete.');
  for (const step of sendSteps(automation.steps)) {
    const row = step.send.templateId
      ? await WhatsAppTemplate.findOne({ _id: step.send.templateId, brand: automation.brand })
          .select('name status category')
          .lean()
      : null;
    const category = String(row?.category ?? '').toUpperCase();
    add(
      `template:${step.id}`,
      row?.status === 'APPROVED' && info?.categories.includes(category),
      !row
        ? 'A send step’s template is missing.'
        : row.status !== 'APPROVED'
          ? `“${row.name}” isn’t approved by Meta.`
          : !info?.categories.includes(category)
            ? `“${row.name}” is ${category.toLowerCase()}; this trigger allows ${info?.categories.join(' or ').toLowerCase()}.`
            : `“${row.name}” is approved (${category.toLowerCase()}).`,
    );
  }
  add(
    'approval',
    automation.approval?.state === 'approved' && automation.approval.version === automation.version,
    automation.approval?.state === 'approved' && automation.approval.version === automation.version
      ? `Approved by ${automation.approval.decidedBy?.name ?? 'someone'}.`
      : 'Needs approval of this version.',
  );
  if (info?.subject === 'shopping') {
    const feeds = shoppingFeeds(automation.brand);
    const label = brandLabel(automation.brand);
    add(
      'checkouts',
      feeds.checkouts,
      feeds.checkouts
        ? `${label}’s store is set to send its checkouts.`
        : `${label}’s checkouts don’t reach the CRM yet (SHOPIFY_CHECKOUT_STORES on the server).`,
    );
    if (automation.trigger.type !== 'abandoned_checkout') {
      add(
        'website',
        feeds.website,
        feeds.website
          ? `${label}’s website is set to send shopping events.`
          : `${label}’s website doesn’t send shopping events yet (STOREFRONT_TRACKING_KEYS and the pixel).`,
      );
    }
  }
  const suggests = sendSteps(automation.steps).some((step) =>
    Object.values(step.send.mapping ?? {}).some((value) => isSuggestion(value.source)),
  );
  if (suggests) {
    const label = brandLabel(automation.brand);
    const allowed = canSuggest(automation);
    const offers = allowed ? await suggestionsOf(automation.brand) : [];
    add(
      'suggestions',
      offers.length,
      offers.length
        ? `Suggests the first of these a person hasn’t bought: ${offers.map((offer) => offer.label).join(', ')}.`
        : allowed
          ? `${label}’s store has no products to suggest in the CRM.`
          : `This automation can’t suggest products: only cross-sell and win-back can, for ${Object.keys(CROSS_SELL).map(brandLabel).join(', ')}.`,
    );
  }
  if (automation.trigger.type === 'order_delivered') {
    const label = brandLabel(automation.brand);
    const on = deliveriesFrom(automation.brand);
    add(
      'deliveries',
      on,
      on
        ? `The CRM asks ${label}’s store which orders were delivered.`
        : `The CRM doesn’t ask ${label}’s store about deliveries yet (SHOPIFY_DELIVERY_STORES on the server).`,
    );
    const seen = await Order.exists({
      brand: automation.brand,
      deliveredAt: { $gte: new Date(Date.now() - DELIVERIES_SEEN_DAYS * DAY) },
    });
    add(
      'deliveries_seen',
      seen,
      seen
        ? `${label}’s store reports deliveries.`
        : `${label}’s store reported no delivery in ${DELIVERIES_SEEN_DAYS} days, so nobody would get this message: orders have to be marked delivered in Shopify, by the courier or by hand.`,
    );
  }
  const server = serverMode();
  if (mode === AUTOMATION_MODES.LIVE) {
    add(
      'server',
      server === 'live',
      server === 'live'
        ? 'This server may send.'
        : `This server doesn’t send automations (WHATSAPP_AUTOMATIONS_MODE=${server}).`,
    );
    const profile = await automationProfile(automation.brand);
    add(
      'profile',
      !profile.problem,
      profile.problem
        ? `${brandLabel(automation.brand)} doesn’t send on its own (independent) Messaging account, so it can’t send automations.`
        : `${brandLabel(automation.brand)} sends on its own Messaging account.`,
    );
    const cleared = convertwayCleared(settings, automation.brand, automation.trigger.type);
    add(
      'convertway',
      cleared,
      cleared
        ? `ConvertWay checked by ${cleared.by?.name ?? 'someone'}: “${cleared.note}”.`
        : `Confirm in Settings that ConvertWay doesn’t send this automated message for ${brandLabel(automation.brand)}.`,
    );
  } else {
    add(
      'server',
      server !== 'off',
      server !== 'off'
        ? 'This server runs automations (dry runs send nothing).'
        : 'Automations are off on this server (WHATSAPP_AUTOMATIONS_MODE=off).',
    );
  }
  add(
    'brand_switch',
    brandEnabled(settings, automation.brand),
    brandEnabled(settings, automation.brand)
      ? `${brandLabel(automation.brand)} is switched on for automations.`
      : `${brandLabel(automation.brand)} is switched off for automations (Settings). Journeys won’t start until it is on.`,
  );
  add(
    'trigger_switch',
    triggerEnabled(settings, automation.trigger.type),
    triggerEnabled(settings, automation.trigger.type)
      ? 'The trigger is switched on.'
      : 'The trigger is switched off (Settings). Journeys won’t start until it is on.',
  );
  const clash = await WhatsAppAutomation.findOne({
    _id: { $ne: automation._id },
    brand: automation.brand,
    'trigger.type': automation.trigger.type,
    status: { $in: [S.ACTIVE, S.PAUSED] },
  })
    .select('name')
    .lean();
  add(
    'overlap',
    !clash,
    clash
      ? `“${clash.name}” already uses this trigger for ${brandLabel(automation.brand)}. Archive it first (one per brand and trigger, so nobody gets two messages).`
      : 'No other automation uses this trigger for the brand.',
  );
  // Switches, and a store that reports no deliveries, only hold journeys back; everything else blocks.
  const blocking = checks.filter((check) => !check.ok && !HOLDS_BACK.includes(check.key));
  return { checks, ready: blocking.length === 0 };
}

export async function getAutomation(actor, id) {
  const automation = await loadAutomation(actor, id);
  const [stats, attribution] = await Promise.all([
    statsFor([automation._id], null),
    attributionFor([automation._id], null),
  ]);
  const [dry, live] = await Promise.all([
    readiness(automation, AUTOMATION_MODES.DRY_RUN),
    readiness(automation, AUTOMATION_MODES.LIVE),
  ]);
  const waiting = await WhatsAppAutomationRun.countDocuments({
    automation: automation._id,
    status: RUN_STATUSES.WAITING,
  });
  return {
    ...automationDTO(automation, {
      stats: { ...stats.get(String(automation._id)), ...attribution.get(String(automation._id)) },
      actor,
    }),
    waiting,
    readiness: { dryRun: dry, live },
    can: {
      edit: can(actor, PERMISSIONS.AUTOMATION_CREATE) && EDITABLE.includes(automation.status),
      submit: can(actor, PERMISSIONS.AUTOMATION_CREATE) && automation.status === S.DRAFT,
      approve: can(actor, PERMISSIONS.AUTOMATION_APPROVE) && automation.status === S.PENDING_APPROVAL,
      activate: can(actor, PERMISSIONS.AUTOMATION_ACTIVATE) && automation.status === S.APPROVED,
      pause: can(actor, PERMISSIONS.AUTOMATION_MANAGE) && automation.status === S.ACTIVE,
      resume: can(actor, PERMISSIONS.AUTOMATION_MANAGE) && automation.status === S.PAUSED,
      archive: can(actor, PERMISSIONS.AUTOMATION_MANAGE) && automation.status !== S.ARCHIVED,
      duplicate: can(actor, PERMISSIONS.AUTOMATION_CREATE),
      cancelRuns: can(actor, PERMISSIONS.AUTOMATION_MANAGE),
    },
  };
}

// ---- Approval and switching ----

export async function submitAutomation(actor, id, { note } = {}, requestInfo) {
  const automation = await loadAutomation(actor, id);
  if (automation.status !== S.DRAFT)
    throw ApiError.conflict('Only a draft can be sent for approval.', { code: 'AUTOMATION_STATE' });
  const { problems } = checkSteps(automation.steps, {
    trigger: automation.trigger.type,
    forActivation: true,
  });
  if (!isAvailable(automation.trigger.type)) {
    throw ApiError.badRequest(
      `${triggerInfo(automation.trigger.type)?.label} isn’t available yet: ${triggerInfo(automation.trigger.type)?.needs}`,
      {
        code: 'AUTOMATION_TRIGGER_UNAVAILABLE',
      },
    );
  }
  if (problems.length) {
    throw ApiError.badRequest('Finish the steps before sending it for approval.', {
      code: 'AUTOMATION_INCOMPLETE',
      details: problems.map((problem) => ({
        field: problem.stepId ? `steps.${problem.stepId}` : 'steps',
        message: problem.message,
      })),
    });
  }
  automation.status = S.PENDING_APPROVAL;
  automation.approval = {
    state: 'pending',
    version: automation.version,
    requestedBy: person(actor),
    requestedAt: new Date(),
    note: note ?? null,
  };
  pushHistory(automation, actor, 'submitted', note ?? null);
  await automation.save();
  await audit(
    actor,
    AUDIT_ACTIONS.WHATSAPP_AUTOMATION_APPROVAL,
    automation,
    { step: 'submitted', version: automation.version },
    requestInfo,
  );
  return getAutomation(actor, automation._id);
}

export async function decideAutomation(actor, id, { decision, note }, requestInfo) {
  const automation = await loadAutomation(actor, id);
  if (automation.status !== S.PENDING_APPROVAL)
    throw ApiError.conflict('This automation isn’t waiting for approval.', { code: 'AUTOMATION_STATE' });
  const settings = await loadAutomationSettings();
  const own = [automation.updatedBy?.id, automation.approval?.requestedBy?.id].filter(Boolean).map(String);
  if (decision === 'approve' && settings.separateApprover && own.includes(String(actor.id))) {
    throw ApiError.forbidden('Someone other than the person who built or sent it must approve it.', {
      code: 'AUTOMATION_OWN_APPROVAL',
    });
  }
  if (decision === 'reject' && !note)
    throw ApiError.badRequest('Say what needs to change.', { code: 'AUTOMATION_NOTE' });
  automation.status = decision === 'approve' ? S.APPROVED : S.DRAFT;
  automation.approval = {
    ...(automation.approval.toObject?.() ?? automation.approval),
    state: decision === 'approve' ? 'approved' : 'rejected',
    version: automation.version,
    decidedBy: person(actor),
    decidedAt: new Date(),
    note: note ?? null,
  };
  pushHistory(automation, actor, decision === 'approve' ? 'approved' : 'rejected', note ?? null);
  await automation.save();
  await audit(
    actor,
    AUDIT_ACTIONS.WHATSAPP_AUTOMATION_APPROVAL,
    automation,
    { step: decision, version: automation.version, note },
    requestInfo,
  );
  return getAutomation(actor, automation._id);
}

export async function activateAutomation(actor, id, { mode, confirm }, requestInfo) {
  const automation = await loadAutomation(actor, id);
  if (automation.status !== S.APPROVED)
    throw ApiError.conflict('Only an approved automation can be switched on.', { code: 'AUTOMATION_STATE' });
  if (!confirm)
    throw ApiError.badRequest('Confirm that you want to switch it on.', { code: 'AUTOMATION_CONFIRM' });
  const { checks, ready } = await readiness(automation, mode);
  if (!ready) {
    throw ApiError.conflict('It can’t be switched on yet.', {
      code: 'AUTOMATION_NOT_READY',
      details: checks
        .filter((check) => !check.ok)
        .map((check) => ({ field: check.key, message: check.message })),
    });
  }
  automation.status = S.ACTIVE;
  automation.mode = mode;
  automation.activatedAt = new Date();
  automation.activatedBy = person(actor);
  automation.pausedAt = null;
  automation.pauseReason = null;
  pushHistory(automation, actor, mode === AUTOMATION_MODES.LIVE ? 'activated_live' : 'activated_dry_run');
  await automation.save();
  forgetActiveAutomations();
  await audit(
    actor,
    AUDIT_ACTIONS.WHATSAPP_AUTOMATION_ACTIVATE,
    automation,
    { mode, version: automation.version },
    requestInfo,
  );
  return getAutomation(actor, automation._id);
}

export async function pauseAutomation(actor, id, { note } = {}, requestInfo) {
  const automation = await loadAutomation(actor, id);
  if (automation.status !== S.ACTIVE)
    throw ApiError.conflict('Only a running automation can be paused.', { code: 'AUTOMATION_STATE' });
  automation.status = S.PAUSED;
  automation.pausedAt = new Date();
  automation.pauseReason = note ? `Paused by ${actor.name}: ${note}` : `Paused by ${actor.name}`;
  pushHistory(automation, actor, 'paused', note ?? null);
  await automation.save();
  forgetActiveAutomations();
  await audit(
    actor,
    AUDIT_ACTIONS.WHATSAPP_AUTOMATION_CONTROL,
    automation,
    { step: 'pause', note },
    requestInfo,
  );
  return getAutomation(actor, automation._id);
}

export async function resumeAutomation(actor, id, requestInfo) {
  const automation = await loadAutomation(actor, id);
  if (automation.status !== S.PAUSED)
    throw ApiError.conflict('Only a paused automation can be resumed.', { code: 'AUTOMATION_STATE' });
  const { checks, ready } = await readiness(automation, automation.mode ?? AUTOMATION_MODES.DRY_RUN);
  if (!ready) {
    throw ApiError.conflict('It can’t be resumed yet.', {
      code: 'AUTOMATION_NOT_READY',
      details: checks
        .filter((check) => !check.ok)
        .map((check) => ({ field: check.key, message: check.message })),
    });
  }
  automation.status = S.ACTIVE;
  automation.pausedAt = null;
  automation.pauseReason = null;
  pushHistory(automation, actor, 'resumed');
  await automation.save();
  forgetActiveAutomations();
  // Journeys held while it was paused go now (each still checks it isn't too late).
  await WhatsAppAutomationRun.updateMany(
    {
      automation: automation._id,
      status: RUN_STATUSES.WAITING,
      nextAt: { $gt: new Date() },
      waitingOn: null,
    },
    { $set: { nextAt: new Date() } },
  );
  await audit(actor, AUDIT_ACTIONS.WHATSAPP_AUTOMATION_CONTROL, automation, { step: 'resume' }, requestInfo);
  return getAutomation(actor, automation._id);
}

export async function archiveAutomation(actor, id, { note } = {}, requestInfo) {
  const automation = await loadAutomation(actor, id);
  if (automation.status === S.ARCHIVED) return getAutomation(actor, automation._id);
  const cancelled = await cancelRuns({ automation: automation._id }, 'automation_changed');
  automation.status = S.ARCHIVED;
  automation.archivedAt = new Date();
  pushHistory(automation, actor, 'archived', note ?? null);
  await automation.save();
  forgetActiveAutomations();
  await audit(
    actor,
    AUDIT_ACTIONS.WHATSAPP_AUTOMATION_CONTROL,
    automation,
    { step: 'archive', cancelledJourneys: cancelled, note },
    requestInfo,
  );
  return getAutomation(actor, automation._id);
}

// ---- Journeys and failures ----

const lineText = (lines) =>
  lines.length ? `${lines[0].title}${lines.length > 1 ? ` and ${lines.length - 1} more` : ''}` : null;
const inr = (amount) => `₹${Math.round(amount).toLocaleString('en-IN')}`;

/** Who a shopping journey is about, and what they left. */
async function shoppingLabels(runs, showNames) {
  const ids = (key) => runs.map((run) => run[key]).filter(Boolean);
  const [checkouts, visitors] = await Promise.all([
    ids('checkout').length
      ? ShopifyCheckout.find({ _id: { $in: ids('checkout') } })
          .select('name items.title total')
          .lean()
      : [],
    ids('visitor').length
      ? StorefrontVisitor.find({ _id: { $in: ids('visitor') } })
          .select('name phoneHash')
          .lean()
      : [],
  ]);
  const records = new Map([...checkouts, ...visitors].map((record) => [String(record._id), record]));
  return (run) => {
    const record = records.get(String(run.checkout ?? run.visitor));
    const mine = record && (!record.phoneHash || record.phoneHash === run.phoneHash);
    const what = run.checkout
      ? record
        ? ['Checkout', lineText(record.items), inr(record.total)].filter(Boolean).join(' · ')
        : 'Checkout removed'
      : run.trigger === 'cart_reminder'
        ? 'Cart on the website'
        : 'Looked at a product';
    return {
      title: (showNames && mine && record.name) || run.phoneMasked || 'Shopper',
      detail: what,
      leadId: null,
    };
  };
}

/** Labels for journeys: lead names the viewer may see, customer names with customer.view. */
async function subjectLabels(actor, runs) {
  const leadIds = [
    ...new Set(
      runs
        .map((run) => run.lead)
        .filter(Boolean)
        .map(String),
    ),
  ];
  const orderIds = [
    ...new Set(
      runs
        .map((run) => run.order)
        .filter(Boolean)
        .map(String),
    ),
  ];
  const [leads, orders] = await Promise.all([
    leadIds.length
      ? Lead.find({ $and: [{ _id: { $in: leadIds } }, leadAccessFilter(actor)] })
          .select('name')
          .lean()
      : [],
    orderIds.length
      ? Order.find({ _id: { $in: orderIds } })
          .select('number customer total')
          .lean()
      : [],
  ]);
  const leadNames = new Map(leads.map((lead) => [String(lead._id), lead.name]));
  const showCustomers = can(actor, PERMISSIONS.CUSTOMER_VIEW);
  const customerIds = showCustomers ? orders.map((order) => order.customer).filter(Boolean) : [];
  const customers = new Map(
    (customerIds.length
      ? await Customer.find({ _id: { $in: customerIds } })
          .select('name')
          .lean()
      : []
    ).map((customer) => [String(customer._id), customer.name]),
  );
  const orderInfo = new Map(orders.map((order) => [String(order._id), order]));
  const shopping = await shoppingLabels(runs, showCustomers);
  return (run) => {
    if (run.subject === 'shopping') return shopping(run);
    if (run.subject === 'lead') {
      const name = run.lead ? leadNames.get(String(run.lead)) : null;
      return {
        title: name ?? run.phoneMasked ?? 'Lead',
        detail: name ? run.phoneMasked : 'Lead outside your access',
        leadId: name ? String(run.lead) : null,
      };
    }
    const order = run.order ? orderInfo.get(String(run.order)) : null;
    const customer = order?.customer ? customers.get(String(order.customer)) : null;
    return {
      title: customer ?? run.phoneMasked ?? 'Customer',
      detail: order ? `Order ${order.number}` : 'Order removed',
      leadId: null,
    };
  };
}

function journeyDTO(run, label) {
  return {
    id: String(run._id),
    trigger: run.trigger,
    triggerLabel: triggerInfo(run.trigger)?.label ?? run.trigger,
    subject: run.subject,
    who: label(run),
    phoneMasked: run.phoneMasked,
    status: run.status,
    stepId: run.stepId,
    nextAt: run.nextAt,
    endReason: run.endReason,
    endLabel: run.endReason
      ? (SKIP_REASONS[run.endReason] ?? (run.endReason === 'completed' ? 'Finished' : run.endReason))
      : null,
    dryRun: run.dryRun,
    eventAt: run.event?.at ?? null,
    createdAt: run.createdAt,
    endedAt: run.endedAt,
  };
}

export async function listRuns(actor, id, query) {
  const automation = await loadAutomation(actor, id);
  const filter = { automation: automation._id };
  if (query.status) filter.status = query.status;
  if (query.q) filter.phoneMasked = { $regex: `${escapeRegex(query.q.replace(/\D/g, ''))}$` };
  const [total, runs] = await Promise.all([
    WhatsAppAutomationRun.countDocuments(filter),
    WhatsAppAutomationRun.find(filter)
      .sort({ createdAt: -1 })
      .skip(skipFor(query))
      .limit(query.limit)
      .select('-journey')
      .lean(),
  ]);
  const label = await subjectLabels(actor, runs);
  return { items: runs.map((run) => journeyDTO(run, label)), pagination: paginationMeta(query, total) };
}

export async function getRun(actor, runId) {
  const run = await WhatsAppAutomationRun.findById(runId).lean();
  if (!run) throw ApiError.notFound('Journey not found');
  const automation = await loadAutomation(actor, run.automation);
  const label = await subjectLabels(actor, [run]);
  const sends = await WhatsAppAutomationSend.find({ run: run._id }).sort({ at: 1 }).lean();
  return {
    ...journeyDTO(run, label),
    automation: { id: String(automation._id), name: automation.name, brand: automation.brand },
    journey: (run.journey ?? []).map((entry) => ({
      at: entry.at,
      stepId: entry.stepId,
      type: entry.type,
      outcome: entry.outcome,
      detail: entry.detail,
    })),
    sends: sends.map((send) => ({
      id: String(send._id),
      stepId: send.stepId,
      status: send.status,
      skipReason: send.skipReason,
      skipLabel: send.skipReason ? (SKIP_REASONS[send.skipReason] ?? send.skipReason) : null,
      template: send.template,
      error: send.error,
      estimate: send.estimate,
      rate: send.rate ?? null,
      billable: send.billable,
      dryRun: send.dryRun,
      at: send.at,
      sentAt: send.sentAt,
      deliveredAt: send.deliveredAt,
      readAt: send.readAt,
      failedAt: send.failedAt,
    })),
  };
}

export async function cancelRun(actor, runId, requestInfo) {
  const run = await WhatsAppAutomationRun.findById(runId).lean();
  if (!run) throw ApiError.notFound('Journey not found');
  const automation = await loadAutomation(actor, run.automation);
  const cancelled = await cancelRuns({ _id: run._id }, 'stopped_by_staff');
  if (!cancelled)
    throw ApiError.conflict('This journey isn’t waiting, so there is nothing to stop.', {
      code: 'AUTOMATION_RUN_STATE',
    });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_AUTOMATION_RUN,
    target: { type: 'WhatsAppAutomationRun', id: String(run._id) },
    changes: { step: 'stopped', automation: automation.name },
    requestInfo,
  });
  return getRun(actor, runId);
}

export async function failureLog(actor, id, query) {
  const automation = await loadAutomation(actor, id);
  const match = {
    automation: automation._id,
    status: { $in: [SEND_STATUSES.FAILED, SEND_STATUSES.UNCONFIRMED, SEND_STATUSES.SKIPPED] },
    ...(rangeOf(query) && { at: rangeOf(query) }),
  };
  const [groups, total, recent] = await Promise.all([
    WhatsAppAutomationSend.aggregate([
      { $match: match },
      {
        $group: {
          _id: { status: '$status', reason: '$skipReason', code: '$error.code' },
          count: { $sum: 1 },
          title: { $first: '$error.title' },
          last: { $max: '$at' },
        },
      },
      { $sort: { count: -1 } },
      { $limit: 30 },
    ]),
    WhatsAppAutomationSend.countDocuments(match),
    WhatsAppAutomationSend.find(match).sort({ at: -1 }).skip(skipFor(query)).limit(query.limit).lean(),
  ]);
  const runs = await WhatsAppAutomationRun.find({ _id: { $in: recent.map((send) => send.run) } })
    .select('subject lead order checkout visitor trigger phoneHash phoneMasked')
    .lean();
  const label = await subjectLabels(actor, runs);
  const runOf = new Map(runs.map((run) => [String(run._id), run]));
  return {
    groups: groups.map((row) => ({
      status: row._id.status,
      reason: row._id.reason ?? null,
      code: row._id.code ?? null,
      label:
        row._id.status === SEND_STATUSES.SKIPPED
          ? (SKIP_REASONS[row._id.reason] ?? row._id.reason)
          : row._id.status === SEND_STATUSES.UNCONFIRMED
            ? SKIP_REASONS.unconfirmed
            : String(row.title ?? 'WhatsApp refused it').replace(/^\(#\d+\)\s*/, ''),
      count: row.count,
      last: row.last,
    })),
    items: recent.map((send) => {
      const run = runOf.get(String(send.run));
      return {
        id: String(send._id),
        runId: String(send.run),
        who: run ? label(run) : null,
        status: send.status,
        reason: send.skipReason ?? null,
        label: send.skipReason
          ? (SKIP_REASONS[send.skipReason] ?? send.skipReason)
          : (send.error?.title ?? null),
        code: send.error?.code ?? null,
        template: send.template?.name ?? null,
        dryRun: send.dryRun,
        at: send.at,
      };
    }),
    pagination: paginationMeta(query, total),
  };
}

// ---- Preview ----

async function shoppingSamples({ brand, trigger }) {
  if (trigger.type === 'abandoned_checkout') {
    const checkouts = await ShopifyCheckout.find({ brand, completedAt: null })
      .sort({ activityAt: -1 })
      .limit(10)
      .lean();
    return checkouts.map((checkout) => ({
      id: String(checkout._id),
      title: checkout.name || checkout.phoneMasked,
      detail: [lineText(checkout.items), inr(checkout.total)].filter(Boolean).join(' · '),
      at: checkout.activityAt,
    }));
  }
  const cart = trigger.type === 'cart_reminder';
  const visitors = await StorefrontVisitor.find({
    brand,
    ...(cart ? { 'cart.lines.0': { $exists: true } } : { browse: { $ne: null } }),
  })
    .sort({ lastSeenAt: -1 })
    .limit(10)
    .lean();
  return visitors.map((visitor) => ({
    id: String(visitor._id),
    title: visitor.name || visitor.phoneMasked,
    detail: cart ? `${visitor.cart.lines.length} in the cart` : 'Looked at a product',
    at: visitor.lastSeenAt,
  }));
}

/** Recent leads or orders of the brand, to preview with (only what the person may see). */
export async function previewSamples(actor, id) {
  const automation = await loadAutomation(actor, id);
  const subject = triggerInfo(automation.trigger.type)?.subject;
  if (subject === 'order') {
    if (!can(actor, PERMISSIONS.CUSTOMER_VIEW))
      return { kind: 'order', items: [], note: 'Previewing with an order needs access to customers.' };
    const orders = await Order.find({ brand: automation.brand, customer: { $ne: null } })
      .sort({ placedAt: -1 })
      .limit(10)
      .select('number total placedAt customer')
      .lean();
    const customers = new Map(
      (
        await Customer.find({ _id: { $in: orders.map((order) => order.customer) } })
          .select('name phoneMasked')
          .lean()
      ).map((customer) => [String(customer._id), customer]),
    );
    return {
      kind: 'order',
      items: orders.map((order) => ({
        id: String(order._id),
        title: `Order ${order.number}`,
        detail: [
          customers.get(String(order.customer))?.name,
          `₹${Math.round(order.total).toLocaleString('en-IN')}`,
        ]
          .filter(Boolean)
          .join(' · '),
        at: order.placedAt,
      })),
    };
  }
  if (subject === 'shopping') {
    if (!can(actor, PERMISSIONS.CUSTOMER_VIEW))
      return { kind: 'shopping', items: [], note: 'Previewing with a shopper needs access to customers.' };
    return { kind: 'shopping', items: await shoppingSamples(automation) };
  }
  const leads = await Lead.find({
    $and: [{ brand: automation.brand, isHistory: false }, leadAccessFilter(actor)],
  })
    .sort({ receivedAt: -1 })
    .limit(10)
    .select('name phoneMasked status receivedAt')
    .lean();
  return {
    kind: 'lead',
    items: leads.map((lead) => ({
      id: String(lead._id),
      title: lead.name,
      detail: `${lead.phoneMasked} · ${lead.status.replace('_', ' ')}`,
      at: lead.receivedAt,
    })),
  };
}

/**
 * What the journey would do for one real lead or order, right now: the path through the conditions,
 * each message filled in, and what would stop it (consent, values, quiet hours). Sends and saves
 * nothing (an Activity log entry records who previewed whom).
 */
export async function previewAutomation(actor, id, { kind, subjectId }, requestInfo) {
  const automation = await loadAutomation(actor, id);
  const info = triggerInfo(automation.trigger.type);
  const expected = ['order', 'shopping'].includes(info?.subject) ? info.subject : 'lead';
  if (kind !== expected)
    throw ApiError.badRequest(
      `Choose ${{ order: 'an order', shopping: 'a shopper', lead: 'a lead' }[expected]} to preview with.`,
      {
        code: 'AUTOMATION_PREVIEW',
      },
    );
  let run;
  if (kind === 'lead') {
    const lead = await findLeadInScope(actor, subjectId);
    if (lead.brand !== automation.brand)
      throw ApiError.badRequest(`That lead isn’t ${brandLabel(automation.brand)}’s.`, {
        code: 'AUTOMATION_PREVIEW',
      });
    run = {
      subject: 'lead',
      lead: lead._id,
      trigger: automation.trigger.type,
      createdAt: new Date(),
      event: {
        data: {
          to: lead.status,
          followUpAt: lead.nextFollowUpAt,
          anchor: lead.lastActivityAt ?? lead.statusChangedAt ?? lead.receivedAt,
        },
      },
    };
  } else if (kind === 'shopping') {
    if (!can(actor, PERMISSIONS.CUSTOMER_VIEW))
      throw ApiError.forbidden('Previewing with a shopper needs access to customers.');
    const checkout = automation.trigger.type === 'abandoned_checkout';
    const record = await (checkout ? ShopifyCheckout : StorefrontVisitor)
      .findOne({ _id: subjectId, brand: automation.brand })
      .lean();
    if (!record) throw ApiError.notFound('That shopper’s details are gone');
    run = {
      subject: 'shopping',
      [checkout ? 'checkout' : 'visitor']: record._id,
      trigger: automation.trigger.type,
      createdAt: new Date(),
      event: {
        data: { startedAt: record.startedAt ?? record.cart?.startedAt ?? record.browse?.at ?? new Date() },
      },
    };
  } else {
    if (!can(actor, PERMISSIONS.CUSTOMER_VIEW))
      throw ApiError.forbidden('Previewing with an order needs access to customers.');
    const order = await Order.findOne({ _id: subjectId, brand: automation.brand }).select('_id').lean();
    if (!order) throw ApiError.notFound('Order not found');
    run = {
      subject: 'order',
      order: order._id,
      trigger: automation.trigger.type,
      createdAt: new Date(),
      event: { data: {} },
    };
  }
  const subject = await loadSubject(run);
  const recipient = recipientOf(subject);
  const { first, map } = compile(automation.steps ?? []);
  const path = [];
  let stepId = first;
  let waited = 0;
  const now = Date.now();
  for (let guard = 0; stepId && guard < 60; guard += 1) {
    const entry = map.get(stepId);
    if (!entry) break;
    const { step } = entry;
    if (step.type === 'end') {
      path.push({ stepId, type: 'end' });
      break;
    }
    if (step.type === 'wait') {
      waited += WAIT_UNITS[step.wait.unit] * step.wait.amount;
      path.push({ stepId, type: 'wait', detail: `${step.wait.amount} ${step.wait.unit}` });
      stepId = entry.next;
      continue;
    }
    if (step.type === 'condition') {
      const values = await conditionValues(subject, run, step.condition.field);
      const yes = evaluate(step.condition, values);
      path.push({
        stepId,
        type: 'condition',
        outcome: yes ? 'yes' : 'no',
        value: values[step.condition.field] ?? null,
      });
      stepId = yes ? entry.yes : entry.no;
      continue;
    }
    const prepared = await prepareSend({ automation, step, subject, recipient });
    // The link back opens that person's checkout: the screen doesn't get its key.
    for (const button of prepared.preview?.buttons ?? []) if (button.url) button.url = redactLink(button.url);
    if (prepared.preview?.body) prepared.preview.body = redactLink(prepared.preview.body);
    const applies =
      stillApplies(run, subject) ??
      (subject?.kind === 'shopping' ? (await shoppingStops(run, subject))?.detail : null);
    const quiet = quietUntil(automation.quietHours, new Date(now + waited));
    path.push({
      stepId,
      type: 'send',
      template: prepared.template ?? null,
      preview: prepared.preview ?? null,
      estimate: prepared.estimate ?? null,
      skip: prepared.skip
        ? { reason: prepared.skip, label: prepared.message ?? SKIP_REASONS[prepared.skip] ?? prepared.skip }
        : null,
      notes: [
        ...(applies ? [`Right now this wouldn’t send: ${applies}`] : []),
        ...(quiet ? [`Due in quiet hours: it would wait until ${quiet.toISOString()}.`] : []),
      ],
    });
    stepId = entry.next;
  }
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_AUTOMATION_RUN,
    target: { type: 'WhatsAppAutomation', id: String(automation._id) },
    changes: { step: 'preview', subject: kind, subjectId: String(subjectId) },
    requestInfo,
  });
  return {
    subject: {
      kind,
      title:
        kind === 'order'
          ? `Order ${subject?.order?.number ?? ''}`
          : kind === 'lead'
            ? subject?.lead?.name
            : (recipient?.name ?? recipient?.phoneMasked),
      phoneMasked: recipient?.phoneMasked ?? null,
    },
    path,
    sendsNothing: true,
  };
}

// ---- Settings ----

export async function getAutomationSettings() {
  return automationSettingsDTO(await loadAutomationSettings({ fresh: true }));
}

/**
 * What each brand's store and website send for shopping reminders, and the code for the website
 * (only for people who manage automations). Reading it changes nothing anywhere.
 */
export async function shoppingSetup(actor) {
  const brands = await automationBrandsFor(actor);
  const manage = can(actor, PERMISSIONS.AUTOMATION_MANAGE);
  const keyOf = new Map([...config.storefront.trackingKeys].map(([key, brand]) => [brand, key]));
  return Promise.all(
    brands.map(async (brand) => {
      const [checkout, visitor] = await Promise.all([
        ShopifyCheckout.findOne({ brand }).sort({ seenAt: -1 }).select('seenAt').lean(),
        StorefrontVisitor.findOne({ brand }).sort({ lastSeenAt: -1 }).select('lastSeenAt').lean(),
      ]);
      const key = keyOf.get(brand);
      return {
        brand,
        label: brandLabel(brand),
        ...shoppingFeeds(brand),
        site: websiteOf(brand),
        lastCheckoutAt: checkout?.seenAt ?? null,
        lastEventAt: visitor?.lastSeenAt ?? null,
        pixelCode:
          manage && key
            ? buildPixelCode({ endpoint: config.storefront.trackingUrl, key, brandLabel: brandLabel(brand) })
            : null,
      };
    }),
  );
}
