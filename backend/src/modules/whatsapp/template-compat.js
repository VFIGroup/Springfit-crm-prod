/**
 * What the CRM can send of a WhatsApp template, and how. Pure: no database, no Meta, no clock.
 *
 * Works on Meta's own template parts (`components`, as stored by the template library), so a
 * template is read the way Meta will read the message:
 *
 * - analyzeTemplate(template): the slots to fill (header, body, dynamic link, coupon code), the
 *   media header it needs, its buttons, and why it can't be sent from the CRM (if it can't).
 * - checkValues(analysis, values, media): Meta's rules for the values, as a list of problems.
 * - buildComponents(analysis, values, media): the `components` of the Cloud API message.
 * - renderPreview(analysis, values): the message as the customer will see it.
 *
 * Slot ids: "header:1", "body:2", "body:customer_name" (named), "button:0" (the link of button 0),
 * "button:1:coupon" (the code of a copy-code button).
 */

// Media headers the CRM can send, with the files WhatsApp takes for them.
export const HEADER_MEDIA = Object.freeze({
  IMAGE: { label: 'Image', types: ['image/jpeg', 'image/png'], maxBytes: 5 * 1024 * 1024 },
  VIDEO: { label: 'Video', types: ['video/mp4', 'video/3gpp'], maxBytes: 16 * 1024 * 1024 },
  DOCUMENT: { label: 'Document', types: ['application/pdf'], maxBytes: 25 * 1024 * 1024 },
});

