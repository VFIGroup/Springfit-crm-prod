/**
 * Website enquiry forms (the brand websites on Shopify).
 *
 * A small script on each website (frontend/public/website/lead-capture.js) sends a copy of every
 * enquiry form submission to POST /api/v1/webhooks/website, alongside whatever the form already
 * does (emails, the form app's own storage). The brand comes from the website's address
 * (WEBSITE_ORIGIN_BRANDS), never from the request body.
 *
 * The call comes from a visitor's browser, so nothing in it can be secret. Protection instead:
 *   - only the configured websites (Origin, or Referer, header) are accepted
 *   - a per-address rate limit (websiteLeadLimiter) and a small body limit
 *   - a valid-looking phone number is required, or the submission is dropped
 *   - the usual duplicate merging (same phone + brand) and encryption of contact details
 *
 * Answers are queued encrypted (`dataEnc`), like Google leads, and processed by the worker.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_SOURCES } from '#constants/leads.js';
import { ApiError } from '#utils/api-error.js';
import { decryptField, encryptField } from '#utils/field-encryption.js';
import { captureWebsiteConsent, safely } from '#modules/audience/consent-capture.service.js';
import { enqueueInboundLead, ingestInboundLead, InboundLeadError } from '../inbound-lead.service.js';
import { mapWebsiteLead } from './website.lead-mapper.js';

const text = (max) => z.string().trim().max(max).optional().catch(undefined);

const submissionSchema = z.object({
  // Made by the script for each submission, so a form that fires twice is stored once.
  id: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{8,64}$/)
    .optional()
    .catch(undefined),
  form: z
    .object({ name: text(200), id: text(200) })
    .partial()
    .default({})
    .catch({}),
  page: z
    .object({ url: text(2000), title: text(300), referrer: text(500) })
    .partial()
    .default({})
    .catch({}),
  // The WhatsApp marketing consent box, sent apart from the fields (docs/whatsapp-audience.md,
  // "Website forms"): ticked or not, and the words next to it (or their version in the CRM).
  consent: z
    .object({
      whatsapp: z.boolean(),
      version: z.coerce.number().int().min(1).max(10_000).optional(),
      text: text(1024),
    })
    .partial()
    .optional()
    .catch(undefined),
  utm: z
    .object({
      source: text(200),
      medium: text(200),
      campaign: text(200),
      term: text(200),
      content: text(200),
      gclid: text(300),
      fbclid: text(300),
    })
    .partial()
    .default({})
    .catch({}),
  fields: z
    .array(z.object({ name: text(200), label: text(200), value: z.string().max(2000) }))
    .min(1)
    .max(40),
});

/** The website's hostname from the Origin header, or the Referer when there is no Origin. */
function siteHost(headers) {
  for (const value of [headers.origin, headers.referer]) {
    if (!value || value === 'null') continue;
    try {
      return new URL(value).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      // not a URL: try the next header
    }
  }
  return null;
}

/** The brand for a website, or null if it isn't one of ours. */
export function brandForSite(host) {
  return host ? (config.website.originBrands.get(host) ?? null) : null;
}

// At least 10 digits somewhere in a field that looks like a phone number (or in any field).
const PHONE_FIELD = /phone|mobile|contact|whatsapp|number|tel/i;
const hasPhone = (fields) => {
  const digits = (value) => String(value).replace(/\D/g, '').length;
  return (
    fields.some((field) => PHONE_FIELD.test(`${field.name} ${field.label}`) && digits(field.value) >= 10) ||
    fields.some(
      (field) => /^[+\d][\d\s()-]{9,}$/.test(String(field.value).trim()) && digits(field.value) >= 10,
    )
  );
};

/** Only the path and the ad tags of a page address: the rest of a query string may hold anything. */
function pagePath(url) {
  try {
    return new URL(url).pathname.slice(0, 300);
  } catch {
    return undefined;
  }
}

/**
 * Checks and queues one submission. Throws an ApiError for calls that aren't from our websites
 * (403) or aren't an enquiry (400). Never logs the answers.
 *
 * @param {string} rawBody  the request body (the script sends JSON as text/plain)
 * @param {object} headers  request headers (origin, referer)
 * @returns {Promise<{ queued: boolean, brand: string }>}
 */
export async function recordWebsiteLead(rawBody, headers, log = logger) {
  const host = siteHost(headers);
  const brand = brandForSite(host);
  if (!brand) {
    log.warn({ host }, 'Website lead refused: not one of the websites in WEBSITE_ORIGIN_BRANDS');
    throw ApiError.forbidden('This website is not set up to send leads', { code: 'UNKNOWN_WEBSITE' });
  }

  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    throw ApiError.badRequest('Request body is not valid JSON', { code: 'INVALID_JSON' });
  }
  const parsed = submissionSchema.safeParse(body);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))].join(', ');
    log.warn({ host, fields }, 'Website lead: not a valid submission');
    throw ApiError.badRequest('Not a valid enquiry', { code: 'INVALID_LEAD_DATA' });
  }
  const submission = parsed.data;
  const fields = submission.fields.filter((field) => field.value.trim() !== '');
  if (!hasPhone(fields)) {
    log.info({ host }, 'Website lead: skipped, no phone number');
    throw ApiError.badRequest('A phone number is required', { code: 'NO_PHONE' });
  }

  // Without an id from the script: the same answers on the same site within a minute are one lead.
  const externalId =
    submission.id ??
    createHash('sha256')
      .update(`${host}|${Math.floor(Date.now() / 60000)}|${JSON.stringify(fields)}`)
      .digest('hex')
      .slice(0, 40);

  const page = {
    path: pagePath(submission.page.url),
    title: submission.page.title,
    referrer: submission.page.referrer ? siteHost({ origin: submission.page.referrer }) : undefined,
  };
  const queued = await enqueueInboundLead({
    source: LEAD_SOURCES.WEBSITE,
    externalId: `${host}:${externalId}`,
    payload: { brand, site: host, formName: submission.form.name, pagePath: page.path },
    dataEnc: encryptField(
      JSON.stringify({
        fields,
        page,
        form: submission.form,
        utm: submission.utm,
        consent: submission.consent ?? null,
        at: new Date(),
      }),
    ),
  });
  log.info({ queued, brand, site: host }, 'Website lead received');
  return { queued, brand };
}

/** Adds one queued website lead to the CRM. See inbound-lead.worker.js for the contract. */
export async function processWebsiteLead(item) {
  const { brand } = item.payload ?? {};
  if (!brand)
    throw new InboundLeadError('BRAND_NOT_MAPPED', 'No brand on this website lead.', { retryable: false });
  if (!item.dataEnc) {
    throw new InboundLeadError('NO_DATA', "The lead's answers are missing.", { retryable: false });
  }
  const submission = JSON.parse(decryptField(item.dataEnc));
  // When the visitor sent it, also when it is processed later (a retry after a problem).
  const sentAt = submission.at ? new Date(submission.at) : item.createdAt;
  const mapped = mapWebsiteLead(submission, { brand, sourceRef: item.externalId });
  const result = await ingestInboundLead({ ...mapped, receivedAt: sentAt });
  if (result?.lead && submission.consent) {
    await safely('Website lead', () =>
      captureWebsiteConsent({
        brand,
        phone: mapped.phone,
        consent: submission.consent,
        reference: item.externalId,
        capturedAt: sentAt,
        page: submission.page?.path,
      }),
    );
  }
  return result;
}
