/**
 * Personalisation: where each template variable's value comes from, the values for one
 * recipient, the Meta components that carry them, and the text a recipient sees (previews).
 */

export const SOURCE_INFO = Object.freeze([
  { key: 'customer_name', label: 'Customer name' },
  { key: 'first_name', label: 'First name' },
  { key: 'product', label: 'Product of interest' },
  { key: 'city', label: 'City' },
  { key: 'executive', label: 'Sales executive' },
  { key: 'static', label: 'Same text for everyone' },
  { key: 'column', label: 'Column of the imported file' },
]);

const ATTRIBUTE_OF = {
  customer_name: 'name',
  first_name: 'firstName',
  product: 'product',
  city: 'city',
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
const MEDIA_FORMATS = new Set(['IMAGE', 'VIDEO', 'DOCUMENT']);
export const needsHeaderMedia = (template) => MEDIA_FORMATS.has(template?.header?.format);

/** Problems with a campaign's mapping (empty when it can be sent). */
export function mappingProblems(template, mappings = [], { columns = [], headerMedia = null } = {}) {
  const problems = [];
  if (!template) return [{ field: 'template', message: 'Choose a template' }];
  if (template.header?.format === 'LOCATION') {
    problems.push({ field: 'template', message: 'Location headers are not supported in campaigns yet' });
  }
  for (const variable of template.variables ?? []) {
    const id = variableId(variable);
    const mapping = mappings.find((item) => item.part === variable.part && item.key === variable.key);
    if (!mapping) {
      problems.push({ field: id, message: 'Choose where this value comes from' });
      continue;
    }
    if (mapping.source === 'static' && !clean(mapping.value)) {
      problems.push({ field: id, message: 'Type the text to use' });
    }
    if (mapping.source === 'column' && !columns.includes(mapping.column)) {
      problems.push({ field: id, message: 'Choose a column of an imported file' });
    }
  }
  if (needsHeaderMedia(template)) {
    const link = headerMedia?.link ?? '';
    if (!/^https:\/\/[^\s]+$/i.test(link)) {
      problems.push({ field: 'headerMedia', message: 'Give an https link to the header file' });
    }
  }
  return problems;
}

/**
 * One recipient's values: { values: { 'body.1': 'Asha', … }, missing: ['body.2'] }. A missing
 * value (empty and no fallback) means the recipient can't be sent this campaign.
 */
export function resolveValues(template, mappings, recipient) {
  const values = {};
  const missing = [];
  for (const variable of template.variables ?? []) {
    const id = variableId(variable);
    const mapping = mappings.find((item) => item.part === variable.part && item.key === variable.key);
    let value = '';
    if (mapping?.source === 'static') value = mapping.value;
    else if (mapping?.source === 'column') value = recipient.columns?.[mapping.column];
    else if (mapping) value = recipient.attributes?.[ATTRIBUTE_OF[mapping.source]];
    value = clean(value) || clean(mapping?.fallback);
    if (!value) missing.push(id);
    values[id] = value;
  }
  return { values, missing };
}

const fill = (text, part, values) =>
  String(text ?? '').replace(/\{\{\s*([\w]+)\s*\}\}/g, (match, key) => values[`${part}.${key}`] || match);

/** What the recipient reads (header, body, footer), for previews and the chat. */
export function renderText(template, values) {
  return [
    template.header?.format === 'TEXT' ? fill(template.header.text, 'header', values) : null,
    fill(template.body, 'body', values),
    template.footer,
  ]
    .filter(Boolean)
    .join('\n\n');
}

const textParameter = (key, value) => ({
  type: 'text',
  text: value,
  ...(!/^\d+$/.test(key) && { parameter_name: key }),
});

/** Meta's template components for one recipient. */
export function buildComponents(template, values, headerMedia) {
  const components = [];
  const variables = template.variables ?? [];
  if (needsHeaderMedia(template)) {
    const kind = template.header.format.toLowerCase();
    components.push({
      type: 'header',
      parameters: [
        {
          type: kind,
          [kind]: {
            link: headerMedia.link,
            ...(kind === 'document' && headerMedia.filename && { filename: headerMedia.filename }),
          },
        },
      ],
    });
  } else {
    const header = variables.filter((v) => v.part === 'header');
    if (header.length) {
      components.push({
        type: 'header',
        parameters: header.map((v) => textParameter(v.key, values[variableId(v)])),
      });
    }
  }
  const body = variables.filter((v) => v.part === 'body');
  if (body.length) {
    components.push({
      type: 'body',
      parameters: body.map((v) => textParameter(v.key, values[variableId(v)])),
    });
  }
  for (const variable of variables.filter((v) => v.part.startsWith('button-'))) {
    components.push({
      type: 'button',
      sub_type: 'url',
      index: variable.part.slice('button-'.length),
      parameters: [{ type: 'text', text: values[variableId(variable)] }],
    });
  }
  return components;
}
