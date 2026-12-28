/**
 * Maps a website enquiry form submission (sent by the lead capture script) to the input
 * ingestLead() expects.
 *
 * Website forms have no fixed field names: Shopify's contact form uses contact[name],
 * contact[phone]…, SK and Nerdy use their own ids, and the labels are whatever the form shows
 * ("Contact Number", "Your Query"…). Each field's name and label are matched against common
 * wordings to find the standard ones; the rest are kept as form answers by mapFormFields().
 */
import { LEAD_SOURCES } from '#constants/leads.js';
import { compactCampaign, humanize, mapFormFields } from '../form-answers.js';

// First match wins, checked on the field's label and then its name (both lowercased).
const STANDARD_FIELDS = [
  ['first_name', /first[\s_-]*name/],
  ['last_name', /(last|sur)[\s_-]*name/],
  ['phone_number', /phone|mobile|contact[\s_-]*(number|no)|whatsapp|\bcell\b|\btel\b/],
  ['email', /e-?mail/],
  ['post_code', /pin[\s_-]*code|\bpin\b|postal|zip/],
  ['city', /\bcity\b|\btown\b/],
  // Last: "name" alone, once first/last name and company-style names are ruled out.
  ['full_name', /^(your[\s_-]*)?(full[\s_-]*)?name\b|\bfull[\s_-]*name\b|^contact\[name\]$/],
];

/** contact[phone] -> phone; "Contact Number *" -> "contact number". */
function clean(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/^contact\[(.+)\]$/, '$1')
    .replace(/[*:]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function standardKey(label, name) {
  for (const candidate of [clean(label), clean(name), String(name ?? '').toLowerCase()]) {
    if (!candidate) continue;
    for (const [key, pattern] of STANDARD_FIELDS) if (pattern.test(candidate)) return key;
  }
  return null;
}

/**
 * A field called only "Contact" that holds a phone number (Durfi's custom mattress form and two
 * Simmons forms). The value is checked too: "Contact" can also ask for a name.
 */
function isContactNumber(label, name, value) {
  if (clean(label) !== 'contact' && clean(name) !== 'contact') return false;
  const digits = String(value ?? '').replace(/[\s()+.-]/g, '');
  return /^\d{10,15}$/.test(digits);
}

/**
 * The standard field a form field stands for. A label that mentions a phone or WhatsApp isn't enough:
 * a tick box ("Yes, send me offers on WhatsApp": "on") must never take the place of the number.
 */
function keyFor(label, name, value) {
  if (isContactNumber(label, name, value)) return 'phone_number';
  const key = standardKey(label, name);
  if (key === 'phone_number' && !/\d/.test(String(value ?? ''))) return null;
  return key;
}

/** Turns the script's fields into { key, question, answer } for mapFormFields(). */
export function toFormFields(fields = []) {
  return fields.map((field) => {
    const label = String(field.label ?? '').trim();
    const name = String(field.name ?? '').trim();
    const key =
      keyFor(label, name, field.value) ||
      clean(label || name)
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') ||
      'answer';
    return { key, question: label || humanize(clean(name)), answer: String(field.value ?? '') };
  });
}

/**
 * @param {object} submission  decrypted { fields, page, form, utm }
 * @param {object} options
 * @param {string} options.brand
 * @param {string} options.sourceRef  the submission's id
 */
export function mapWebsiteLead(submission, { brand, sourceRef }) {
  const mapped = mapFormFields(toFormFields(submission.fields));
  const { page = {}, form = {}, utm = {} } = submission;

  // Where the visitor came from, kept with the lead's answers (none of it is contact data).
  const extra = [
    ['Website page', page.path],
    ['Came from', [utm.source, utm.medium].filter(Boolean).join(' / ')],
    ['Ad campaign', utm.campaign],
    ['Ad content', utm.content],
    ['Search term', utm.term],
    ['Google click id', utm.gclid],
    ['Meta click id', utm.fbclid],
    ['Referrer', page.referrer],
  ]
    .filter(([, value]) => value)
    .map(([question, answer]) => ({ question, answer: String(answer).slice(0, 500) }));

  return {
    ...mapped,
    formAnswers: [...mapped.formAnswers, ...extra].slice(0, 30),
    brand,
    source: LEAD_SOURCES.WEBSITE,
    sourceRef,
    campaign: compactCampaign({
      name: utm.campaign,
      adSetName: utm.content,
      formId: page.path,
      formName: form.name,
    }),
  };
}
