/**
 * WhatsApp campaigns: drafts, the audience freeze, approval, launch and controls, analytics and
 * export. See docs/whatsapp-campaigns.md. The engine that sends is campaign.engine.js.
 *
 * Access:
 *   - Permissions: campaign.view / create / approve / launch / cancel (separate on purpose).
 *   - Brands: a person sees and works only campaigns of the brands their scope covers
 *     (all-scope: every brand; region: its teams' brands; team or own: their team's brand).
 *   - Leads: audiences are resolved with the person's own lead scope (the Audience module
 *     enforces it); recipient lists show a lead's name only to people who can open that lead.
 */
import { config } from '#config/env.js';
import { LEAD_BRANDS, LEAD_BRAND_KEYS, LEAD_SOURCE_INFO, LEAD_STATUS_INFO } from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { SCOPES } from '#constants/scopes.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { leadAccessFilter } from '#modules/lead/lead.access.js';
import { Lead } from '#modules/lead/lead.model.js';
import { Team } from '#modules/org/team.model.js';
import { teamsOf } from '#modules/user/user-teams.js';
import { User } from '#modules/user/user.model.js';
import { effectiveScope, hasPermission } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { encryptField } from '#utils/field-encryption.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { escapeRegex } from '#utils/string.js';
import {
  calculatedCost,
  chargeOf,
  CURRENCY,
  estimateAudience,
  HOME_MARKET,
  isRate,
  marketOfContact,
  marketOfPhone,
  rateAt,
  rateCategory,
  rateOverview,
  roundInr,
  UNKNOWN_MARKET,
} from '../pricing/pricing.service.js';
import { sendingBlock } from '../send-status.js';
import { profileFor, SENDING_MODES } from '../sending-profile.js';
import { HEADER_MEDIA } from '../template-compat.js';
import {
  listTemplateMedia,
  templateMediaFor,
  templateMediaLink,
  uploadTemplateMedia,
} from '../template-media.js';
import { connectedBrands } from '../whatsapp.service.js';
import {
  ACCEPTED_STATUSES,
  APPROVAL_STATUSES,
  CAMPAIGN_PURPOSES,
  CAMPAIGN_STATUSES,
  EXCLUSION_REASONS,
  RECIPIENT_STATUSES,
  WhatsAppCampaign,
  WhatsAppCampaignRecipient,
} from './campaign.model.js';
import { loadSettings, settingsDTO, updateSettings } from './campaign.settings.js';
import {
  mappingProblems,
  needsHeaderMedia,
  renderText,
  resolveValues,
  SOURCE_INFO,
} from './campaign.variables.js';
import { audienceProvider } from './providers/audience.js';
import { contentOf, templateProvider } from './providers/templates.js';

const S = CAMPAIGN_STATUSES;
const R = RECIPIENT_STATUSES;
const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const CATEGORY_FOR = { [CAMPAIGN_PURPOSES.MARKETING]: 'MARKETING', [CAMPAIGN_PURPOSES.UTILITY]: 'UTILITY' };
// A submit that takes longer than this is taken to have died with its server.
const FREEZE_LIMIT_MS = 10 * 60 * 1000;
const SAMPLE_SIZE = 3;
const MAX_SCHEDULE_DAYS = 90;

let kick = () => {};
/** The engine registers how to wake it (so a launch starts at once, not at the next tick). */
export function onCampaignLaunched(fn) {
  kick = fn;
}

// ---- Access ----

/** The brands whose campaigns this person may see and work. */
export async function campaignBrandsFor(actor) {
  const scope = effectiveScope(actor);
  if (scope === SCOPES.ALL) return [...LEAD_BRAND_KEYS];
  if (scope === SCOPES.REGION) {
    return (await Team.find({ region: actor.regionId, brand: { $ne: null } }).distinct('brand')).filter(
      Boolean,
    );
  }
  if (!actor.teamId) return [];
  const teams = await teamsOf(await User.findById(actor.id).select('team otherTeams').lean());
  return [...new Set(teams.map((team) => team.brand).filter(Boolean))];
}

async function assertBrand(actor, brand) {
  if (!(await campaignBrandsFor(actor)).includes(brand)) {
    throw ApiError.forbidden(`You can't run campaigns for ${brandLabel(brand)}.`, { code: 'CAMPAIGN_BRAND' });
  }
}

/** A campaign of one of the person's brands; others look missing (404). */
async function loadCampaign(actor, id) {
  const brands = await campaignBrandsFor(actor);
  const campaign = await WhatsAppCampaign.findOne({ _id: id, brand: { $in: brands } });
  if (!campaign) throw ApiError.notFound('Campaign not found');
  return campaign;
}

const can = (actor, permission) => hasPermission(actor, permission);

// ---- Server state ----

/** Why this server won't send campaigns right now, or null. */
export function liveBlock() {
  if (config.whatsapp.campaigns.mode !== 'off') return null;
  return {
    reason: 'sending_off',
    message: 'Campaign sending is switched off on this server (WHATSAPP_CAMPAIGNS_MODE=off).',
  };
}

/**
 * The brand's sending profile, if campaigns may use it: independent mode only (its own
 * Messaging account, never legacy or a partner's billing), valid, with an outbound number.
 */
export function campaignProfile(brand) {
  const profile = profileFor(brand);
  if (!profile || profile.mode !== SENDING_MODES.INDEPENDENT || !profile.valid) {
    return {
      problem: {
        reason: 'not_independent',
        message: `${brandLabel(brand)} doesn't send on its own Messaging account, so campaigns can't use it (only independent brands may broadcast).`,
      },
    };
  }
  if (!profile.phoneNumberId || !profile.messagingAccountId) {
    return {
      problem: {
        reason: 'config_invalid',
        message: `${brandLabel(brand)} has no outbound number or Messaging account set.`,
      },
    };
  }
  return { profile };
}

// ---- DTOs ----

const person = (user) => (user?._id ? { id: String(user._id), name: user.name } : null);
const POPULATE = [
  { path: 'createdBy', select: 'name' },
  { path: 'updatedBy', select: 'name' },
  { path: 'approval.requestedBy', select: 'name' },
  { path: 'approval.decidedBy', select: 'name' },
  { path: 'launched.by', select: 'name' },
  { path: 'paused.by', select: 'name' },
  { path: 'cancelled.by', select: 'name' },
];

const emptyStats = () => ({
  recipients: 0,
  pending: 0,
  sending: 0,
  sent: 0,
  delivered: 0,
  read: 0,
  failed: 0,
  unknown: 0,
  skipped: 0,
  cancelled: 0,
  // From Meta's delivery reports: delivered messages it charges for, and how many messages it has
  // reported on at all.
  billable: 0,
  priced: 0,
  // Charged, but in another category than the template's (at that category's rate).
  billableOther: 0,
  // Rupees: what went out or may have (the budget counts this), and the chargeable messages. Messages
  // without a known rate are counted, never added as 0.
  spentInr: 0,
  spentUnknown: 0,
  recordedInr: 0,
  recordedUnknown: 0,
});

// Sent, being sent, or no answer: money that is or may be spent.
const SPENT_STATUSES = [...ACCEPTED_STATUSES, R.SENDING, R.UNKNOWN];

