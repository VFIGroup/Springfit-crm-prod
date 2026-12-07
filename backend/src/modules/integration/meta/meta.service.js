/**
 * Meta lead ads (Facebook and Instagram).
 *
 * 1. Someone submits a lead form. Meta calls our webhook with only ids (leadgen_id, page, form, ad).
 * 2. recordLeadgenNotifications() checks and queues them; the webhook answers Meta at once.
 * 3. The inbound lead worker calls processMetaLead(): it reads the answers from the Graph API
 *    and hands them to ingestLead(), like every other source.
 *
 * Older leads are imported in bulk as History leads by meta.history.js.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_SOURCES } from '#constants/leads.js';
import { ingestLead } from '#modules/lead/lead-intake.service.js';
import { ApiError } from '#utils/api-error.js';
import { INBOUND_LEAD_STATUSES } from '../inbound-lead.model.js';
import { enqueueInboundLead, InboundLeadError } from '../inbound-lead.service.js';
import { graphGet, graphList, MetaGraphError } from './meta.graph.js';
import { isTestLead, mapMetaLead } from './meta.lead-mapper.js';

// ---- Webhook ----

function safeEqual(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Meta signs every webhook body with the app secret: X-Hub-Signature-256: sha256=<hex>. */
export function isValidSignature(rawBody, header) {
  if (typeof header !== 'string' || !header.startsWith('sha256=')) return false;
  const expected = `sha256=${createHmac('sha256', config.meta.appSecret).update(rawBody).digest('hex')}`;
  return safeEqual(header, expected);
}

export function isValidVerifyToken(token) {
  return typeof token === 'string' && safeEqual(token, config.meta.verifyToken);
}

const graphId = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,32}$/));

const leadgenValue = z.object({
  leadgen_id: graphId,
  page_id: graphId,
  form_id: graphId.optional(),
  ad_id: graphId.optional(),
  adgroup_id: graphId.optional(),
  created_time: z.coerce.number().optional(),
});

const webhookBody = z.object({
  object: z.string(),
  entry: z
    .array(z.object({ changes: z.array(z.object({ field: z.string(), value: z.unknown() })).optional() }))
    .max(1000),
});

/**
 * Queues every lead in a (signature-checked) webhook body.
 * @returns {Promise<{ received: number, queued: number }>} queued excludes repeat deliveries
 */
export async function recordLeadgenNotifications(payload, log = logger) {
  const body = webhookBody.safeParse(payload);
  if (!body.success || body.data.object !== 'page') {
    log.warn('Meta webhook: ignored a notification that is not a Page event');
    return { received: 0, queued: 0 };
  }

  let received = 0;
  let queued = 0;
  for (const entry of body.data.entry) {
    for (const change of entry.changes ?? []) {
      if (change.field !== 'leadgen') continue;
      const value = leadgenValue.safeParse(change.value);
      if (!value.success) {
        log.warn('Meta webhook: leadgen notification without valid ids');
        continue;
      }
      received += 1;
      const { leadgen_id, page_id, form_id, ad_id, adgroup_id, created_time } = value.data;
      const isNew = await enqueueInboundLead({
        source: LEAD_SOURCES.META,
        externalId: leadgen_id,
        payload: {
          pageId: page_id,
          formId: form_id,
          adId: ad_id,
          adSetId: adgroup_id,
          createdTime: created_time,
        },
      });
      if (isNew) queued += 1;
    }
  }
  if (received > 0) log.info({ received, queued }, 'Meta webhook: leads queued');
  return { received, queued };
}

// ---- Brands ----

/** The brand a page's (or a specific form's) leads belong to, or null if not set up. */
export function brandFor(pageId, formId) {
  return (formId && config.meta.formBrands.get(formId)) || config.meta.pageBrands.get(pageId) || null;
}

// ---- Graph API helpers ----

const HOUR = 60 * 60 * 1000;
const pageTokens = new Map(); // pageId -> { token, expiresAt }
const formNames = new Map(); // formId -> { name, expiresAt }

/** Clears cached page tokens and form names (tests, or after changing the token). */
export function resetMetaCaches() {
  pageTokens.clear();
  formNames.clear();
}

/** Turns a Graph API failure into a message an admin can act on. All are worth retrying. */
export function explainGraphError(error, pageId) {
  if (!(error instanceof MetaGraphError)) return error;
  if (error.isTokenError) {
    pageTokens.delete(pageId);
    return new InboundLeadError(
      'META_TOKEN_INVALID',
      `Meta rejected the access token: ${error.message}. Put a new token in META_ACCESS_TOKEN and restart.`,
    );
  }
  if (error.isPermissionError || (error.code === 100 && error.subcode === 33)) {
    return new InboundLeadError(
      'META_NO_ACCESS',
      `The access token can't read this lead: ${error.message}. Check the leads_retrieval permission ` +
        'and that the token has Leads Access to the page (Business Settings → Integrations → Leads Access).',
    );
  }
  return new InboundLeadError('META_API_ERROR', `Meta API error: ${error.message}`);
}

/**
 * Leads are read with a Page token. A System User or user token can hand one out for each
 * page it manages; a token that already is a Page token is used as it is.
 */
