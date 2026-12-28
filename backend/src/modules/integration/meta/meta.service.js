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
import { INBOUND_LEAD_STATUSES } from '../inbound-lead.model.js';
import { captureMetaConsent, safely } from '#modules/audience/consent-capture.service.js';
import { enqueueInboundLead, ingestInboundLead, InboundLeadError } from '../inbound-lead.service.js';
import { graphGet, graphList, MetaGraphError } from './meta.graph.js';
import { isTestLead, mapMetaLead } from './meta.lead-mapper.js';
import { META_PAGE_STATUSES } from './meta-page-connection.model.js';
import {
  clearConnectionCache,
  connectionFor,
  markPageLeadRead,
  reportPageProblem,
} from './meta-page-tokens.js';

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

/** The brand a page's (or a specific form's) leads belong to, from .env, or null if not set up. */
export function brandFor(pageId, formId) {
  return (formId && config.meta.formBrands.get(formId)) || config.meta.pageBrands.get(pageId) || null;
}

/**
 * brandFor(), plus pages connected through Facebook Login (their brand is chosen when connecting).
 * META_FORM_BRANDS still wins for a single form.
 */
export async function resolveBrand(pageId, formId) {
  return brandFor(pageId, formId) || (await connectionFor(pageId))?.brand || null;
}

// ---- Graph API helpers ----

const HOUR = 60 * 60 * 1000;
const pageTokens = new Map(); // pageId -> { token, expiresAt }
const formNames = new Map(); // formId -> { name, expiresAt }

/** Clears cached page tokens and form names (tests, or after changing the token). */
export function resetMetaCaches() {
  pageTokens.clear();
  formNames.clear();
  clearConnectionCache();
}

/** Turns a Graph API failure into a message an admin can act on. All are worth retrying. */
export function explainGraphError(error, pageId) {
  if (!(error instanceof MetaGraphError)) return error;
  const graph = { code: error.code, subcode: error.subcode, message: error.message };
  if (error.isRateLimit) {
    return new InboundLeadError('META_RATE_LIMITED', `Meta is limiting our calls: ${error.message}`, {
      retryAfterMs: error.retryAfterMs,
      graph,
    });
  }
  if (error.isTokenError) {
    pageTokens.delete(pageId);
    return new InboundLeadError(
      'META_TOKEN_INVALID',
      `Meta rejected the access token: ${error.message}. Put a new token in META_ACCESS_TOKEN and restart.`,
      { graph },
    );
  }
  if (error.isPermissionError || (error.code === 100 && error.subcode === 33)) {
    return new InboundLeadError(
      'META_NO_ACCESS',
      `The access token can't read this lead: ${error.message}. Check the leads_retrieval permission ` +
        'and that the token has Leads Access to the page (Business Settings → Integrations → Leads Access).',
      { graph },
    );
  }
  return new InboundLeadError('META_API_ERROR', `Meta API error: ${error.message}`, { graph });
}

/**
 * The token to read a page's leads with.
 *
 * - Pages connected through Facebook Login (Developer → Integrations): that page's own token.
 * - Every other page (META_PAGE_BRANDS): a Page token handed out by the System User token,
 *   or the System User token as it is if it already is a Page token.
 */
export async function pageTokenFor(pageId) {
  const connection = await connectionFor(pageId);
  if (connection) {
    if (connection.status === META_PAGE_STATUSES.NEEDS_RECONNECT) {
      throw new InboundLeadError(
        'META_PAGE_NEEDS_RECONNECT',
        `The Facebook sign-in for page "${connection.pageName ?? pageId}" is no longer valid. ` +
          'Reconnect it in Developer → Integrations; waiting leads are fetched again automatically.',
      );
    }
    return connection.token;
  }
  return systemUserPageToken(pageId);
}

