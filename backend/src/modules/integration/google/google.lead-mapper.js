/**
 * Maps a Google Ads lead form submission to the input ingestLead() expects. Leads read through
 * the API are first put in the webhook's shape (google.service.js).
 *
 * Google sends answers as `user_column_data: [{ column_id: 'PHONE_NUMBER', column_name: 'User Phone',
 * string_value: '+91…' }, …]`. Standard questions have fixed ids (FULL_NAME, FIRST_NAME, LAST_NAME,
 * PHONE_NUMBER, EMAIL, CITY, POSTAL_CODE, WORK_EMAIL, WORK_PHONE…); custom questions carry their
 * text in column_name. The answers are turned into lead fields by mapFormFields() (form-answers.js),
 * shared with other form sources.
 *
 * The webhook has ids only (form, campaign, ad group, ad); the API also gives their names.
 */
import { LEAD_SOURCES } from '#constants/leads.js';
import { compactCampaign, humanize, mapFormFields } from '../form-answers.js';

// Accept a submit time only if it is plausible (not in the future, beyond clock drift).
const MAX_CLOCK_DRIFT_MS = 5 * 60 * 1000;

/** "2026-12-05 10:00:00.123+00:00" (or ISO) -> Date; undefined if missing or implausible. */
function parseSubmitTime(value) {
  if (!value) return undefined;
  const date = new Date(String(value).trim().replace(' ', 'T'));
  if (Number.isNaN(date.getTime()) || date.getTime() > Date.now() + MAX_CLOCK_DRIFT_MS) return undefined;
  return date;
}

/**
 * @param {object} lead  { leadId, formId, campaignId, adGroupId, creativeId } from the queue record
 *                       (and formName, campaignName, adGroupName when read through the API),
 *                       plus the decrypted { userColumnData, submitTime }
 * @param {object} options
 * @param {string} options.brand  brand key the lead is filed under
 */
export function mapGoogleLead(lead, { brand }) {
  const fields = (lead.userColumnData ?? []).map((column) => {
    const id = String(column.column_id ?? '').trim();
    const question = String(column.column_name ?? '').trim();
    const key = (id || question).toLowerCase().replace(/\s+/g, '_');
    return {
      key,
      // Custom questions: the question as written in the form. Standard ones: their id, readable.
      question: question || humanize(key),
      answer: String(column.string_value ?? ''),
    };
  });

  return {
    ...mapFormFields(fields),
    brand,
    source: LEAD_SOURCES.GOOGLE,
    sourceRef: lead.leadId,
    receivedAt: parseSubmitTime(lead.submitTime),
    campaign: compactCampaign({
      id: lead.campaignId,
      name: lead.campaignName,
      adSetId: lead.adGroupId,
      adSetName: lead.adGroupName,
      adId: lead.creativeId,
      formId: lead.formId,
      formName: lead.formName,
    }),
  };
}