/** Per-campaign counts from the send list. "sent" counts everything Meta accepted. */
export async function statsFor(campaignIds) {
  const rows = await WhatsAppCampaignRecipient.aggregate([
    { $match: { campaign: { $in: campaignIds } } },
    {
      $group: {
        _id: {
          campaign: '$campaign',
          status: '$status',
          billable: '$billable',
          type: '$pricingType',
          category: '$pricingCategory',
          market: '$market',
        },
        n: { $sum: 1 },
        // Each at the rate it was sent at.
        rated: { $sum: { $cond: [{ $gt: ['$rate', 0] }, 1, 0] } },
        inr: { $sum: { $ifNull: ['$rate', 0] } },
      },
    },
  ]);
  const [found, settings] = await Promise.all([
    WhatsAppCampaign.find({ _id: { $in: campaignIds } })
      .select('template.category cost launched')
      .lean(),
    loadSettings(),
  ]);
  const campaigns = new Map(found.map((campaign) => [String(campaign._id), campaign]));
  const stats = new Map(campaignIds.map((id) => [String(id), emptyStats()]));
  for (const row of rows) {
    const item = stats.get(String(row._id.campaign));
    if (!item) continue;
    item.recipients += row.n;
    const campaign = campaigns.get(String(row._id.campaign));
    // Launched before each recipient had their own rate: the campaign's one rate holds for all.
    const oneRate = !campaign?.cost?.rates && isRate(campaign?.cost?.rate) ? campaign.cost.rate : null;
    const amount = row.inr + (row.n - row.rated) * (oneRate ?? 0);
    const unknown = oneRate ? 0 : row.n - row.rated;
    if (SPENT_STATUSES.includes(row._id.status)) {
      item.spentInr += amount;
      item.spentUnknown += unknown;
    }
    const pricing = { type: row._id.type, billable: row._id.billable, category: row._id.category };
    const charge = chargeOf(pricing);
    if (charge !== null) item.priced += row.n;
    // Meta charges for delivered messages only.
    if (charge === 'charged' && (row._id.status === R.DELIVERED || row._id.status === R.READ)) {
      const category = campaign?.template?.category;
      if (!pricing.category || rateCategory(pricing.category) === rateCategory(category)) {
        item.billable += row.n;
        item.recordedInr += amount;
        item.recordedUnknown += unknown;
      } else {
        item.billableOther += row.n;
        const each = calculatedCost(
          { pricing, category, market: row._id.market, at: campaign?.launched?.at ?? new Date() },
          settings,
        );
        if (each === null) item.recordedUnknown += row.n;
        else item.recordedInr += each * row.n;
      }
    }
    if (ACCEPTED_STATUSES.includes(row._id.status)) item.sent += row.n;
    if (row._id.status === R.DELIVERED || row._id.status === R.READ) item.delivered += row.n;
    if (row._id.status === R.READ) item.read += row.n;
    if (!ACCEPTED_STATUSES.includes(row._id.status)) item[row._id.status] += row.n;
  }
  return stats;
}

const percent = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

/** When a draft would go out: its planned time, or now. */
const plannedAt = (schedule) =>
  schedule?.mode === 'later' && schedule.at && new Date(schedule.at) > new Date()
    ? new Date(schedule.at)
    : new Date();

/** People per rate card market from the last count (all unknown when counted by an older version). */
const countsOf = (campaign) => {
  const summary = campaign.audience?.summary;
  return summary?.markets ?? { [UNKNOWN_MARKET]: summary?.eligible ?? 0 };
};

function costView(campaign, stats, settings) {
  const launched = Boolean(campaign.launched?.at);
  const category = campaign.template?.category ?? CATEGORY_FOR[campaign.purpose];
  // Before launch: the rates of now (or of the day it is planned for). From launch: those kept then.
  const at = plannedAt(campaign.schedule);
  const now = rateAt({ category, market: HOME_MARKET, at }, settings);
  const rate = launched
    ? isRate(campaign.cost?.rate)
      ? {
          inr: campaign.cost.rate,
          source: campaign.cost.rateSource,
          note: campaign.cost.rateNote,
          updatedAt: campaign.cost.rateUpdatedAt,
        }
      : null
    : now;
  const planned = launched ? null : estimateAudience({ counts: countsOf(campaign), category, at }, settings);
  const rates = launched ? (campaign.cost?.rates ?? []) : planned.rates;
  const unpriced = launched ? (campaign.cost?.unpriced ?? 0) : planned.unpriced;
  return {
    currency: CURRENCY,
    category,
    // The rate for India; `rates` has every market on the list ({ market, count, inr, … }).
    rate: rate?.inr ?? null,
    rateSource: rate?.source ?? null,
    rateNote: rate?.note ?? null,
    rateUpdatedAt: rate?.updatedAt ?? null,
    rates,
    // People without a known rate: with any, there is no estimate and no budget can hold.
    unpriced,
    available: Boolean(rate) && unpriced === 0,
    estimate: launched ? (campaign.cost?.estimate ?? null) : planned.estimate,
    // What went out or may have (sent, being sent, no answer): the budget cap counts this.
    spent: stats.spentUnknown ? null : roundInr(stats.spentInr),
    // Delivered messages Meta calls chargeable, at the rate they were sent at. A calculation, never
    // what was billed: delivery reports carry no amounts (Meta's invoice does).
    recorded: launched && !campaign.dryRun ? roundInr(stats.recordedInr) : null,
    recordedUnknown: stats.recordedUnknown,
    billable: stats.billable,
    billableOther: stats.billableOther,
    // Of the messages sent, how many Meta has said "billable" or "not billable" about.
    priced: stats.priced,
    budgetCap: campaign.cost?.budgetCap ?? null,
    acknowledgedUnknown: Boolean(campaign.cost?.acknowledgedUnknown),
  };
}

function abilities(actor, campaign) {
  const draft = campaign.status === S.DRAFT;
  const approval = campaign.approval?.status;
  const current = campaign.approval?.version === campaign.version;
  return {
    edit: can(actor, PERMISSIONS.CAMPAIGN_CREATE) && draft,
    submit: can(actor, PERMISSIONS.CAMPAIGN_CREATE) && draft && approval !== APPROVAL_STATUSES.PENDING,
    approve: can(actor, PERMISSIONS.CAMPAIGN_APPROVE) && draft && approval === APPROVAL_STATUSES.PENDING,
    launch:
      can(actor, PERMISSIONS.CAMPAIGN_LAUNCH) && draft && approval === APPROVAL_STATUSES.APPROVED && current,
    pause: can(actor, PERMISSIONS.CAMPAIGN_LAUNCH) && campaign.status === S.RUNNING,
    resume: can(actor, PERMISSIONS.CAMPAIGN_LAUNCH) && campaign.status === S.PAUSED,
    unschedule: can(actor, PERMISSIONS.CAMPAIGN_LAUNCH) && campaign.status === S.SCHEDULED,
    cancel:
      can(actor, PERMISSIONS.CAMPAIGN_CANCEL) && [S.SCHEDULED, S.RUNNING, S.PAUSED].includes(campaign.status),
    discard: can(actor, PERMISSIONS.CAMPAIGN_CREATE) && draft,
    duplicate: can(actor, PERMISSIONS.CAMPAIGN_CREATE),
  };
}

function toDTO(actor, campaign, stats = emptyStats(), settings = null) {
  const c = campaign.toObject?.() ?? campaign;
  return {
    id: String(c._id),
    name: c.name,
    description: c.description,
    brand: c.brand,
    brandLabel: brandLabel(c.brand),
    purpose: c.purpose,
    status: c.status,
    version: c.version,
    step: c.step,
    // Meta's raw parts stay on the server; the screens use the read ones (header, body, buttons).
    template: c.template ? { ...c.template, components: undefined } : null,
    mappings: c.mappings,
    headerMedia: c.headerMedia ? { ...c.headerMedia, mediaId: String(c.headerMedia.mediaId) } : null,
    audience: {
      selection: c.audience?.selection ?? null,
      snapshot: c.audience?.snapshot ? String(c.audience.snapshot) : null,
      summary: c.audience?.summary ?? null,
      frozenAt: c.audience?.frozenAt ?? null,
      frozen: c.audience?.frozenVersion === c.version && Boolean(c.audience?.frozenAt),
      recipients: c.audience?.recipients ?? 0,
      columns: c.audience?.columns ?? [],
    },
    approval: {
      status: c.approval?.status ?? 'none',
      current: c.approval?.version === c.version,
      requestedBy: person(c.approval?.requestedBy),
      requestedAt: c.approval?.requestedAt ?? null,
      decidedBy: person(c.approval?.decidedBy),
      decidedAt: c.approval?.decidedAt ?? null,
      note: c.approval?.note ?? null,
    },
    schedule: c.schedule,
    cost: settings ? costView(c, stats, settings) : null,
    sending: { phoneNumberId: c.sending?.phoneNumberId ? `••••${c.sending.phoneNumberId.slice(-4)}` : null },
    dryRun: Boolean(c.dryRun),
    launched: { by: person(c.launched?.by), at: c.launched?.at ?? null },
    startedAt: c.startedAt,
    completedAt: c.completedAt,
    paused: {
      by: person(c.paused?.by),
      at: c.paused?.at ?? null,
      reason: c.paused?.reason ?? null,
      message: c.paused?.message ?? null,
    },
    cancelled: { by: person(c.cancelled?.by), at: c.cancelled?.at ?? null },
    failure: c.failure?.reason ? c.failure : null,
    stats: {
      ...stats,
      deliveryRate: percent(stats.delivered, stats.sent),
      readRate: percent(stats.read, stats.sent),
      failureRate: percent(stats.failed, stats.sent + stats.failed),
      progress: percent(stats.recipients - stats.pending - stats.sending, stats.recipients),
    },
    createdBy: person(c.createdBy),
    updatedBy: person(c.updatedBy),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    can: actor ? abilities(actor, c) : null,
  };
}