async function systemUserPageToken(pageId) {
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
// The form's optional custom checkboxes (WhatsApp marketing consent), as { checkbox_key, is_checked }.
const CONSENT_FIELDS = ['custom_disclaimer_responses'];
// Need access to the ad account as well; the lead is still taken without them.
const AD_NAME_FIELDS = ['ad_name', 'adset_name', 'campaign_name'];

/**
 * The fields to ask for after Meta refused `fields`, or null when the lead itself can't be read. A
 * lead must never be lost over an extra: ad names go first, then the consent checkboxes (also when
 * Meta says a field doesn't exist, code 100).
 */
function fewerFields(fields, error) {
  if (!(error instanceof MetaGraphError)) return null;
  const without = (extras) =>
    fields.includes(extras[0]) ? fields.filter((field) => !extras.includes(field)) : null;
  if (error.isPermissionError) return without(AD_NAME_FIELDS) ?? without(CONSENT_FIELDS);
  return error.code === 100 ? without(CONSENT_FIELDS) : null;
}
const ALL_LEAD_FIELDS = [...LEAD_FIELDS, ...CONSENT_FIELDS, ...AD_NAME_FIELDS];

async function fetchLead(leadgenId, pageId, token) {
  let fields = ALL_LEAD_FIELDS;
  for (;;) {
    try {
      return await graphGet(leadgenId, { token, params: { fields: fields.join(',') } });
    } catch (error) {
      fields = fewerFields(fields, error);
      if (!fields) throw explainGraphError(error, pageId);
    }
  }
}

/**
 * Every lead of a form, with its answers, read 100 at a time (for imports).
 * @param {string} filtering  Graph API `filtering` JSON, e.g. a time_created range
 */
export async function* listFormLeads(formId, { pageId, token, filtering }) {
  let fields = ALL_LEAD_FIELDS;
  for (;;) {
    try {
      yield* graphList(`${formId}/leads`, {
        token,
        params: { fields: fields.join(','), limit: '100', filtering },
      });
      return;
    } catch (error) {
      fields = fewerFields(fields, error);
      if (!fields) throw explainGraphError(error, pageId);
    }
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
  const mapped = mapMetaLead(metaLead, { brand, formName });
  const result = await ingestInboundLead(mapped, { history });
  if (result?.lead && metaLead.custom_disclaimer_responses?.length) {
    await safely('Meta lead', () =>
      captureMetaConsent({
        brand,
        phone: mapped.phone,
        metaLead,
        capturedAt: mapped.receivedAt ?? new Date(),
      }),
    );
  }
  return result;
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
  const connection = await connectionFor(pageId);
  if (!connection && !config.meta.accessToken) {
    throw new InboundLeadError(
      'NO_ACCESS_TOKEN',
      'META_ACCESS_TOKEN is not set, so the lead details cannot be read from Meta yet.',
    );
  }

  const brand = await resolveBrand(pageId, formId);
  if (!brand) {
    throw new InboundLeadError(
      'BRAND_NOT_MAPPED',
      `No brand set for Facebook page ${pageId}${formId ? ` (form ${formId})` : ''}. ` +
        'Add it to META_PAGE_BRANDS (or the form to META_FORM_BRANDS) and restart, ' +
        'or connect the page in Developer → Integrations.',
    );
  }

  const token = await pageTokenFor(pageId);
  let metaLead;
  try {
    metaLead = await fetchLead(leadgenId, pageId, token);
  } catch (error) {
    throw connection ? await explainConnectedPageError(pageId, error) : error;
  }
  if (connection) await markPageLeadRead(pageId);
  const formName = isTestLead(metaLead) ? undefined : await formNameFor(metaLead.form_id ?? formId, token);
  return addMetaLead(metaLead, { brand, formName, history: history === true });
}

/**
 * A connected page's lead couldn't be read: flag the page for the admin banner, and say what to
 * do in terms of the Integrations screen (not .env). The lead stays queued and is retried.
 */
export async function explainConnectedPageError(pageId, error) {
  const graph = error.graph;
  if (!graph) return error;
  const graphError = new MetaGraphError(graph.message, { code: graph.code, subcode: graph.subcode });
  const status = await reportPageProblem(pageId, graphError);
  const detail = `(Meta error ${graph.code ?? '?'}${graph.subcode ? `/${graph.subcode}` : ''}: ${graph.message})`;
  if (status === META_PAGE_STATUSES.NEEDS_RECONNECT) {
    return new InboundLeadError(
      'META_PAGE_NEEDS_RECONNECT',
      `The Facebook sign-in for page ${pageId} is no longer valid ${detail}. Reconnect it in Developer → Integrations.`,
      { graph },
    );
  }
  if (status === META_PAGE_STATUSES.LEADS_ACCESS_BLOCKED) {
    return new InboundLeadError(
      'META_LEADS_ACCESS_BLOCKED',
      `Meta won't hand out this page's leads ${detail}. The page owner's Leads Access settings ` +
        '(Business Settings → Integrations → Leads access) must allow the VFI CRM app.',
      { graph },
    );
  }
  return error;
}