// Buttons the CRM sends (static ones need nothing; a dynamic link or a coupon needs a value).
const SENDABLE_BUTTONS = ['QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'COPY_CODE'];
const BUTTON_NAMES = {
  OTP: 'one-time code',
  FLOW: 'WhatsApp Flow',
  CATALOG: 'catalogue',
  MPM: 'multi-product',
  SPM: 'single-product',
  VOICE_CALL: 'WhatsApp call',
};

// Meta's limits for what is sent.
export const SEND_LIMITS = Object.freeze({
  headerText: 60,
  body: 1024,
  parameter: 1024,
  coupon: 15,
  url: 2000,
});

const placeholders = (text) => [
  ...new Set([...String(text ?? '').matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((match) => match[1])),
];
const isPositional = (key) => /^\d+$/.test(key);

/** The sample Meta was given for one placeholder of a header or the body, or null. */
function sampleFor(component, part, key) {
  const example = component?.example ?? {};
  const named = example[`${part}_text_named_params`];
  if (Array.isArray(named)) {
    const hit = named.find((item) => String(item?.param_name) === key);
    return (hit?.example ?? null) !== null ? String(hit.example) : null;
  }
  const list = part === 'body' ? example.body_text?.[0] : example.header_text;
  const value = Array.isArray(list) && isPositional(key) ? list[Number(key) - 1] : null;
  return (value ?? null) !== null ? String(value) : null;
}

const SLOT_LABELS = { header: 'Header', body: 'Message' };

/**
 * A template (library row or Meta's answer: `components`, `category`, `status`, `parameterFormat`)
 * -> what sending it needs. `sendable` says whether the CRM can send it at all (whatever its
 * status); `problems` say why not.
 */
export function analyzeTemplate(template) {
  const components = Array.isArray(template?.components) ? template.components : [];
  const header = components.find((part) => part.type === 'HEADER') ?? null;
  const body = components.find((part) => part.type === 'BODY') ?? null;
  const footer = components.find((part) => part.type === 'FOOTER') ?? null;
  const buttonList = components.find((part) => part.type === 'BUTTONS')?.buttons ?? [];
  const problems = [];
  const slots = [];

  if (!body?.text) problems.push({ code: 'no_body', message: 'It has no message text.' });
  if (template?.category === 'AUTHENTICATION') {
    problems.push({
      code: 'authentication',
      message:
        'Authentication templates carry sign-in codes and are sent by sign-in systems, not from chats.',
    });
  }
  for (const part of components) {
    if (['CAROUSEL', 'LIMITED_TIME_OFFER', 'CALL_PERMISSION_REQUEST'].includes(part.type)) {
      problems.push({
        code: 'component',
        message: `Its ${part.type.toLowerCase().replaceAll('_', ' ')} part isn't supported yet.`,
      });
    }
  }

  let media = null;
  if (header) {
    const format = header.format ?? 'TEXT';
    if (format === 'TEXT') {
      for (const key of placeholders(header.text)) {
        slots.push({
          slot: `header:${key}`,
          part: 'header',
          key,
          kind: 'text',
          label: `${SLOT_LABELS.header} {{${key}}}`,
          example: sampleFor(header, 'header', key),
        });
      }
    } else if (HEADER_MEDIA[format]) {
      media = { format, ...HEADER_MEDIA[format] };
    } else {
      problems.push({
        code: 'header',
        message: `Its ${String(format).toLowerCase()} header isn't supported yet.`,
      });
    }
  }
  if (body?.text) {
    for (const key of placeholders(body.text)) {
      slots.push({
        slot: `body:${key}`,
        part: 'body',
        key,
        kind: 'text',
        label: `${SLOT_LABELS.body} {{${key}}}`,
        example: sampleFor(body, 'body', key),
      });
    }
  }

  const buttons = buttonList.map((button, index) => {
    const type = String(button?.type ?? 'UNKNOWN');
    const dynamic = type === 'URL' && /\{\{\s*1\s*\}\}/.test(button.url ?? '');
    const example = Array.isArray(button.example) ? button.example[0] : (button.example ?? null);
    if (!SENDABLE_BUTTONS.includes(type)) {
      problems.push({
        code: 'button',
        message: `Its ${BUTTON_NAMES[type] ?? type.toLowerCase()} button isn't supported yet.`,
      });
    }
    if (dynamic) {
      slots.push({
        slot: `button:${index}`,
        part: 'button',
        key: '1',
        index,
        kind: 'url',
        label: `Link of “${button.text ?? `button ${index + 1}`}”`,
        example: (example ?? null) !== null ? String(example) : null,
        base: String(button.url).replace(/\{\{\s*1\s*\}\}.*$/, ''),
      });
    }
    if (type === 'COPY_CODE') {
      slots.push({
        slot: `button:${index}:coupon`,
        part: 'button',
        key: 'coupon',
        index,
        kind: 'coupon',
        label: 'Coupon code',
        example: (example ?? null) !== null ? String(example) : null,
      });
    }
    return {
      index,
      type,
      text: button?.text ?? null,
      url: button?.url ?? null,
      phone: button?.phone_number ?? null,
      dynamic,
    };
  });

  return {
    sendable: problems.length === 0,
    problems,
    category: template?.category ?? null,
    status: template?.status ?? null,
    named: template?.parameterFormat === 'NAMED' || template?.parameter_format === 'NAMED',
    media,
    header: header ? { format: header.format ?? 'TEXT', text: header.text ?? null } : null,
    body: body?.text ?? '',
    footer: footer?.text ?? null,
    buttons,
    slots,
  };
}

const fill = (text, values, part) =>
  String(text ?? '').replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) => {
    const value = values?.[`${part}:${key}`];
    return String(value ?? '').trim() !== '' ? String(value).trim() : match;
  });

/**
 * Meta's rules for the values (and the media header), as [{ slot, code, message }]: empty when
 * the message can go. `values` is { [slot]: string }; `media` is { mimeType, size } or null.
 */