async function detailDTO(actor, id) {
  const campaign = await WhatsAppCampaign.findById(id).populate(POPULATE).lean();
  const stats = (await statsFor([campaign._id])).get(String(campaign._id));
  return toDTO(actor, campaign, stats, await loadSettings());
}

// ---- Meta (what the screens need) ----

/** The settings, with the rates really used now (`pricing`: Meta's card behind the business's own). */
export const settingsView = (settings) => ({ ...settingsDTO(settings), pricing: rateOverview(settings) });

export async function changeSettings(actor, body, requestInfo) {
  await updateSettings(actor, body, requestInfo);
  return settingsView(await loadSettings({ fresh: true }));
}

export async function campaignMeta(actor) {
  const brands = await campaignBrandsFor(actor);
  const connected = new Set(connectedBrands());
  const settings = await loadSettings();
  return {
    mode: config.whatsapp.campaigns.mode,
    liveBlock: liveBlock(),
    brands: brands.map((key) => {
      const { problem } = campaignProfile(key);
      return {
        key,
        label: brandLabel(key),
        connected: connected.has(key),
        canSend: !problem && connected.has(key),
        problem: problem?.message ?? null,
      };
    }),
    purposes: [
      { key: 'marketing', label: 'Marketing', category: 'MARKETING' },
      { key: 'utility', label: 'Utility', category: 'UTILITY' },
    ],
    statuses: Object.values(S),
    variableSources: SOURCE_INFO,
    // Per header kind: the file types and size WhatsApp takes.
    headerMedia: HEADER_MEDIA,
    exclusionReasons: EXCLUSION_REASONS,
    leadStatuses: LEAD_STATUS_INFO.filter((info) => !info.retired).map(({ key, label }) => ({ key, label })),
    leadSources: LEAD_SOURCE_INFO.map(({ key, label }) => ({ key, label })),
    settings: settingsView(settings),
    timezone: 'Asia/Kolkata',
  };
}

// ---- Templates ----

export async function listCampaignTemplates(actor, { brand, purpose }) {
  await assertBrand(actor, brand);
  const category = CATEGORY_FOR[purpose];
  const templates = await templateProvider.listApproved(brand);
  return templates
    .filter((template) => template.brand === brand && template.status === 'APPROVED')
    .filter((template) => !category || template.category === category)
    .map((template) => ({ ...template, components: undefined }));
}

/** The brand's header files (WhatsApp → Templates → files), to pick one for a campaign. */
export async function listCampaignMedia(actor, { brand, kind }) {
  await assertBrand(actor, brand);
  return listTemplateMedia(brand, { kind });
}

export async function campaignMediaLink(actor, mediaId, { brand }) {
  await assertBrand(actor, brand);
  return templateMediaLink(mediaId, brand);
}

/** Adds a header file for the brand (the same checks and store as on the Templates page). */
export async function uploadCampaignMedia(actor, { brand, ...file }, requestInfo) {
  await assertBrand(actor, brand);
  const item = await uploadTemplateMedia({ actor, brand, ...file });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_TEMPLATE_MEDIA,
    target: { type: 'WhatsAppTemplateMedia', id: item.id },
    changes: { added: item.filename, brand, for: 'campaign' },
    requestInfo,
  });
  return item;
}

// ---- Drafts ----

function bumpVersion(campaign, actor) {
  campaign.version += 1;
  campaign.updatedBy = actor.id;
  // Any change needs a new approval and a new send list.
  if (campaign.approval?.status !== APPROVAL_STATUSES.NONE) {
    campaign.approval = { status: APPROVAL_STATUSES.NONE, version: null };
  }
}

export async function createCampaign(actor, body, requestInfo) {
  await assertBrand(actor, body.brand);
  const campaign = await WhatsAppCampaign.create({
    name: body.name,
    description: body.description ?? '',
    brand: body.brand,
    purpose: body.purpose,
    step: 2,
    createdBy: actor.id,
    updatedBy: actor.id,
  });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_CAMPAIGN_CREATE,
    target: { type: 'WhatsAppCampaign', id: campaign._id },
    changes: { name: campaign.name, brand: campaign.brand, purpose: campaign.purpose },
    requestInfo,
  });
  return detailDTO(actor, campaign._id);
}

function assertDraft(campaign) {
  if (campaign.status !== S.DRAFT) {
    throw ApiError.conflict('Only a draft can be changed.', { code: 'CAMPAIGN_NOT_DRAFT' });
  }
}

/** Keeps only what the Audience module takes: no phones, no free-form data. */
function cleanSelection(selection) {
  if (!selection) return null;
  const filters = selection.leadFilters;
  return {
    leadFilters: filters
      ? {
          city: filters.city?.trim() || undefined,
          state: filters.state?.trim() || undefined,
          status: filters.status?.length ? filters.status : undefined,
          source: filters.source?.length ? filters.source : undefined,
          assignedTo: filters.assignedTo?.length ? filters.assignedTo : undefined,
          from: filters.from || undefined,
          to: filters.to || undefined,
        }
      : null,
    leadIds: [...new Set(selection.leadIds ?? [])],
    segmentIds: [...new Set(selection.segmentIds ?? [])],
    excludeSegmentIds: [...new Set(selection.excludeSegmentIds ?? [])],
    importIds: [...new Set(selection.importIds ?? [])],
  };
}

const selectionIsEmpty = (selection) =>
  !selection ||
  (!selection.leadFilters &&
    !selection.leadIds?.length &&
    !selection.segmentIds?.length &&
    !selection.importIds?.length);

export async function updateCampaign(actor, id, body, requestInfo) {
  const campaign = await loadCampaign(actor, id);
  assertDraft(campaign);
  const changed = [];
  for (const field of ['name', 'description']) {
    if (body[field] !== undefined && body[field] !== campaign[field]) {
      campaign[field] = body[field];
      changed.push(field);
    }
  }
  if (body.purpose !== undefined && body.purpose !== campaign.purpose) {
    campaign.purpose = body.purpose;
    changed.push('purpose');
    // A template of the other category can't stay.
    if (campaign.template && campaign.template.category !== CATEGORY_FOR[body.purpose]) {
      campaign.template = null;
      campaign.mappings = [];
      campaign.headerMedia = null;
      changed.push('template');
    }
  }
  if (body.templateId !== undefined) {
    if (body.templateId === null) {
      campaign.template = null;
      campaign.mappings = [];
      campaign.headerMedia = null;
    } else if (body.templateId !== campaign.template?.id) {
      const template = await templateProvider.getTemplate(campaign.brand, body.templateId);
      if (!template || template.brand !== campaign.brand || template.status !== 'APPROVED') {
        throw ApiError.badRequest(`This template isn't an approved ${brandLabel(campaign.brand)} template.`, {
          code: 'CAMPAIGN_TEMPLATE',
        });
      }
      if (template.category !== CATEGORY_FOR[campaign.purpose]) {
        throw ApiError.badRequest(
          `A ${campaign.purpose} campaign needs a ${CATEGORY_FOR[campaign.purpose].toLowerCase()} template.`,
          { code: 'CAMPAIGN_TEMPLATE_CATEGORY' },
        );
      }
      if (!template.supported) {
        throw ApiError.badRequest(`The CRM can’t send this template. ${template.problems.join(' ')}`, {
          code: 'CAMPAIGN_TEMPLATE',
        });
      }
      campaign.template = template;
      // Start from what the Templates page says fills each blank; the person can change any of it.
      campaign.mappings = template.suggestedMappings;
      campaign.headerMedia = null;
    }
    changed.push('template');
  }
  if (body.mappings !== undefined) {
    const variables = campaign.template?.variables ?? [];
    campaign.mappings = body.mappings.filter((mapping) =>
      variables.some((v) => v.part === mapping.part && v.key === mapping.key),
    );
    changed.push('mappings');
  }
  if (body.headerMedia !== undefined) {
    campaign.headerMedia = null;
    if (body.headerMedia?.mediaId) {
      // Only this brand's files are ever found.
      const file = await templateMediaFor(body.headerMedia.mediaId, campaign.brand);
      if (!needsHeaderMedia(campaign.template) || file.kind !== campaign.template.header.format) {
        throw ApiError.badRequest('This file doesn’t fit the template’s header.', {
          code: 'CAMPAIGN_HEADER_MEDIA',
        });
      }
      campaign.headerMedia = { mediaId: file._id, kind: file.kind, filename: file.filename };
    }
    changed.push('headerMedia');
  }
  if (body.selection !== undefined) {
    campaign.audience.selection = cleanSelection(body.selection);
    campaign.audience.summary = null;
    changed.push('audience');
  }
  if (body.budgetCap !== undefined) {
    campaign.cost.budgetCap = body.budgetCap;
    changed.push('budgetCap');
  }
  if (body.schedule !== undefined) {
    campaign.schedule = {
      mode: body.schedule.mode,
      at: body.schedule.mode === 'later' ? toUtc(body.schedule.at, body.schedule.timezone) : null,
      timezone: body.schedule.timezone ?? 'Asia/Kolkata',
    };
    changed.push('schedule');
  }
  if (body.step !== undefined) campaign.step = Math.max(campaign.step, body.step);
  // The step and the schedule (chosen at launch anyway) don't need a new approval.
  if (changed.some((field) => !['schedule', 'budgetCap'].includes(field))) bumpVersion(campaign, actor);
  else campaign.updatedBy = actor.id;
  await campaign.save();
  if (changed.length) {
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.WHATSAPP_CAMPAIGN_UPDATE,
      target: { type: 'WhatsAppCampaign', id: campaign._id },
      changes: { fields: changed, version: campaign.version },
      requestInfo,
    });
  }
  return detailDTO(actor, campaign._id);
}

