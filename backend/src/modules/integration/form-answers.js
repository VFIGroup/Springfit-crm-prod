/**
 * Turns the answers of a lead form (Meta, Google Ads, …) into the fields ingestLead() expects.
 * Every form source maps its own format to a list of { key, question, answer } and calls
 * mapFormFields(), so names, contact details and form answers are handled the same everywhere.
 *
 * Contact details go into the encrypted lead fields. Every other answer is kept as a form
 * answer, except anything that looks like a phone number, email or government id: form
 * answers are stored in plain text, so those are dropped.
 */
import { z } from 'zod';
import { LEAD_LIMITS } from '#constants/leads.js';

// Standard question keys (lowercase): Meta field names, Google column ids lowercased.
const PHONE_KEYS = ['phone_number', 'work_phone_number', 'work_phone'];
const EMAIL_KEYS = ['email', 'work_email'];
const PINCODE_KEYS = ['post_code', 'zip_code', 'postal_code', 'zip', 'pincode', 'pin_code'];

const PHONE_LIKE_KEY = /phone|mobile|whatsapp/i;
const NEVER_STORE_KEY =
  /phone|mobile|whatsapp|e_?mail|national_id|id_number|aadha?ar|passport|(^|_)pan(_|$)|(^|_)ssn(_|$)/i;
// The first other question whose key matches becomes the lead's "interest" (shown in lists).
const INTEREST_KEY = /interest|product|looking_for|requirement|mattress/i;

const PINCODE_FORMAT = /^[A-Za-z0-9 -]{3,10}$/;
const MAX_EMAIL_LENGTH = 254;
const emailFormat = z.email();

export const clip = (value, max) => {
  const text = value === undefined || value === null ? '' : String(value).trim();
  return text ? text.slice(0, max) : undefined;
};

/** "what_size_do_you_need?" -> "What size do you need?" */
export function humanize(key) {
  const text = key.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "Alternate phone no." -> "alternate_phone_no.", so question text can be checked like a key. */
const asKey = (text) =>
  String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');

/** Multiple-choice answers can arrive as "queen_size"; free text is left alone. */
const readable = (answer) => (/\s/.test(answer) ? answer : answer.replace(/_/g, ' '));

/**
 * @param {{ key: string, question: string, answer: string }[]} fields  in form order; `key` is the
 *   question's machine name (lowercase), `question` the text to show for it
 * @returns {{ name: string, phone?: string, email?: string, city?: string, pincode?: string,
 *   interest?: string, formAnswers: { question: string, answer: string }[] }}
 */
export function mapFormFields(fields) {
  // Answers by key, in form order. Fields are removed as they are used.
  const answers = new Map();
  for (const field of fields) {
    const key = String(field.key ?? '')
      .trim()
      .toLowerCase();
    const answer = String(field.answer ?? '').trim();
    if (key && answer && !answers.has(key)) answers.set(key, { question: field.question, answer });
  }

  const take = (keys) => {
    for (const key of keys) {
      if (answers.has(key)) {
        const { answer } = answers.get(key);
        answers.delete(key);
        return answer;
      }
    }
    return undefined;
  };
  const takeMatching = (pattern) => take([...answers.keys()].filter((key) => pattern.test(key)));

  const fullName =
    take(['full_name']) ?? [take(['first_name']), take(['last_name'])].filter(Boolean).join(' ');
  const phone = take(PHONE_KEYS) ?? takeMatching(PHONE_LIKE_KEY);

  const emailAnswer = take(EMAIL_KEYS)?.toLowerCase();
  const email =
    emailAnswer && emailAnswer.length <= MAX_EMAIL_LENGTH && emailFormat.safeParse(emailAnswer).success
      ? emailAnswer
      : undefined;

  const city = clip(take(['city']), LEAD_LIMITS.city);
  const pincodeAnswer = take(PINCODE_KEYS);
  const pincode = pincodeAnswer && PINCODE_FORMAT.test(pincodeAnswer) ? pincodeAnswer : undefined;
  // Not a pincode we can store as one: keep what they typed as an answer instead.
  if (pincodeAnswer && !pincode) answers.set('pincode', { question: 'Pincode', answer: pincodeAnswer });

  let interest;
  const formAnswers = [];
  for (const [key, { question, answer }] of answers) {
    // Checked on the key and the question text: some sources give custom questions opaque keys.
    const questionKey = asKey(question);
    if (NEVER_STORE_KEY.test(key) || NEVER_STORE_KEY.test(questionKey)) continue;
    const text = readable(answer);
    if (!interest && (INTEREST_KEY.test(key) || INTEREST_KEY.test(questionKey))) {
      interest = clip(text, LEAD_LIMITS.interest);
    }
    if (formAnswers.length < LEAD_LIMITS.formAnswers) {
      formAnswers.push({
        question: clip(question || humanize(key), LEAD_LIMITS.formQuestion),
        answer: clip(text, LEAD_LIMITS.formAnswer),
      });
    }
  }

  return {
    name: clip(fullName, LEAD_LIMITS.name) ?? 'Name not given',
    phone,
    email,
    city,
    pincode,
    interest,
    formAnswers,
  };
}

/** Campaign details without empty values, each clipped; undefined if there are none. */
export function compactCampaign(object) {
  const entries = Object.entries(object)
    .map(([key, value]) => [key, clip(value, LEAD_LIMITS.campaignField)])
    .filter(([, value]) => value !== undefined);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}
