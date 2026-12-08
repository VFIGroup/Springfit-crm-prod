/**
 * Maps a lead from the Meta Graph API to the input ingestLead() expects.
 *
 * Meta sends answers as `field_data: [{ name: 'phone_number', values: ['+91…'] }, …]`.
 * Standard questions have fixed names (full_name, phone_number, email, city, post_code…);
 * custom questions are named after the question ("what_size_do_you_need?"). The answers are
 * turned into lead fields by mapFormFields() (form-answers.js), shared with other form sources.
 */
import { LEAD_SOURCES } from '#constants/leads.js';
import { compactCampaign, humanize, mapFormFields } from '../form-answers.js';

/** What Meta's Lead Ads Testing Tool fills in: "<test lead: dummy data for full_name>". */
const TEST_LEAD_VALUE = /^<test lead/i;

export function isTestLead(metaLead) {
  return (metaLead.field_data ?? []).some((field) =>
    (field.values ?? []).some((value) => TEST_LEAD_VALUE.test(String(value))),
  );
}

/** Meta sends "2026-12-05T10:00:00+0000"; add the colon to the offset so Date parses it everywhere. */
function parseMetaTime(value) {
  if (!value) return undefined;
  const date = new Date(String(value).replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * @param {object} metaLead  GET /{leadgen_id} response
 * @param {object} options
 * @param {string} options.brand      brand key the lead is filed under
 * @param {string} [options.formName] lead form name, for the campaign details
 */
export function mapMetaLead(metaLead, { brand, formName }) {
  const fields = (metaLead.field_data ?? [])
    .filter((field) => field?.name)
    .map((field) => ({
      key: String(field.name),
      question: humanize(String(field.name)),
      answer: (field.values ?? [])
        .map((value) => String(value).trim())
        .filter(Boolean)
        .join(', '),
    }));

  return {
    ...mapFormFields(fields),
    brand,
    source: LEAD_SOURCES.META,
    sourceRef: String(metaLead.id),
    receivedAt: parseMetaTime(metaLead.created_time),
    campaign: compactCampaign({
      id: metaLead.campaign_id,
      name: metaLead.campaign_name,
      adSetId: metaLead.adset_id,
      adSetName: metaLead.adset_name,
      adId: metaLead.ad_id,
      adName: metaLead.ad_name,
      formId: metaLead.form_id,
      formName,
    }),
  };
}
