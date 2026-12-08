/**
 * Google Ads lead forms. Leads arrive two ways, and end up the same:
 *
 * - API (the main way, google-ads.reader.js): the CRM reads every form's submissions through the
 *   Google Ads API and queues them. No setup in the forms.
 * - Webhook (optional): a form's lead delivery calls /webhooks/google/<brand> with the answers and
 *   the "Key" from its settings (`google_key`, checked against GOOGLE_WEBHOOK_KEY).
 *
 * Either way the answers include contact details, so they are queued encrypted (`dataEnc`), never
 * in the plain queue payload. The inbound lead worker then calls processGoogleLead(): it decrypts
 * the answers and hands them to ingestLead(), like every other source. The encrypted copy is then
 * deleted.
 *
 * Brand: see googleBrandFor().
 */
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_BRAND_KEYS, LEAD_BRANDS, LEAD_LIMITS, LEAD_SOURCES } from '#constants/leads.js';
import { ApiError } from '#utils/api-error.js';
import { decryptField, encryptField } from '#utils/field-encryption.js';
import { escapeRegex } from '#utils/string.js';
import { INBOUND_LEAD_STATUSES } from '../inbound-lead.model.js';
import { enqueueInboundLead, ingestInboundLead, InboundLeadError } from '../inbound-lead.service.js';
import { mapGoogleLead } from './google.lead-mapper.js';

// ---- Webhook ----

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

export function isValidGoogleKey(key) {
  return typeof key === 'string' && safeEqual(key, config.google.webhookKey);
}

const googleId = z
  .union([z.string(), z.number()])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,32}$/));

const webhookBody = z.object({
  lead_id: z.string().trim().min(1).max(LEAD_LIMITS.sourceRef),
  user_column_data: z
    .array(
      z.object({
        column_id: z.string().max(200).optional(),
        column_name: z.string().max(500).optional(),
        string_value: z.string().max(2000).optional(),
      }),
    )
    .max(100)
    .default([]),
  form_id: googleId.optional(),
  campaign_id: googleId.optional(),
  adgroup_id: googleId.optional(),
  creative_id: googleId.optional(),
  // A boolean in Google's docs; also accept "true"/"false" so a test delivery is never refused.
  is_test: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((value) => value === true || value === 'true')
    .optional(),
  lead_submit_time: z.string().max(64).optional(),
});

/**
 * Checks and queues one webhook call. Throws an ApiError the controller sends back to Google
 * (401 wrong key, 404 unknown brand, 400 not a lead). Never logs the answers.
 *
 * @param {unknown} body         parsed JSON body
 * @param {string} [urlBrand]    brand from the webhook URL
 * @returns {Promise<{ queued: boolean }>}  false if this lead was received before
 */
export async function recordGoogleLead(body, urlBrand, log = logger) {
  if (!isValidGoogleKey(body?.google_key)) {
    log.warn('Google webhook refused: the key does not match GOOGLE_WEBHOOK_KEY');
    throw ApiError.unauthorized('Invalid key', { code: 'INVALID_KEY' });
  }
  if (urlBrand !== undefined && !LEAD_BRAND_KEYS.includes(urlBrand)) {
    throw ApiError.notFound(`Unknown brand "${urlBrand}". Brands: ${LEAD_BRAND_KEYS.join(', ')}`, {
      code: 'UNKNOWN_BRAND',
    });
  }

  const parsed = webhookBody.safeParse(body);
  if (!parsed.success) {
    // Field paths only: the values may be someone's contact details.
    const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))].join(', ');
    log.warn({ fields }, 'Google webhook: not a valid lead');
    throw ApiError.badRequest('Not a valid lead form submission', { code: 'INVALID_LEAD_DATA' });
  }
  const lead = parsed.data;

  const queued = await enqueueInboundLead({
    source: LEAD_SOURCES.GOOGLE,
    externalId: lead.lead_id,
    payload: {
      brand: urlBrand ?? null,
      formId: lead.form_id,
      campaignId: lead.campaign_id,
      adGroupId: lead.adgroup_id,
      creativeId: lead.creative_id,
      isTest: lead.is_test === true,
    },
    dataEnc: encryptField(
      JSON.stringify({ userColumnData: lead.user_column_data, submitTime: lead.lead_submit_time }),
    ),
  });
  log.info({ queued, brand: urlBrand ?? null, test: lead.is_test === true }, 'Google webhook: lead received');
  return { queued };
}