export async function discardCampaign(actor, id, requestInfo) {
  const campaign = await loadCampaign(actor, id);
  assertDraft(campaign);
  await WhatsAppCampaignRecipient.deleteMany({ campaign: campaign._id });
  await campaign.deleteOne();
  await audienceProvider.forget(campaign.audience?.snapshot);
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_CAMPAIGN_UPDATE,
    target: { type: 'WhatsAppCampaign', id: campaign._id },
    changes: { event: 'discarded', name: campaign.name },
    requestInfo,
  });
}

export async function duplicateCampaign(actor, id, requestInfo) {
  const source = await loadCampaign(actor, id);
  const copy = await WhatsAppCampaign.create({
    name: `${source.name} (copy)`.slice(0, 120),
    description: source.description,
    brand: source.brand,
    purpose: source.purpose,
    template: source.template,
    mappings: source.mappings,
    headerMedia: source.headerMedia,
    audience: { selection: cleanSelection(source.audience?.selection) },
    cost: { budgetCap: source.cost?.budgetCap ?? null },
    step: 2,
    createdBy: actor.id,
    updatedBy: actor.id,
  });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_CAMPAIGN_CREATE,
    target: { type: 'WhatsAppCampaign', id: copy._id },
    changes: { duplicateOf: String(source._id), name: copy.name },
    requestInfo,
  });
  return detailDTO(actor, copy._id);
}

// ---- Audience ----

export async function audienceSegments(actor, id) {
  const campaign = await loadCampaign(actor, id);
  return audienceProvider.listSegments(actor, { brand: campaign.brand });
}

export async function audienceLeadSearch(actor, id, { q }) {
  const campaign = await loadCampaign(actor, id);
  return audienceProvider.searchLeads(actor, { brand: campaign.brand, q, limit: 20 });
}

/** Finished CSV / Excel imports of the brand (WhatsApp → Audience → Imports) to send to. */
export async function audienceImports(actor, id) {
  const campaign = await loadCampaign(actor, id);
  return audienceProvider.listImports(actor, { brand: campaign.brand });
}

/**
 * Goes through the people of an opened or fixed audience with our own last checks: the values for
 * each person (someone with a missing or refused one is left out). Calls `keep(batch)` with
 * [{ person, values }] and returns the campaign's summary and the first few as samples.
 */
/** The rate card's market of each contact: Map<contactId, market|null>. Most are Indian numbers. */
async function marketsOf(contacts) {
  const markets = new Map();
  const others = [];
  for (const { contactId, phoneMasked } of contacts) {
    const market = marketOfContact({ phoneMasked });
    if (market) markets.set(String(contactId), market);
    else others.push(contactId);
  }
  if (others.length) {
    const phones = await audienceProvider.phones(others);
    for (const contactId of others)
      markets.set(String(contactId), marketOfPhone(phones.get(String(contactId))));
  }
  return markets;
}

async function personalise(campaign, audience, keep = async () => {}) {
  const excluded = { ...audience.excluded };
  const markets = {};
  const samples = [];
  let eligible = 0;
  // Values are checked once every blank has a source (step 4). Before that (counting the audience
  // in step 3) nobody is left out for a value that hasn't been chosen yet; sending for approval
  // still refuses an incomplete mapping (assertComplete).
  const mapped =
    Boolean(campaign.template) &&
    (campaign.template.variables ?? []).every((v) =>
      (campaign.mappings ?? []).some((m) => m.part === v.part && m.key === v.key),
    );
  for await (const people of audience.people) {
    const batch = [];
    const marketOf = await marketsOf(
      people.map(({ contactId, phoneMasked }) => ({ contactId, phoneMasked })),
    );
    for (const person of people) {
      const { values, missing, invalid } = mapped
        ? resolveValues(campaign.template, campaign.mappings, person)
        : { values: {}, missing: [], invalid: [] };
      if (missing.length || invalid.length) {
        const reason = missing.length ? 'missing_variable' : 'invalid_variable';
        excluded[reason] = (excluded[reason] ?? 0) + 1;
        continue;
      }
      eligible += 1;
      const market = marketOf.get(String(person.contactId)) ?? null;
      markets[market ?? UNKNOWN_MARKET] = (markets[market ?? UNKNOWN_MARKET] ?? 0) + 1;
      batch.push({ person, values, market });
      if (campaign.template && samples.length < SAMPLE_SIZE) {
        samples.push({
          phoneMasked: person.phoneMasked,
          text: renderText(campaign.template, values),
          values,
        });
      }
    }
    if (batch.length) await keep(batch);
  }
  return {
    summary: {
      total: audience.total,
      eligible,
      markets,
      excluded,
      excludedTotal: Object.values(excluded).reduce((sum, n) => sum + n, 0),
    },
    samples,
  };
}

/** Counts and a few personalised samples, without building the send list. */
export async function previewAudience(actor, id) {
  const campaign = await loadCampaign(actor, id);
  if (selectionIsEmpty(campaign.audience?.selection)) {
    throw ApiError.badRequest('Choose who gets this campaign first.', { code: 'CAMPAIGN_NO_AUDIENCE' });
  }
  const settings = await loadSettings();
  const audience = await audienceProvider.open(actor, {
    brand: campaign.brand,
    selection: campaign.audience.selection,
    limit: settings.maxRecipients,
  });
  const { summary, samples } = await personalise(campaign, audience);
  const { columns } = audience;
  if (campaign.status === S.DRAFT) {
    await WhatsAppCampaign.updateOne(
      { _id: campaign._id, version: campaign.version },
      { $set: { 'audience.summary': summary, 'audience.columns': columns } },
    );
  }
  const category = campaign.template?.category ?? CATEGORY_FOR[campaign.purpose];
  const at = plannedAt(campaign.schedule);
  const costs = estimateAudience({ counts: summary.markets, category, at }, settings);
  return {
    summary,
    columns,
    samples,
    cost: {
      rate: rateAt({ category, market: HOME_MARKET, at }, settings)?.inr ?? null,
      rates: costs.rates,
      unpriced: costs.unpriced,
      estimate: costs.estimate,
      available: costs.estimate !== null,
    },
  };
}

function assertComplete(campaign) {
  const problems = mappingProblems(campaign.template, campaign.mappings, {
    columns: campaign.audience?.columns ?? [],
    headerMedia: campaign.headerMedia,
  });
  if (selectionIsEmpty(campaign.audience?.selection)) {
    problems.push({ field: 'audience', message: 'Choose who gets this campaign' });
  }
  if (problems.length > 0) {
    throw ApiError.badRequest('The campaign is not complete yet.', {
      code: 'CAMPAIGN_INCOMPLETE',
      details: problems,
    });
  }
}

