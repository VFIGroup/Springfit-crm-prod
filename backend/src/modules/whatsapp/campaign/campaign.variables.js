/**
 * Personalisation: where each template variable's value comes from, the values for one recipient,
 * and what WhatsApp's rules say about them. The message itself (Meta's components, the preview) is
 * built by the Templates module's template-compat.js, the same as for a chat.
 *
 * A campaign names a blank by { part, key }: header/1, body/2, body/customer_name, button-0/1 (the
 * ending of a link), button-1/coupon (a copy-code button). template-compat.js calls the same blanks
 * slots: "header:1", "body:2", "button:0", "button:1:coupon".
 */
import {
  analyzeTemplate,
  buildComponents,
  checkValues,
  HEADER_MEDIA,
  previewText,
  renderPreview,
} from '../template-compat.js';

export const SOURCE_INFO = Object.freeze([
  { key: 'customer_name', label: 'Customer name' },
  { key: 'first_name', label: 'First name' },
  { key: 'product', label: 'Product of interest' },
  { key: 'city', label: 'City' },
  { key: 'state', label: 'State' },
  { key: 'executive', label: 'Sales executive' },
  { key: 'static', label: 'Same text for everyone' },
  { key: 'column', label: 'Column of the imported file' },
]);

const ATTRIBUTE_OF = {
  customer_name: 'name',
  first_name: 'firstName',
  product: 'product',
  city: 'city',
  state: 'state',
  executive: 'executive',
};

const MAX_VALUE = 1000;
// WhatsApp refuses parameters with new lines, tabs or more than 4 spaces in a row.
const clean = (value) =>
  String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {4,}/g, '   ')
    .trim()
    .slice(0, MAX_VALUE);

export const variableId = (variable) => `${variable.part}.${variable.key}`;

/** template-compat slot -> { part, key }. */
export const variableOfSlot = (slot) =>
  slot.part === 'button'
    ? { part: `button-${slot.index}`, key: slot.key }
    : { part: slot.part, key: slot.key };

/** { part, key } -> template-compat slot id. */
function slotOf({ part, key }) {
  if (!part.startsWith('button-')) return `${part}:${key}`;
  const index = part.slice('button-'.length);
  return key === 'coupon' ? `button:${index}:coupon` : `button:${index}`;
}

const slotValues = (template, values) =>
  Object.fromEntries(
    (template.variables ?? []).map((variable) => [slotOf(variable), values[variableId(variable)] ?? '']),
  );

export const needsHeaderMedia = (template) => Boolean(HEADER_MEDIA[template?.header?.format]);
const mappingFor = (mappings, variable) =>
  mappings.find((item) => item.part === variable.part && item.key === variable.key);
const oneLine = (text) => String(text).replace(/\.$/, '');

/** Problems with a campaign's mapping (empty when it can be sent). */
export function mappingProblems(template, mappings = [], { columns = [], headerMedia = null } = {}) {
  if (!template) return [{ field: 'template', message: 'Choose a template' }];
  const problems = analyzeTemplate(template).problems.map((problem) => ({
    field: 'template',
    message: problem.message,
  }));
  for (const variable of template.variables ?? []) {
    const field = variableId(variable);
    const mapping = mappingFor(mappings, variable);
    if (!mapping) {
      problems.push({ field, message: 'Choose where this value comes from' });
      continue;
    }
    if (mapping.source === 'static' && !clean(mapping.value)) {
      problems.push({ field, message: 'Type the text to use' });
    } else if (mapping.source === 'static') {
      const wrong = valueProblems(template, { [field]: clean(mapping.value) }).find(
        (item) => item.id === field,
      );
      if (wrong) problems.push({ field, message: oneLine(wrong.message) });
    }
    if (mapping.source === 'column' && !columns.includes(mapping.column)) {
      problems.push({ field, message: 'Choose a column of an imported file' });
    }
  }
  if (needsHeaderMedia(template)) {
    const { label } = HEADER_MEDIA[template.header.format];
    if (!headerMedia?.mediaId) {
      problems.push({ field: 'headerMedia', message: `Choose the ${label.toLowerCase()} for the header` });
    } else if (headerMedia.kind && headerMedia.kind !== template.header.format) {
      problems.push({ field: 'headerMedia', message: `The header needs a ${label.toLowerCase()}` });
    }
  }
  return problems;
}

/** WhatsApp's rules for filled-in values: [{ id, code, message }] (missing ones included). */
function valueProblems(template, values) {
  const analysis = analyzeTemplate(template);
  const ids = new Map((template.variables ?? []).map((variable) => [slotOf(variable), variableId(variable)]));
  return checkValues(
    analysis,
    slotValues(template, values),
    // The header file is checked when it is chosen, not per person.
    analysis.media ? { mimeType: analysis.media.types[0], size: 1 } : null,
  ).map((problem) => ({ id: ids.get(problem.slot) ?? problem.slot, ...problem }));
}

/**
 * One recipient's values: { values: { 'body.1': 'Asha', … }, missing: ['body.2'], invalid: [] }.
 * Someone with a missing value (empty and no fallback) or one WhatsApp would refuse can't be sent
 * this campaign.
 */
export function resolveValues(template, mappings, person) {
  const values = {};
  const missing = [];
  for (const variable of template.variables ?? []) {
    const id = variableId(variable);
    const mapping = mappingFor(mappings, variable);
    let value = '';
    if (mapping?.source === 'static') value = mapping.value;
    else if (mapping?.source === 'column') value = person.columns?.[mapping.column];
    else if (mapping) value = person.attributes?.[ATTRIBUTE_OF[mapping.source]];
    value = clean(value) || clean(mapping?.fallback);
    if (!value) missing.push(id);
    values[id] = value;
  }
  const invalid = missing.length ? [] : valueProblems(template, values).map((problem) => problem.id);
  return { values, missing, invalid };
}

/** What the recipient reads (header, body, footer), for previews and the chat. */
export const renderText = (template, values) =>
  previewText(renderPreview(analyzeTemplate(template), slotValues(template, values)));

/** Meta's template components for one recipient. `media` is { waMediaId, filename } or null. */
export const componentsFor = (template, values, media) =>
  buildComponents(analyzeTemplate(template), slotValues(template, values), media);