// ---- Brands ----

// "Springfit", "Simmons Beautyrest"… as whole words: "SF_Springfit_Search" or "Serta - Delhi".
const BRAND_PATTERNS = LEAD_BRANDS.map((brand) => ({
  key: brand.key,
  pattern: new RegExp(
    `(^|[^a-z])(${[brand.key, brand.label.toLowerCase()].map(escapeRegex).join('|')})([^a-z]|$)`,
    'i',
  ),
}));

/** The brand a campaign, form or ad group name mentions first (or null). */
export function brandInName(name) {
  if (!name) return null;
  let found = null;
  for (const { key, pattern } of BRAND_PATTERNS) {
    const match = pattern.exec(name);
    if (match && (!found || match.index < found.index)) found = { key, index: match.index };
  }
  return found?.key ?? null;
}

/**
 * The brand a Google lead belongs to, first match wins:
 * 1. the form in GOOGLE_FORM_BRANDS, 2. the campaign in GOOGLE_CAMPAIGN_BRANDS,
 * 3. the webhook URL's brand, 4. a brand named in the campaign, form or ad group name,
 * 5. the account's default in GOOGLE_ACCOUNT_BRANDS.
 */
export function googleBrandFor(payload = {}) {
  const { formId, campaignId, brand: urlBrand, campaignName, formName, adGroupName, customerId } = payload;
  const { formBrands, campaignBrands, accountBrands } = config.google;
  return (
    (formId && formBrands.get(String(formId))) ||
    (campaignId && campaignBrands.get(String(campaignId))) ||
    urlBrand ||
    brandInName(campaignName) ||
    brandInName(formName) ||
    brandInName(adGroupName) ||
    (customerId && accountBrands.get(String(customerId))) ||
    null
  );
}

// ---- Processing (called by the inbound lead worker) ----

/** Answers read through the API, in the webhook's shape (what mapGoogleLead() reads). */
function apiAnswersToColumns({ fields = [], custom = [] }) {
  return [
    ...fields.map((field) => ({ column_id: field.type, string_value: field.value })),
    ...custom.map((field) => ({ column_name: field.question, string_value: field.value })),
  ];
}

/** Adds one queued Google lead to the CRM. See inbound-lead.worker.js for the contract. */
export async function processGoogleLead(item) {
  const payload = item.payload ?? {};

  if (payload.isTest) {
    return {
      status: INBOUND_LEAD_STATUSES.IGNORED,
      note: 'Test lead from Google Ads ("Send test data"): the connection works. Test leads are not added to the CRM.',
    };
  }

  const brand = googleBrandFor(payload);
  if (!brand) {
    const where = [
      payload.campaignName && `campaign "${payload.campaignName}" (${payload.campaignId})`,
      payload.formName && `form "${payload.formName}"`,
      payload.formId && `form id ${payload.formId}`,
    ]
      .filter(Boolean)
      .join(', ');
    throw new InboundLeadError(
      'BRAND_NOT_MAPPED',
      `No brand for this Google lead (${where || 'no campaign or form'}). Put the brand in the campaign ` +
        'name, or add it to GOOGLE_CAMPAIGN_BRANDS / GOOGLE_FORM_BRANDS (or GOOGLE_ACCOUNT_BRANDS), ' +
        'restart, then run npm run google -- retry.',
    );
  }
  if (!item.dataEnc) {
    throw new InboundLeadError('NO_DATA', "The lead's answers are missing.", { retryable: false });
  }

  const answers = JSON.parse(decryptField(item.dataEnc));
  const fromApi = payload.via === 'api';
  const input = mapGoogleLead(
    {
      leadId: item.externalId,
      formId: payload.formId,
      formName: payload.formName,
      campaignId: payload.campaignId,
      campaignName: payload.campaignName,
      adGroupId: payload.adGroupId,
      adGroupName: payload.adGroupName,
      creativeId: payload.creativeId,
      userColumnData: fromApi ? apiAnswersToColumns(answers) : answers.userColumnData,
      submitTime: answers.submitTime,
    },
    { brand },
  );
  return ingestInboundLead(input, { history: payload.history === true });
}