/** Adds a batch of people to the send list. */
async function addRecipients(campaign, batch) {
  const docs = batch.map(({ person, values, market }) => ({
    campaign: campaign._id,
    brand: campaign.brand,
    contact: person.contactId,
    phoneHash: person.phoneHash,
    phoneMasked: person.phoneMasked,
    market,
    lead: person.leadId ?? null,
    consent: person.consent ?? null,
    valuesEnc: encryptField(JSON.stringify(values)),
  }));
  try {
    await WhatsAppCampaignRecipient.insertMany(docs, { ordered: false });
  } catch (error) {
    // A number twice: the unique index keeps one (the duplicate-send guard).
    const writeErrors = error.writeErrors ?? [];
    const onlyDuplicates =
      error.code === 11000 || writeErrors.every((item) => (item.code ?? item.err?.code) === 11000);
    if (!onlyDuplicates) throw error;
  }
}

/** People on the send list per market: { market: n }. */
async function recipientMarkets(filter) {
  // A list built before markets were kept, or a number that couldn't be read then.
  for (let after = null; ;) {
    const rows = await WhatsAppCampaignRecipient.find({
      ...filter,
      market: null,
      ...(after && { _id: { $gt: after } }),
    })
      .sort({ _id: 1 })
      .limit(1000)
      .select('contact phoneMasked')
      .lean();
    if (!rows.length) break;
    after = rows.at(-1)._id;
    const found = await marketsOf(
      rows.map(({ contact, phoneMasked }) => ({ contactId: contact, phoneMasked })),
    );
    const byMarket = Map.groupBy(rows, (row) => found.get(String(row.contact)) ?? null);
    for (const [market, group] of byMarket) {
      if (!market) continue;
      await WhatsAppCampaignRecipient.updateMany(
        { _id: { $in: group.map((row) => row._id) } },
        { $set: { market } },
      );
    }
  }
  const rows = await WhatsAppCampaignRecipient.aggregate([
    { $match: filter },
    { $group: { _id: { $ifNull: ['$market', UNKNOWN_MARKET] }, n: { $sum: 1 } } },
  ]);
  return Object.fromEntries(rows.map((row) => [row._id, row.n]));
}

/** Gives each person on the list the rate of their market (null when there is none). */
async function setRecipientRates(filter, rates) {
  for (const { market, inr } of rates)
    await WhatsAppCampaignRecipient.updateMany({ ...filter, market }, { $set: { rate: inr } });
}

/** "3 recipients (Other)": who has no known rate. */
const unpricedText = (costs) => {
  const where = costs.rates.filter((row) => row.inr === null).map((row) => row.market ?? 'country not known');
  return `${costs.unpriced} recipient${costs.unpriced === 1 ? '' : 's'} (${where.join(', ')})`;
};

/** Fills assertComplete's "column" check: the columns of the imports chosen now. */
async function columnsOf(actor, campaign) {
  const importIds = new Set(campaign.audience?.selection?.importIds ?? []);
  if (!importIds.size) return [];
  const imports = await audienceProvider.listImports(actor, { brand: campaign.brand, limit: 1000 });
  return [...new Set(imports.filter((item) => importIds.has(item.id)).flatMap((item) => item.columns))];
}

export async function submitForApproval(actor, id, requestInfo) {
  const campaign = await loadCampaign(actor, id);
  assertDraft(campaign);
  if (campaign.approval?.status === APPROVAL_STATUSES.PENDING) {
    throw ApiError.conflict('This campaign is already waiting for approval.', { code: 'CAMPAIGN_APPROVAL' });
  }
  if (!campaign.template) assertComplete(campaign);
  const template = await templateProvider.getTemplate(campaign.brand, campaign.template?.id);
  if (!template || template.status !== 'APPROVED') {
    throw ApiError.conflict('The template is no longer approved at WhatsApp. Choose another.', {
      code: 'CAMPAIGN_TEMPLATE',
    });
  }
  const settings = await loadSettings();
  if (!selectionIsEmpty(campaign.audience?.selection)) {
    campaign.audience.columns = await columnsOf(actor, campaign);
  }
  assertComplete(campaign);

  // One submit at a time (two presses would build the list twice at once).
  const now = new Date();
  const claimed = await WhatsAppCampaign.findOneAndUpdate(
    {
      _id: campaign._id,
      status: S.DRAFT,
      version: campaign.version,
      'approval.status': { $ne: APPROVAL_STATUSES.PENDING },
      $or: [
        { 'audience.freezingAt': null },
        { 'audience.freezingAt': { $lt: new Date(now.getTime() - FREEZE_LIMIT_MS) } },
      ],
    },
    { $set: { 'audience.freezingAt': now } },
  );
  if (!claimed) {
    throw ApiError.conflict('This campaign is being submitted or was changed. Reload it.', {
      code: 'CAMPAIGN_APPROVAL',
    });
  }
  const previous = campaign.audience?.snapshot ?? null;
  let summary;
  let count;
  let snapshotId = null;
  try {
    await WhatsAppCampaignRecipient.deleteMany({ campaign: campaign._id });
    const audience = await audienceProvider.freeze(
      actor,
      {
        brand: campaign.brand,
        selection: campaign.audience.selection,
        limit: settings.maxRecipients,
        campaignId: campaign._id,
      },
      requestInfo,
    );
    snapshotId = audience.snapshotId;
    ({ summary } = await personalise(campaign, audience, (batch) => addRecipients(campaign, batch)));
    count = await WhatsAppCampaignRecipient.countDocuments({ campaign: campaign._id });
    if (count === 0) {
      throw ApiError.badRequest('Nobody in this audience can be sent the campaign.', {
        code: 'CAMPAIGN_NO_RECIPIENTS',
        details: Object.entries(summary.excluded).map(([reason, n]) => ({
          field: reason,
          message: String(n),
        })),
      });
    }
    const costs = estimateAudience(
      {
        counts: await recipientMarkets({ campaign: campaign._id }),
        category: campaign.template.category,
        at: plannedAt(campaign.schedule),
      },
      settings,
    );
    // Only if nobody edited it while the list was built.
    const saved = await WhatsAppCampaign.updateOne(
      { _id: campaign._id, status: S.DRAFT, version: campaign.version },
      {
        $set: {
          'audience.columns': campaign.audience.columns,
          'audience.summary': summary,
          'audience.snapshot': snapshotId,
          'audience.frozenAt': new Date(),
          'audience.frozenBy': actor.id,
          'audience.frozenVersion': campaign.version,
          'audience.recipients': count,
          'audience.freezingAt': null,
          'cost.estimate': costs.estimate,
          'cost.unpriced': costs.unpriced,
          approval: {
            status: APPROVAL_STATUSES.PENDING,
            version: campaign.version,
            requestedBy: actor.id,
            requestedAt: new Date(),
          },
          step: 5,
        },
      },
    );
    if (saved.matchedCount === 0) {
      throw ApiError.conflict('The campaign was changed meanwhile. Submit it again.', {
        code: 'CAMPAIGN_STATE',
      });
    }
  } catch (error) {
    await WhatsAppCampaign.updateOne({ _id: campaign._id }, { $set: { 'audience.freezingAt': null } });
    await WhatsAppCampaignRecipient.deleteMany({ campaign: campaign._id });
    await audienceProvider.forget(snapshotId);
    throw error;
  }
  // The list an earlier version was submitted with (never launched) isn't needed any more.
  await audienceProvider.forget(previous);
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_CAMPAIGN_APPROVAL,
    target: { type: 'WhatsAppCampaign', id: campaign._id },
    changes: {
      event: 'submitted',
      version: campaign.version,
      recipients: count,
      excluded: summary.excluded,
      snapshot: snapshotId,
    },
    requestInfo,
  });
  return detailDTO(actor, campaign._id);
}

export async function decideApproval(actor, id, { decision, note }, requestInfo) {
  const campaign = await loadCampaign(actor, id);
  assertDraft(campaign);
  if (
    campaign.approval?.status !== APPROVAL_STATUSES.PENDING ||
    campaign.approval.version !== campaign.version
  ) {
    throw ApiError.conflict('This campaign is not waiting for approval.', { code: 'CAMPAIGN_APPROVAL' });
  }
  const settings = await loadSettings();
  const own = [campaign.createdBy, campaign.updatedBy, campaign.approval.requestedBy]
    .filter(Boolean)
    .map(String)
    .includes(String(actor.id));
  if (decision === 'approve' && settings.separateApprover && own) {
    throw ApiError.forbidden('Someone other than the person who built this campaign must approve it.', {
      code: 'CAMPAIGN_SELF_APPROVAL',
    });
  }
  if (decision === 'approve') {
    const template = await templateProvider.getTemplate(campaign.brand, campaign.template?.id);
    if (!template || template.status !== 'APPROVED') {
      throw ApiError.conflict('The template is no longer approved at WhatsApp.', {
        code: 'CAMPAIGN_TEMPLATE',
      });
    }
  }
  campaign.approval.status = decision === 'approve' ? APPROVAL_STATUSES.APPROVED : APPROVAL_STATUSES.REJECTED;
  campaign.approval.decidedBy = actor.id;
  campaign.approval.decidedAt = new Date();
  campaign.approval.note = note?.trim() || null;
  await campaign.save();
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_CAMPAIGN_APPROVAL,
    target: { type: 'WhatsAppCampaign', id: campaign._id },
    changes: {
      event: decision === 'approve' ? 'approved' : 'rejected',
      version: campaign.version,
      note: campaign.approval.note,
    },
    requestInfo,
  });
  return detailDTO(actor, campaign._id);
}