export async function pageTokenFor(pageId) {
  const cached = pageTokens.get(pageId);
  if (cached && cached.expiresAt > Date.now()) return cached.token;

  let token = config.meta.accessToken;
  let ttl = 5 * 60 * 1000;
  try {
    const page = await graphGet(pageId, { params: { fields: 'access_token' } });
    if (page.access_token) {
      token = page.access_token;
      ttl = HOUR;
    }
  } catch (error) {
    if (!(error instanceof MetaGraphError) || error.isNetworkError) throw explainGraphError(error, pageId);
    // Already a Page token, or no page-level access: try the token as given.
  }
  pageTokens.set(pageId, { token, expiresAt: Date.now() + ttl });
  return token;
}

const LEAD_FIELDS = [
  'id',
  'created_time',
  'field_data',
  'form_id',
  'ad_id',
  'adset_id',
  'campaign_id',
  'platform',
];
// Need access to the ad account as well; the lead is still taken without them.
const AD_NAME_FIELDS = ['ad_name', 'adset_name', 'campaign_name'];

async function fetchLead(leadgenId, pageId, token) {
  try {
    return await graphGet(leadgenId, {
      token,
      params: { fields: [...LEAD_FIELDS, ...AD_NAME_FIELDS].join(',') },
    });
  } catch (error) {
    if (!(error instanceof MetaGraphError) || !error.isPermissionError)
      throw explainGraphError(error, pageId);
  }
  try {
    return await graphGet(leadgenId, { token, params: { fields: LEAD_FIELDS.join(',') } });
  } catch (error) {
    throw explainGraphError(error, pageId);
  }
}

/**
 * Every lead of a form, with its answers, read 100 at a time (for imports).
 * @param {string} filtering  Graph API `filtering` JSON, e.g. a time_created range
 */
export async function* listFormLeads(formId, { pageId, token, filtering }) {
  const list = (fields) =>
    graphList(`${formId}/leads`, { token, params: { fields: fields.join(','), limit: '100', filtering } });
  try {
    yield* list([...LEAD_FIELDS, ...AD_NAME_FIELDS]);
    return;
  } catch (error) {
    if (!(error instanceof MetaGraphError) || !error.isPermissionError)
      throw explainGraphError(error, pageId);
  }
  // No access to ad names: read the leads without them.
  try {
    yield* list(LEAD_FIELDS);
  } catch (error) {
    throw explainGraphError(error, pageId);
  }
}

/** Lead form name, for the campaign details. Optional: never fails the lead. */
async function formNameFor(formId, token) {
  if (!formId) return undefined;
  const cached = formNames.get(formId);
  if (cached && cached.expiresAt > Date.now()) return cached.name;

  let name;
  try {
    ({ name } = await graphGet(formId, { token, params: { fields: 'name' } }));
  } catch {
    name = undefined;
  }
  formNames.set(formId, { name, expiresAt: Date.now() + (name ? 6 * HOUR : 10 * 60 * 1000) });
  return name;
}

// ---- Processing (called by the inbound lead worker) ----

// The "Test" button for the leadgen field in the Meta app dashboard sends ids made of 4s.
const DASHBOARD_SAMPLE_ID = /^4+$/;

/**
 * Adds a lead read from the Graph API to the CRM (or skips it if it is a test lead).
 * Returns a result for the inbound lead worker.
 */
export async function addMetaLead(metaLead, { brand, formName, history = false }) {
  if (isTestLead(metaLead)) {
    return {
      status: INBOUND_LEAD_STATUSES.IGNORED,
      note: "Test lead from Meta's Lead Ads Testing Tool: the connection works. Test leads are not added to the CRM.",
    };
  }
  try {
    const { lead, outcome } = await ingestLead(mapMetaLead(metaLead, { brand, formName }), { history });
    return { status: INBOUND_LEAD_STATUSES.DONE, lead: lead._id, outcome };
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 400) {
      const reasons = (error.details ?? []).map((detail) => `${detail.field}: ${detail.message}`).join('; ');
      throw new InboundLeadError('INVALID_LEAD', `Lead can't be added: ${reasons || error.message}`, {
        retryable: false,
      });
    }
    throw error;
  }
}

/** Reads one queued Meta lead and adds it to the CRM. See inbound-lead.worker.js for the contract. */
export async function processMetaLead(item) {
  const leadgenId = item.externalId;
  // `history`: queued by the history import (see meta.history.js), so it becomes a History lead.
  const { pageId, formId, history = false } = item.payload ?? {};

  if (DASHBOARD_SAMPLE_ID.test(leadgenId)) {
    return {
      status: INBOUND_LEAD_STATUSES.IGNORED,
      note: 'Sample notification from the Meta app dashboard: the webhook works.',
    };
  }
  if (!config.meta.accessToken) {
    throw new InboundLeadError(
      'NO_ACCESS_TOKEN',
      'META_ACCESS_TOKEN is not set, so the lead details cannot be read from Meta yet.',
    );
  }

  const brand = brandFor(pageId, formId);
  if (!brand) {
    throw new InboundLeadError(
      'BRAND_NOT_MAPPED',
      `No brand set for Facebook page ${pageId}${formId ? ` (form ${formId})` : ''}. ` +
        'Add it to META_PAGE_BRANDS (or the form to META_FORM_BRANDS) and restart.',
    );
  }

  const token = await pageTokenFor(pageId);
  const metaLead = await fetchLead(leadgenId, pageId, token);
  const formName = isTestLead(metaLead) ? undefined : await formNameFor(metaLead.form_id ?? formId, token);
  return addMetaLead(metaLead, { brand, formName, history: history === true });
}
