/**
 * Maps a lead from the Meta Graph API to the input ingestLead() expects.
 *
 * Meta sends answers as `field_data: [{ name: 'phone_number', values: ['+91…'] }, …]`.
 * Standard questions have fixed names (full_name, phone_number, email, city, post_code…);
 * custom questions are named after the question ("what_size_do_you_need?").
 *
 * Contact details go into the encrypted lead fields. Every other answer is kept as a form
 * answer, except anything that looks like a phone number, email or government id: form
 * answers are stored in plain text, so those are dropped.
 */
import { z } from 'zod';
import { LEAD_LIMITS, LEAD_SOURCES } from '#constants/leads.js';

const PHONE_FIELDS = ['phone_number', 'work_phone_number'];
const EMAIL_FIELDS = ['email', 'work_email'];
const PINCODE_FIELDS = ['post_code', 'zip_code', 'postal_code', 'zip', 'pincode', 'pin_code'];

const PHONE_LIKE_FIELD = /phone|mobile|whatsapp/i;
const NEVER_STORE_FIELD =
  /phone|mobile|whatsapp|e_?mail|national_id|id_number|aadha?ar|passport|(^|_)pan(_|$)|(^|_)ssn(_|$)/i;
// The first custom question whose name matches becomes the lead's "interest" (shown in lists).
const INTEREST_FIELD = /interest|product|looking_for|requirement|mattress/i;

const PINCODE_FORMAT = /^[A-Za-z0-9 -]{3,10}$/;
const MAX_EMAIL_LENGTH = 254;
const emailFormat = z.email();

/** What Meta's Lead Ads Testing Tool fills in: "<test lead: dummy data for full_name>". */
const TEST_LEAD_VALUE = /^<test lead/i;

export function isTestLead(metaLead) {
  return (metaLead.field_data ?? []).some((field) =>
    (field.values ?? []).some((value) => TEST_LEAD_VALUE.test(String(value))),
  );
}

const clip = (value, max) => {
  const text = value === undefined || value === null ? '' : String(value).trim();
  return text ? text.slice(0, max) : undefined;
};

/** "what_size_do_you_need?" -> "What size do you need?" */
function humanize(name) {
  const text = name.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Multiple-choice answers can arrive as "queen_size"; free text is left alone. */
const readable = (answer) => (/\s/.test(answer) ? answer : answer.replace(/_/g, ' '));

/** Meta sends "2026-12-05T10:00:00+0000"; add the colon to the offset so Date parses it everywhere. */
function parseMetaTime(value) {
  if (!value) return undefined;
  const date = new Date(String(value).replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function compact(object) {
  const entries = Object.entries(object)
    .map(([key, value]) => [key, clip(value, LEAD_LIMITS.campaignField)])
    .filter(([, value]) => value !== undefined);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/**
 * @param {object} metaLead  GET /{leadgen_id} response
 * @param {object} options
 * @param {string} options.brand      brand key the lead is filed under
 * @param {string} [options.formName] lead form name, for the campaign details
 */
export function mapMetaLead(metaLead, { brand, formName }) {
  // Answer text by field name, in form order. Fields are removed as they are used.
  const answers = new Map();
  for (const field of metaLead.field_data ?? []) {
    if (!field?.name) continue;
    const answer = (field.values ?? [])
      .map((value) => String(value).trim())
      .filter(Boolean)
      .join(', ');
    if (answer) answers.set(String(field.name), answer);
  }

  const take = (names) => {
    for (const name of names) {
      if (answers.has(name)) {
        const value = answers.get(name);
        answers.delete(name);
        return value;
      }
    }
    return undefined;
  };
  const takeMatching = (pattern) => take([...answers.keys()].filter((name) => pattern.test(name)));

  const fullName =
    take(['full_name']) ?? [take(['first_name']), take(['last_name'])].filter(Boolean).join(' ');
  const phone = take(PHONE_FIELDS) ?? takeMatching(PHONE_LIKE_FIELD);

  const emailAnswer = take(EMAIL_FIELDS)?.toLowerCase();
  const email =
    emailAnswer && emailAnswer.length <= MAX_EMAIL_LENGTH && emailFormat.safeParse(emailAnswer).success
      ? emailAnswer
      : undefined;

  const city = clip(take(['city']), LEAD_LIMITS.city);
  const pincodeAnswer = take(PINCODE_FIELDS);
  const pincode = pincodeAnswer && PINCODE_FORMAT.test(pincodeAnswer) ? pincodeAnswer : undefined;
  // Not a pincode we can store as one: keep what they typed as an answer instead.
  if (pincodeAnswer && !pincode) answers.set('pincode', pincodeAnswer);

  let interest;
  const formAnswers = [];
  for (const [name, answer] of answers) {
    if (NEVER_STORE_FIELD.test(name)) continue;
    const text = readable(answer);
    if (!interest && INTEREST_FIELD.test(name)) interest = clip(text, LEAD_LIMITS.interest);
    if (formAnswers.length < LEAD_LIMITS.formAnswers) {
      formAnswers.push({
        question: clip(humanize(name), LEAD_LIMITS.formQuestion),
        answer: clip(text, LEAD_LIMITS.formAnswer),
      });
    }
  }

  return {
    name: clip(fullName, LEAD_LIMITS.name) ?? 'Name not given',
    phone,
    email,
    brand,
    interest,
    city,
    pincode,
    source: LEAD_SOURCES.META,
    sourceRef: String(metaLead.id),
    receivedAt: parseMetaTime(metaLead.created_time),
    campaign: compact({
      id: metaLead.campaign_id,
      name: metaLead.campaign_name,
      adSetId: metaLead.adset_id,
      adSetName: metaLead.adset_name,
      adId: metaLead.ad_id,
      adName: metaLead.ad_name,
      formId: metaLead.form_id,
      formName,
    }),
    formAnswers,
  };
}