// ---- Time ----

/** "2026-12-30T10:00" in a time zone -> the UTC Date. */
export function toUtc(local, timezone = 'Asia/Kolkata') {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(local ?? ''));
  if (!match) throw ApiError.badRequest('Choose a date and time.', { code: 'CAMPAIGN_SCHEDULE' });
  let zone;
  try {
    zone = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    throw ApiError.badRequest('Unknown time zone.', { code: 'CAMPAIGN_SCHEDULE' });
  }
  const [, y, mo, d, h, mi] = match.map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  // The zone's offset at that moment (twice, for the rare change of offset in between).
  let utc = guess;
  for (let i = 0; i < 2; i += 1) {
    const parts = Object.fromEntries(zone.formatToParts(new Date(utc)).map((p) => [p.type, p.value]));
    const shown = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
    utc = guess - (shown - utc);
  }
  return new Date(utc);
}

// ---- Launch and controls ----

/**
 * Does the server's mode let this campaign send? Off stops everything. A live campaign needs live
 * mode; a dry run (decided at launch) runs in dry_run or live mode and never
 * reaches Meta.
 */
function modeProblem(campaign, launching) {
  const { mode } = config.whatsapp.campaigns;
  if (mode === 'off') return liveBlock();
  const dry = launching ? mode === 'dry_run' : campaign.dryRun;
  if (dry) return null;
  if (mode !== 'live') {
    return {
      reason: 'sending_off',
      message:
        'This server is in dry-run mode now, so it would not really send. Resume once it is live again.',
    };
  }
  return null;
}

/**
 * Everything that must hold before (and while) a campaign sends. Returns null or
 * { reason, message, final }; `final` problems fail the campaign instead of pausing it.
 */
export async function sendGate(campaign, { launching = false } = {}) {
  const mode = modeProblem(campaign, launching);
  if (mode) return { ...mode, final: false };
  const { profile, problem } = campaignProfile(campaign.brand);
  if (problem) return { ...problem, final: false };
  if (!launching) {
    const same =
      profile.phoneNumberId === campaign.sending.phoneNumberId &&
      profile.messagingAccountId === campaign.sending.messagingAccountId &&
      profile.fingerprint === campaign.sending.fingerprint;
    if (!same) {
      return {
        reason: 'profile_changed',
        message: `${brandLabel(campaign.brand)}'s sending settings changed after launch. Check them, then resume.`,
        final: false,
      };
    }
  }
  const blocked = await sendingBlock(profile.phoneNumberId, 'template');
  if (blocked) return { reason: 'sending_blocked', message: blocked.message, final: false };
  const template = await templateProvider.getTemplate(campaign.brand, campaign.template?.id);
  if (!template || template.brand !== campaign.brand) {
    return {
      reason: 'template_unavailable',
      message: 'The template no longer exists for this brand.',
      final: true,
    };
  }
  if (template.status === 'PAUSED') {
    return {
      reason: 'template_paused',
      message: 'WhatsApp paused this template (quality). Resume once it is active.',
      final: false,
    };
  }
  if (template.status !== 'APPROVED') {
    return {
      reason: 'template_unavailable',
      message: `The template is ${template.status.toLowerCase()} at WhatsApp.`,
      final: true,
    };
  }
  if (
    template.accountId !== profile.templateAccountId ||
    template.accountId !== campaign.template.accountId
  ) {
    return {
      reason: 'template_account',
      message: "The template doesn't belong to this brand's own template account.",
      final: true,
    };
  }
  if (contentOf(template) !== contentOf(campaign.template)) {
    return {
      reason: 'template_changed',
      message:
        'The template was edited at WhatsApp after this campaign was built, so customers would get a text nobody approved here. Duplicate the campaign to use the new text.',
      final: true,
    };
  }
  // The price and the budget were set for the category it had: Meta charges by the one it has now.
  if (rateCategory(template.category) !== rateCategory(campaign.template.category)) {
    return {
      reason: 'template_changed',
      message: `WhatsApp now treats this template as ${String(template.category ?? 'another category').toLowerCase()}, which costs differently from what was approved here. Duplicate the campaign to use it.`,
      final: true,
    };
  }
  return null;
}

async function assertLaunchable(actor, campaign, body) {
  if (campaign.status !== S.DRAFT)
    throw ApiError.conflict('This campaign was already launched.', { code: 'CAMPAIGN_STATE' });
  if (
    campaign.approval?.status !== APPROVAL_STATUSES.APPROVED ||
    campaign.approval.version !== campaign.version ||
    campaign.audience?.frozenVersion !== campaign.version
  ) {
    throw ApiError.conflict('This campaign needs an approval of its current version first.', {
      code: 'CAMPAIGN_APPROVAL',
    });
  }
  if (body.confirm !== true) {
    throw ApiError.badRequest('Confirm the launch.', { code: 'CAMPAIGN_CONFIRM' });
  }
  if (body.expectedRecipients !== campaign.audience.recipients) {
    throw ApiError.conflict('The number of recipients changed. Review the campaign again.', {
      code: 'CAMPAIGN_CONFIRM',
    });
  }
  const gate = await sendGate(campaign, { launching: true });
  if (gate)
    throw ApiError.conflict(gate.message, { code: 'CAMPAIGN_CANNOT_SEND', details: { reason: gate.reason } });
}

export async function launchCampaign(actor, id, body, requestInfo) {
  const campaign = await loadCampaign(actor, id);
  await assertLaunchable(actor, campaign, body);
  const settings = await loadSettings({ fresh: true });
  const budgetCap = body.budgetCap !== undefined ? body.budgetCap : (campaign.cost?.budgetCap ?? null);
  const later = body.schedule?.mode === 'later';
  let at = null;
  if (later) {
    at = toUtc(body.schedule.at, body.schedule.timezone);
    const ahead = at.getTime() - Date.now();
    if (ahead < 60_000)
      throw ApiError.badRequest('Choose a time at least a minute from now.', { code: 'CAMPAIGN_SCHEDULE' });
    if (ahead > MAX_SCHEDULE_DAYS * 86_400_000) {
      throw ApiError.badRequest(`Choose a time within ${MAX_SCHEDULE_DAYS} days.`, {
        code: 'CAMPAIGN_SCHEDULE',
      });
    }
  }
  const now = new Date();
  // The rates of the day it goes out, for the people actually on the list.
  const { category } = campaign.template;
  const recipients = { campaign: campaign._id };
  const costs = estimateAudience(
    { counts: await recipientMarkets(recipients), category, at: at ?? now },
    settings,
  );
  if (costs.unpriced && budgetCap !== null) {
    throw ApiError.badRequest(
      `There is no ${category.toLowerCase()} rate for ${unpricedText(costs)}, so a budget can't be kept. Set the rate in Rates and limits first, or leave them out.`,
      { code: 'CAMPAIGN_COST_UNKNOWN' },
    );
  }
  if (costs.unpriced && body.acknowledgeUnknownCost !== true) {
    throw ApiError.badRequest(
      `The cost can’t be estimated: no rate is known for ${unpricedText(costs)}. Confirm you want to send without an estimate.`,
      { code: 'CAMPAIGN_COST_UNKNOWN' },
    );
  }
  const rate = rateAt({ category, market: HOME_MARKET, at: at ?? now }, settings);
  await setRecipientRates(recipients, costs.rates);
  const { profile } = campaignProfile(campaign.brand);
  const updated = await WhatsAppCampaign.findOneAndUpdate(
    { _id: campaign._id, status: S.DRAFT, version: campaign.version },
    {
      $set: {
        status: later ? S.SCHEDULED : S.RUNNING,
        schedule: { mode: later ? 'later' : 'now', at, timezone: body.schedule?.timezone ?? 'Asia/Kolkata' },
        sending: {
          mode: profile.mode,
          phoneNumberId: profile.phoneNumberId,
          messagingAccountId: profile.messagingAccountId,
          templateAccountId: profile.templateAccountId,
          fingerprint: profile.fingerprint,
        },
        dryRun: config.whatsapp.campaigns.mode === 'dry_run',
        'cost.rate': rate?.inr ?? null,
        'cost.rateSource': rate?.source ?? null,
        'cost.rateNote': rate?.note ?? null,
        'cost.rateUpdatedAt': rate?.updatedAt ?? null,
        'cost.rates': costs.rates,
        'cost.estimate': costs.estimate,
        'cost.unpriced': costs.unpriced,
        'cost.budgetCap': budgetCap,
        'cost.acknowledgedUnknown': costs.unpriced > 0,
        'cost.reserved': 0,
        'cost.reservedInr': 0,
        launched: { by: actor.id, at: now },
        ...(!later && { startedAt: now }),
        failureStreak: 0,
      },
    },
    { returnDocument: 'after' },
  );
  if (!updated)
    throw ApiError.conflict('The campaign changed meanwhile. Review it again.', { code: 'CAMPAIGN_STATE' });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_CAMPAIGN_LAUNCH,
    target: { type: 'WhatsAppCampaign', id: campaign._id },
    changes: {
      event: later ? 'scheduled' : 'started',
      at: at ?? now,
      recipients: campaign.audience.recipients,
      estimate: updated.cost.estimate,
      budgetCap,
      dryRun: updated.dryRun,
    },
    requestInfo,
  });
  if (!later) kick();
  return detailDTO(actor, campaign._id);
}