export function checkValues(analysis, values = {}, media = null) {
  const problems = [];
  const add = (slot, code, message) => problems.push({ slot, code, message });
  for (const slot of analysis.slots) {
    const value = String(values[slot.slot] ?? '').trim();
    if (!value) {
      add(slot.slot, 'missing', `Fill in ${slot.label}.`);
      continue;
    }
    if (slot.kind === 'text') {
      if (/[\n\r\t]/.test(value))
        add(slot.slot, 'format', 'WhatsApp doesn’t allow new lines or tabs in a filled-in value.');
      else if (/ {5,}/.test(value))
        add(slot.slot, 'format', 'WhatsApp doesn’t allow more than four spaces in a row.');
      if (value.length > SEND_LIMITS.parameter)
        add(slot.slot, 'length', `At most ${SEND_LIMITS.parameter} characters.`);
    }
    if (slot.kind === 'url') {
      if (/\s/.test(value)) add(slot.slot, 'format', 'A link can’t contain spaces.');
      if ((slot.base ?? '').length + value.length > SEND_LIMITS.url)
        add(slot.slot, 'length', 'The link is too long.');
    }
    if (slot.kind === 'coupon') {
      if (!/^[A-Za-z0-9_-]+$/.test(value)) add(slot.slot, 'format', 'Use letters, digits, - and _ only.');
      if (value.length > SEND_LIMITS.coupon)
        add(slot.slot, 'length', `At most ${SEND_LIMITS.coupon} characters.`);
    }
  }
  if (analysis.header?.format === 'TEXT' && analysis.header.text) {
    const text = fill(analysis.header.text, values, 'header');
    if (text.length > SEND_LIMITS.headerText)
      add('header', 'length', `The filled-in header is longer than ${SEND_LIMITS.headerText} characters.`);
  }
  if (fill(analysis.body, values, 'body').length > SEND_LIMITS.body) {
    add('body', 'length', `The filled-in message is longer than ${SEND_LIMITS.body} characters.`);
  }
  if (analysis.media) {
    if (!media) add('media', 'missing', `Choose the ${analysis.media.label.toLowerCase()} for the header.`);
    else if (!analysis.media.types.includes(media.mimeType))
      add(
        'media',
        'type',
        `The header needs ${analysis.media.label.toLowerCase()} (${analysis.media.types.join(', ')}).`,
      );
    else if (media.size > analysis.media.maxBytes)
      add(
        'media',
        'size',
        `The file is larger than WhatsApp allows for ${analysis.media.label.toLowerCase()} headers.`,
      );
  }
  return problems;
}

const textParameter = (key, value) => ({
  type: 'text',
  text: value,
  ...(!isPositional(key) && { parameter_name: key }),
});

/**
 * The Cloud API `components` for the message. `media` is { waMediaId, filename? } for a media
 * header. Call checkValues first: this trusts the values.
 */
export function buildComponents(analysis, values = {}, media = null) {
  const components = [];
  const valueOf = (slot) => String(values[slot] ?? '').trim();
  const headerSlots = analysis.slots.filter((slot) => slot.part === 'header');
  if (analysis.media && media?.waMediaId) {
    const kind = analysis.media.format.toLowerCase();
    components.push({
      type: 'header',
      parameters: [
        {
          type: kind,
          [kind]: {
            id: media.waMediaId,
            ...(kind === 'document' && media.filename && { filename: media.filename }),
          },
        },
      ],
    });
  } else if (headerSlots.length) {
    components.push({
      type: 'header',
      parameters: headerSlots.map((slot) => textParameter(slot.key, valueOf(slot.slot))),
    });
  }
  const bodySlots = analysis.slots.filter((slot) => slot.part === 'body');
  if (bodySlots.length) {
    components.push({
      type: 'body',
      parameters: bodySlots.map((slot) => textParameter(slot.key, valueOf(slot.slot))),
    });
  }
  for (const slot of analysis.slots.filter((item) => item.part === 'button')) {
    components.push(
      slot.kind === 'coupon'
        ? {
            type: 'button',
            sub_type: 'copy_code',
            index: String(slot.index),
            parameters: [{ type: 'coupon_code', coupon_code: valueOf(slot.slot) }],
          }
        : {
            type: 'button',
            sub_type: 'url',
            index: String(slot.index),
            parameters: [{ type: 'text', text: valueOf(slot.slot) }],
          },
    );
  }
  return components;
}

/** The message as the customer will see it (unfilled values stay as {{…}}). */
export function renderPreview(analysis, values = {}) {
  return {
    header:
      analysis.header?.format === 'TEXT'
        ? { format: 'TEXT', text: fill(analysis.header.text, values, 'header') }
        : analysis.header
          ? { format: analysis.header.format, text: null }
          : null,
    body: fill(analysis.body, values, 'body'),
    footer: analysis.footer,
    buttons: analysis.buttons.map((button) => ({
      type: button.type,
      text: button.text,
      url: button.dynamic
        ? `${String(button.url).replace(/\{\{\s*1\s*\}\}.*$/, '')}${String(values[`button:${button.index}`] ?? '').trim() || '{{1}}'}`
        : button.url,
      phone: button.phone,
    })),
  };
}

/** The chat-friendly text of a sent template (stored, encrypted, with the message). */
export function previewText(preview) {
  return [preview.header?.text, preview.body, preview.footer].filter(Boolean).join('\n\n');
}
