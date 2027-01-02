/**
 * One row of a ConvertWay export -> one message, or the reason it can't be used. Pure functions.
 */
import { getCountries, getCountryCallingCode } from 'libphonenumber-js/max';
import { normalizePhone } from '#utils/phone.js';
import { cleanMessage, fileKind, unpackMessage } from './history.text.js';

// ---- Dates ----

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ZONE_MINUTES = { 'Asia/Kolkata': 330, UTC: 0 };
export const TIMEZONES = Object.freeze(Object.keys(ZONE_MINUTES));
export const DATE_ORDERS = Object.freeze(['auto', 'day_first', 'month_first']);

const TIME =
  /(?:^|[\sT,])(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?\s*([ap])?\.?(?:m\.?)?\s*(z|(?:utc|gmt)?\s*[+-]\d{2}:?\d{2}|utc|gmt|ist)?(?=$|[\s,])/i;

/**
 * What a date cell says, before deciding the order of day and month:
 * { parts: {y, m, d} | {y, a, b}, h, min, s, ms, offset, hasTime, hasSeconds }, { instant } for
 * plain timestamps, or null.
 */
export function readDate(value) {
  let text = String(value ?? '')
    .replace(/[\u00a0\u202f\u2009]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .trim();
  if (/^\d{10}$/.test(text)) return { instant: Number(text) * 1000, hasTime: true, hasSeconds: true };
  if (/^\d{13}$/.test(text)) return { instant: Number(text), hasTime: true, hasSeconds: true };
  if (text.length > 80) return null;

  const time = TIME.exec(text);
  let [h, min, s, ms, offset] = [0, 0, 0, 0, null];
  if (time) {
    [h, min, s] = [Number(time[1]), Number(time[2]), Number(time[3] ?? 0)];
    ms = time[4] ? Number(time[4].slice(0, 3).padEnd(3, '0')) : 0;
    const half = time[5]?.toLowerCase();
    if (half) {
      if (h < 1 || h > 12) return null;
      h = (h % 12) + (half === 'p' ? 12 : 0);
    }
    const zone = time[6]?.toLowerCase().replace(/\s/g, '');
    if (zone === 'ist') offset = 330;
    else if (zone) {
      const shift = /([+-])(\d{2}):?(\d{2})$/.exec(zone);
      offset = shift ? (shift[1] === '-' ? -1 : 1) * (Number(shift[2]) * 60 + Number(shift[3])) : 0;
    }
    if (h > 23 || min > 59 || s > 59) return null;
    text = `${text.slice(0, time.index)} ${text.slice(time.index + time[0].length)}`;
  }
  text = text
    .replace(/\bat\b/gi, ' ')
    .replace(/\b(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day|nesday|sday|rsday|urday)?\b/gi, ' ')
    .replace(/[,\s]+/g, ' ')
    .trim();

  const shared = { h, min, s, ms, offset, hasTime: Boolean(time), hasSeconds: Boolean(time?.[3]) };
  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  if (match) return { ...shared, parts: { y: +match[1], m: +match[2], d: +match[3] } };
  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/.exec(text);
  if (match)
    return {
      ...shared,
      parts: { y: +match[3] + (match[3].length === 2 ? 2000 : 0), a: +match[1], b: +match[2] },
    };
  match = /^(\d{1,2})(?:st|nd|rd|th)?[-/ ]([a-z]{3,9})\.?[-/ ](\d{4}|\d{2})$/i.exec(text);
  const month = (name) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  if (match && month(match[2]))
    return {
      ...shared,
      parts: { y: +match[3] + (match[3].length === 2 ? 2000 : 0), m: month(match[2]), d: +match[1] },
    };
  match = /^([a-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)? (\d{4})$/i.exec(text);
  if (match && month(match[1]))
    return { ...shared, parts: { y: +match[3], m: month(match[1]), d: +match[2] } };
  return null;
}

/** The moment a read date is, with the file's day/month order and time zone; null if impossible. */
export function toInstant(read, { dateOrder, timezone }) {
  if (!read) return null;
  if (read.instant) return new Date(read.instant);
  const { y } = read.parts;
  const [m, d] =
    read.parts.a === undefined
      ? [read.parts.m, read.parts.d]
      : dateOrder === 'month_first'
        ? [read.parts.a, read.parts.b]
        : [read.parts.b, read.parts.a];
  const local = new Date(Date.UTC(y, m - 1, d, read.h, read.min, read.s, read.ms));
  if (m < 1 || m > 12 || local.getUTCMonth() !== m - 1 || local.getUTCDate() !== d) return null;
  return new Date(local.getTime() - (read.offset ?? ZONE_MINUTES[timezone]) * 60_000);
}

// ---- Phone numbers ----

const COUNTRIES = new Set(getCountries());
const names = new Intl.DisplayNames(['en'], { type: 'region' });
const BY_NAME = new Map(getCountries().map((code) => [names.of(code)?.toLowerCase(), code]));

/** The Country column ("India", "IN", "IND", "91", "+91") -> "IN", or undefined. */
export function countryCode(value) {
  const text = String(value ?? '').trim();
  if (COUNTRIES.has(text.toUpperCase())) return text.toUpperCase();
  if (/^ind$/i.test(text)) return 'IN';
  const digits = /^\+?(\d{1,3})$/.exec(text)?.[1];
  if (digits === '91') return 'IN';
  if (digits === '1') return 'US';
  if (digits) return getCountries().find((code) => getCountryCallingCode(code) === digits);
  return BY_NAME.get(text.toLowerCase());
}

/**
 * { e164 } or { problem }. `withCountryCode`: the whole file writes numbers as WhatsApp does, country
 * code first and no plus. The Country column says "India" for nearly everyone there, so it can't help.
 */
export function readPhone(value, country, { withCountryCode = false } = {}) {
  const text = String(value ?? '')
    .trim()
    .replace(/^['=]?"?|"$/g, '')
    .replace(/^whatsapp:/i, '')
    .replace(/\.0$/, '')
    .trim();
  if (!text) return { problem: 'No phone number' };
  if (/^\d+(\.\d+)?e\+?\d+$/i.test(text)) {
    return {
      problem:
        'The phone number was shortened by a spreadsheet program (like 9.19E+11). Use the original export file',
    };
  }
  const international = withCountryCode && /^\d+$/.test(text);
  const e164 = international ? normalizePhone(`+${text}`) : normalizePhone(text, countryCode(country));
  return e164 ? { e164 } : { problem: 'Not a valid phone number' };
}

// ---- Direction, category, status ----

/** How each kind of message is stored: which side wrote it, and its short category. */
export const CATEGORIES = Object.freeze({
  whatsapp_chat_incoming: { dir: 'in', cat: 'chat' },
  whatsapp_chat_outgoing: { dir: 'out', cat: 'chat' },
  campaign: { dir: 'out', cat: 'campaign' },
  custom_flow: { dir: 'out', cat: 'flow' },
  chat_bot: { dir: 'out', cat: 'bot' },
});
const asCategory = (value) => {
  const key = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return Object.hasOwn(CATEGORIES, key) ? key : null;
};

const STATUSES = {
  sent: 'sent',
  accepted: 'sent',
  delivered: 'delivered',
  delievered: 'delivered', // ConvertWay's spelling
  read: 'read',
  seen: 'read',
  opened: 'read',
  clicked: 'read',
  replied: 'read',
  failed: 'failed',
  undelivered: 'failed',
  'not delivered': 'failed',
  rejected: 'failed',
  error: 'failed',
};

/** The export's status as one of the CRM's (null: it has none, or one the CRM doesn't know). */
export function readStatus(value, direction) {
  if (direction === 'in') return 'received';
  return (
    STATUSES[
      String(value ?? '')
        .trim()
        .toLowerCase()
        .replace(/_/g, ' ')
    ] ?? null
  );
}

/** The export's message type as a kind of file, or null for text. */
function mediaKind(type) {
  const name = /image|photo|sticker|video|audio|voice|document|file|location|contact/i
    .exec(type)?.[0]
    ?.toLowerCase();
  const same = { photo: 'image', voice: 'audio', file: 'document', contact: 'contacts' };
  return name ? (same[name] ?? name) : null;
}

const OLDEST = Date.UTC(2015, 0, 1);
const DAY = 24 * 60 * 60 * 1000;

/**
 * A row's cells -> { message } or { problem }.
 * @param {string[]} cells
 * @param {{ columns: object, width: number }} header
 * @param {{ dateOrder: string, timezone: string, withCountryCode?: boolean, now?: number }} settings
 */
export function readRow(cells, header, settings) {
  const { columns, width } = header;
  const cell = (key) => (columns[key] === undefined ? '' : (cells[columns[key]] ?? '').trim());
  const last = Math.max(columns.message, columns.phone, columns.date, columns.category ?? 0);
  // Too many cells: a comma outside quotes shifted them. Too few: a line break did. Never guessed.
  if (cells.length <= last || cells.slice(width).some((value) => value.trim() !== '')) {
    return { problem: `The row has ${cells.length} columns instead of ${width}` };
  }
  // The categories are looked for in both columns; the other one is the kind of message.
  const category = asCategory(cell('category')) ?? asCategory(cell('type'));
  if (!category && cells.length > width) {
    return { problem: `The row has ${cells.length} columns instead of ${width}` };
  }
  if (!category) {
    // Named only when it looks like a category: a shifted row could have someone's words here.
    const name = [cell('category'), cell('type')].find(
      (value) => /^[a-z]+(_[a-z]+)+$/i.test(value) && value.length <= 40,
    );
    return { problem: name ? `Unknown message category "${name}"` : 'Unknown message category' };
  }
  const type = asCategory(cell('type'))
    ? asCategory(cell('category'))
      ? ''
      : cell('category')
    : cell('type');

  const phone = readPhone(cell('phone'), cell('country'), settings);
  if (phone.problem) return { problem: phone.problem };
  const read = readDate(cell('date'));
  const at = toInstant(read, settings);
  if (!at) return { problem: cell('date') ? 'The date can’t be read' : 'No date' };
  if (!read.hasTime) return { problem: 'The date has no time, so its place in the chat is unknown' };
  if (at.getTime() < OLDEST || at.getTime() > (settings.now ?? Date.now()) + DAY) {
    return { problem: 'The date is in the future or before 2015: check the day/month order' };
  }
  const { dir, cat } = CATEGORIES[category];
  const packed = unpackMessage(cells[columns.message]);
  const { location = null, ...body } = packed
    ? cleanPacked(packed)
    : cleanMessage(cells[columns.message], type);
  // A photo or document can come without its link: kept, as "Photo". An empty text is nothing.
  const kind = packed ? packedKind(packed.type, body) : (body.files[0]?.kind ?? mediaKind(type));
  if (!body.text && !kind) return { problem: 'The message is empty' };
  return {
    message: {
      e164: phone.e164,
      at,
      dir,
      cat,
      category,
      kind: kind ?? 'text',
      status: readStatus(cell('status'), dir),
      rawStatus: cell('status').slice(0, 40),
      by: dir === 'out' && cat !== 'bot' ? repairBy(cell('repliedBy')) : '',
      location,
      ...body,
    },
  };
}

// ---- Messages exported as JSON ----

/** What a JSON message is, when it isn't plain text: "image/png", "sticker", "location", "system"… */
function packedKind(type, { text, files }) {
  if (/^(unsupported|system)$/i.test(type)) return text ? null : 'unsupported';
  // Carts and button answers only have words, whatever their type says.
  if (text && files.length === 0) return null;
  return mediaKind(type) ?? files[0]?.kind ?? 'unsupported';
}

function cleanPacked({ type, text, url, name, location }) {
  const body = cleanMessage(text);
  if (url) {
    const title = cleanMessage(name).text.replace(/\s+/g, ' ').slice(0, 150);
    const kind = fileKind(url) ?? { sticker: 'image' }[mediaKind(type)] ?? mediaKind(type) ?? 'document';
    body.files = [
      { kind, url, ...(title && { name: title }) },
      ...body.files.filter((file) => file.url !== url),
    ];
  }
  return { ...body, location };
}

/** "-", "'-", "NA" and "null" mean nobody. */
function repairBy(value) {
  const name = cleanMessage(value).text.replace(/\s+/g, ' ').slice(0, 80);
  return /^('?-+|n\/?a|null|undefined|none)$/i.test(name) ? '' : name;
}