async function control(actor, campaign, event, set, from, requestInfo, extra = {}) {
  const updated = await WhatsAppCampaign.findOneAndUpdate(
    { _id: campaign._id, status: { $in: from } },
    { $set: set },
    { returnDocument: 'after' },
  );
  if (!updated) throw ApiError.conflict(`The campaign can't be ${event} now.`, { code: 'CAMPAIGN_STATE' });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_CAMPAIGN_CONTROL,
    target: { type: 'WhatsAppCampaign', id: campaign._id },
    changes: { event, from: campaign.status, to: updated.status, ...extra },
    requestInfo,
  });
  return updated;
}

export async function pauseCampaign(actor, id, { note } = {}, requestInfo) {
  const campaign = await loadCampaign(actor, id);
  await control(
    actor,
    campaign,
    'paused',
    {
      status: S.PAUSED,
      paused: { by: actor.id, at: new Date(), reason: 'manual', message: note?.trim() || null },
    },
    [S.RUNNING],
    requestInfo,
  );
  return detailDTO(actor, campaign._id);
}

export async function resumeCampaign(actor, id, { budgetCap } = {}, requestInfo) {
  const campaign = await loadCampaign(actor, id);
  if (campaign.status !== S.PAUSED)
    throw ApiError.conflict("The campaign isn't paused.", { code: 'CAMPAIGN_STATE' });
  // Settings that changed on purpose (a new token…) are taken on again, after the same checks.
  const gate = await sendGate(campaign, { launching: true });
  if (gate)
    throw ApiError.conflict(gate.message, { code: 'CAMPAIGN_CANNOT_SEND', details: { reason: gate.reason } });
  if (campaign.dryRun !== (config.whatsapp.campaigns.mode === 'dry_run')) {
    throw ApiError.conflict(
      campaign.dryRun
        ? 'This was a dry run, and the server now sends for real. Duplicate the campaign to send it.'
        : 'This server is in dry-run mode now, so it would not really send. Resume it once it is live again.',
      { code: 'CAMPAIGN_CANNOT_SEND' },
    );
  }
  const cap = budgetCap !== undefined ? budgetCap : campaign.cost?.budgetCap;
  // Those still waiting go at the rates of now (a new rate card may have started while it was paused).
  const waiting = { campaign: campaign._id, status: R.PENDING };
  const costs = estimateAudience(
    { counts: await recipientMarkets(waiting), category: campaign.template.category },
    await loadSettings({ fresh: true }),
  );
  if (cap !== null && cap !== undefined) {
    const stats = (await statsFor([campaign._id])).get(String(campaign._id));
    if (costs.unpriced || stats.spentUnknown) {
      throw ApiError.badRequest(
        costs.unpriced
          ? `There is no ${campaign.template.category.toLowerCase()} rate for ${unpricedText(costs)}, so the budget can't be kept. Set the rate in Rates and limits, or resume without a budget.`
          : 'Some messages went out without a known rate, so the budget can’t be kept. Resume without a budget.',
        { code: 'CAMPAIGN_COST_UNKNOWN' },
      );
    }
    // As the engine counts it: sent, no answer (may have been charged), and one more.
    const next = Math.min(...costs.rates.map((row) => row.inr));
    if (costs.rates.length && stats.spentInr + next > cap + 1e-6) {
      throw ApiError.conflict('The budget is used up. Raise the budget to resume.', {
        code: 'CAMPAIGN_BUDGET',
      });
    }
  }
  await setRecipientRates(waiting, costs.rates);
  const { profile } = campaignProfile(campaign.brand);
  await control(
    actor,
    campaign,
    'resumed',
    {
      status: S.RUNNING,
      'cost.budgetCap': cap ?? null,
      sending: {
        mode: profile.mode,
        phoneNumberId: profile.phoneNumberId,
        messagingAccountId: profile.messagingAccountId,
        templateAccountId: profile.templateAccountId,
        fingerprint: profile.fingerprint,
      },
      failureStreak: 0,
      ...(!campaign.startedAt && { startedAt: new Date() }),
    },
    [S.PAUSED],
    requestInfo,
    { budgetCap: cap ?? null },
  );
  kick();
  return detailDTO(actor, campaign._id);
}

export async function unscheduleCampaign(actor, id, requestInfo) {
  const campaign = await loadCampaign(actor, id);
  await control(
    actor,
    campaign,
    'unscheduled',
    {
      status: S.DRAFT,
      schedule: { mode: 'now', at: null, timezone: campaign.schedule?.timezone ?? 'Asia/Kolkata' },
      launched: { by: null, at: null },
    },
    [S.SCHEDULED],
    requestInfo,
  );
  return detailDTO(actor, campaign._id);
}

export async function cancelCampaign(actor, id, { note } = {}, requestInfo) {
  const campaign = await loadCampaign(actor, id);
  await control(
    actor,
    campaign,
    'cancelled',
    { status: S.CANCELLED, cancelled: { by: actor.id, at: new Date() } },
    [S.SCHEDULED, S.RUNNING, S.PAUSED],
    requestInfo,
    { note: note?.trim() || null },
  );
  // Nobody else gets it. Messages already with Meta (sending) finish and are recorded.
  await WhatsAppCampaignRecipient.updateMany(
    { campaign: campaign._id, status: R.PENDING },
    { $set: { status: R.CANCELLED, nextAttemptAt: null } },
  );
  return detailDTO(actor, campaign._id);
}

// ---- Reading ----

export async function getCampaign(actor, id) {
  const campaign = await loadCampaign(actor, id);
  const detail = await detailDTO(actor, campaign._id);
  const [failures, skips, timeline] = await Promise.all([
    WhatsAppCampaignRecipient.aggregate([
      { $match: { campaign: campaign._id, status: R.FAILED } },
      {
        // One row per code: Meta words the same refusal differently on the API and on webhooks.
        $group: {
          _id: {
            code: '$error.code',
            kind: { $cond: [{ $eq: ['$error.kind', 'delivery'] }, 'recipient', '$error.kind'] },
          },
          title: { $first: '$error.title' },
          count: { $sum: 1 },
        },
      },
      { $sort: { count: -1 } },
      { $limit: 10 },
    ]),
    WhatsAppCampaignRecipient.aggregate([
      { $match: { campaign: campaign._id, status: R.SKIPPED } },
      { $group: { _id: '$skipReason', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    WhatsAppCampaignRecipient.aggregate([
      { $match: { campaign: campaign._id, sentAt: { $ne: null } } },
      {
        $group: {
          _id: { $dateTrunc: { date: '$sentAt', unit: 'hour', timezone: 'Asia/Kolkata' } },
          sent: { $sum: 1 },
          delivered: { $sum: { $cond: [{ $in: ['$status', ['delivered', 'read']] }, 1, 0] } },
          read: { $sum: { $cond: [{ $eq: ['$status', 'read'] }, 1, 0] } },
        },
      },
      { $sort: { _id: 1 } },
      { $limit: 24 * 14 },
    ]),
  ]);
  return {
    ...detail,
    failures: failures.map((row) => ({
      code: row._id.code ?? null,
      kind: row._id.kind ?? null,
      title: row.title ?? null,
      count: row.count,
    })),
    skips: skips.map((row) => ({
      reason: row._id,
      label: EXCLUSION_REASONS[row._id] ?? row._id,
      count: row.count,
    })),
    timeline: timeline.map((row) => ({
      at: row._id,
      sent: row.sent,
      delivered: row.delivered,
      read: row.read,
    })),
  };
}

function listFilter(brands, query) {
  const and = [{ brand: { $in: query.brand ? brands.filter((b) => b === query.brand) : brands } }];
  if (query.status) and.push({ status: query.status });
  if (query.purpose) and.push({ purpose: query.purpose });
  if (query.q) and.push({ name: new RegExp(escapeRegex(query.q.trim()), 'i') });
  if (query.from || query.to) {
    and.push({
      createdAt: {
        ...(query.from && { $gte: new Date(query.from) }),
        ...(query.to && { $lte: new Date(query.to) }),
      },
    });
  }
  return { $and: and };
}

export async function listCampaigns(actor, query) {
  const brands = await campaignBrandsFor(actor);
  const filter = listFilter(brands, query);
  const settings = await loadSettings();
  const [total, campaigns, all] = await Promise.all([
    WhatsAppCampaign.countDocuments(filter),
    WhatsAppCampaign.find(filter)
      .sort({ createdAt: -1 })
      .skip(skipFor(query))
      .limit(query.limit)
      .populate(POPULATE)
      .lean(),
    WhatsAppCampaign.find(filter)
      .select(
        '_id status purpose template.category cost dryRun launched audience.recipients audience.summary',
      )
      .lean(),
  ]);
  const stats = await statsFor(all.map((c) => c._id));
  const totals = { campaigns: total, byStatus: {}, recipients: 0, sent: 0, delivered: 0, read: 0, failed: 0 };
  let estimate = 0;
  let recorded = 0;
  let estimateMissing = 0;
  let recordedMissing = 0;
  for (const campaign of all) {
    const item = stats.get(String(campaign._id));
    totals.byStatus[campaign.status] = (totals.byStatus[campaign.status] ?? 0) + 1;
    totals.recipients += item.recipients || campaign.audience?.summary?.eligible || 0;
    totals.sent += item.sent;
    totals.delivered += item.delivered;
    totals.read += item.read;
    totals.failed += item.failed;
    const cost = costView(campaign, item, settings);
    if (cost.estimate === null) estimateMissing += 1;
    else estimate += cost.estimate;
    if (campaign.launched?.at && !campaign.dryRun) {
      recorded += cost.recorded;
      if (cost.recordedUnknown) recordedMissing += 1;
    }
  }
  totals.deliveryRate = percent(totals.delivered, totals.sent);
  totals.readRate = percent(totals.read, totals.sent);
  totals.cost = {
    currency: CURRENCY,
    estimate: roundInr(estimate),
    estimateMissing,
    recorded: roundInr(recorded),
    recordedMissing,
  };
  return {
    campaigns: campaigns.map((c) => toDTO(actor, c, stats.get(String(c._id)), settings)),
    totals,
    pagination: paginationMeta(query, total),
  };
}

const RECIPIENT_FILTERS = {
  sent: { status: { $in: ACCEPTED_STATUSES } },
  delivered: { status: { $in: ['delivered', 'read'] } },
  read: { status: 'read' },
  failed: { status: 'failed' },
  pending: { status: { $in: ['pending', 'sending'] } },
  unknown: { status: 'unknown' },
  skipped: { status: { $in: ['skipped', 'cancelled'] } },
};

export async function listRecipients(actor, id, query) {
  const campaign = await loadCampaign(actor, id);
  const filter = { campaign: campaign._id, ...(query.status && RECIPIENT_FILTERS[query.status]) };
  if (query.q) filter.phoneMasked = new RegExp(`${escapeRegex(query.q.replace(/\D/g, ''))}$`);
  const [total, rows] = await Promise.all([
    WhatsAppCampaignRecipient.countDocuments(filter),
    WhatsAppCampaignRecipient.find(filter)
      .sort({ _id: 1 })
      .skip(skipFor(query))
      .limit(query.limit)
      .select('-valuesEnc -phoneHash -attemptId')
      .lean(),
  ]);
  // A lead's name only for people who can open that lead.
  const leadIds = rows.map((row) => row.lead).filter(Boolean);
  const visible = leadIds.length
    ? await Lead.find({ $and: [{ _id: { $in: leadIds } }, leadAccessFilter(actor)] })
        .select('name')
        .lean()
    : [];
  const names = new Map(visible.map((lead) => [String(lead._id), lead.name]));
  return {
    recipients: rows.map((row) => ({
      id: String(row._id),
      phoneMasked: row.phoneMasked,
      lead:
        row.lead && names.has(String(row.lead))
          ? { id: String(row.lead), name: names.get(String(row.lead)) }
          : null,
      contactId: String(row.contact),
      consent: row.consent,
      status: row.status,
      attempts: row.attempts,
      sentAt: row.sentAt,
      deliveredAt: row.deliveredAt,
      readAt: row.readAt,
      failedAt: row.failedAt,
      error: row.error,
      skipReason: row.skipReason,
      skipLabel: row.skipReason ? (EXCLUSION_REASONS[row.skipReason] ?? row.skipReason) : null,
      billable: row.billable,
    })),
    pagination: paginationMeta(query, total),
  };
}

const istFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const ist = (date) => (date ? istFormat.format(date).replace(',', '') : '');
const csvCell = (value) => {
  const text = String(value ?? '');
  // No formulas in spreadsheets (=, +, -, @ at the start).
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** The recipient report as CSV (phones masked; times in IST). Audited. */
export async function exportRecipients(actor, id, requestInfo) {
  const campaign = await loadCampaign(actor, id);
  const header = [
    'Phone (masked)',
    'Lead',
    'Consent from',
    'Status',
    'Sent (IST)',
    'Delivered (IST)',
    'Read (IST)',
    'Failed (IST)',
    'Error code',
    'Error',
    'Not sent because',
    'Billable (reported by Meta)',
    'Category (reported by Meta)',
    'Pricing type (reported by Meta)',
    'Rate at sending (INR)',
  ];
  const lines = [header.map(csvCell).join(',')];
  const cursor = WhatsAppCampaignRecipient.find({ campaign: campaign._id })
    .sort({ _id: 1 })
    .select('-valuesEnc -phoneHash')
    .lean()
    .cursor({ batchSize: 1000 });
  const visibleCache = new Map();
  let batch = [];
  const flush = async () => {
    const leadIds = batch
      .map((row) => row.lead)
      .filter((leadId) => leadId && !visibleCache.has(String(leadId)));
    if (leadIds.length) {
      const visible = await Lead.find({ $and: [{ _id: { $in: leadIds } }, leadAccessFilter(actor)] })
        .select('name')
        .lean();
      for (const leadId of leadIds) visibleCache.set(String(leadId), null);
      for (const lead of visible) visibleCache.set(String(lead._id), lead.name);
    }
    for (const row of batch) {
      lines.push(
        [
          row.phoneMasked,
          row.lead ? (visibleCache.get(String(row.lead)) ?? '') : '',
          row.consent ?? '',
          row.status,
          ist(row.sentAt),
          ist(row.deliveredAt),
          ist(row.readAt),
          ist(row.failedAt),
          row.error?.code ?? '',
          row.error?.title ?? '',
          row.skipReason ? (EXCLUSION_REASONS[row.skipReason] ?? row.skipReason) : '',
          row.billable === null || row.billable === undefined ? '' : row.billable ? 'yes' : 'no',
          row.pricingCategory ?? '',
          row.pricingType ?? '',
          row.rate ?? '',
        ]
          .map(csvCell)
          .join(','),
      );
    }
    batch = [];
  };
  for await (const row of cursor) {
    batch.push(row);
    if (batch.length >= 1000) await flush();
  }
  await flush();
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_CAMPAIGN_EXPORT,
    target: { type: 'WhatsAppCampaign', id: campaign._id },
    changes: { rows: lines.length - 1 },
    requestInfo,
  });
  const filename = `campaign-${campaign.name.replace(/[^\w-]+/g, '-').slice(0, 60)}-${new Date().toISOString().slice(0, 10)}.csv`;
  return { filename, csv: `\uFEFF${lines.join('\r\n')}\r\n` };
}
