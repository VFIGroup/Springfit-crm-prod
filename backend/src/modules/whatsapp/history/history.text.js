/**
 * Cleaning up the text of an exported chat message (docs/whatsapp-history.md): characters broken by
 * a wrong encoding, HTML formatting, and links to files. Pure functions; nothing here reads the
 * database or opens a link.
 */
import { createHash } from 'node:crypto';

// Longer than any WhatsApp message with its HTML; anything beyond is cut.
const MAX_INPUT = 64_000;
export const MAX_TEXT = 8192;
const MAX_ATTACHMENTS = 10;
const MAX_URL = 2000;

// ---- Broken characters ("ðŸ˜Š" -> "😊", "â€™" -> "’") ----

// The characters Windows-1252 shows for bytes 0x80-0x9F.
const CP1252 = new Map(
  Object.entries({
    0x80: '€',
    0x82: '‚',
    0x83: 'ƒ',
    0x84: '„',
    0x85: '…',
    0x86: '†',
    0x87: '‡',
    0x88: 'ˆ',
    0x89: '‰',
    0x8a: 'Š',
    0x8b: '‹',
    0x8c: 'Œ',
    0x8e: 'Ž',
    0x91: '‘',
    0x92: '’',
    0x93: '“',
    0x94: '”',
    0x95: '•',
    0x96: '–',
    0x97: '—',
    0x98: '˜',
    0x99: '™',
    0x9a: 'š',
    0x9b: '›',
    0x9c: 'œ',
    0x9e: 'ž',
    0x9f: 'Ÿ',
  }).map(([byte, char]) => [char, Number(byte)]),
);

/** The byte this character was before it was read as Windows-1252 (or Latin-1), or -1. */
function byteOf(char) {
  const code = char.charCodeAt(0);
  return code <= 0xff ? code : (CP1252.get(char) ?? -1);
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** One pass: every run that is valid UTF-8 read with the wrong encoding becomes what it was. */
function repairOnce(text) {
  let out = '';
  let copied = 0;
  for (let i = 0; i < text.length; i += 1) {
    const lead = byteOf(text[i]);
    const length =
      lead >= 0xc2 && lead <= 0xdf
        ? 2
        : lead >= 0xe0 && lead <= 0xef
          ? 3
          : lead >= 0xf0 && lead <= 0xf4
            ? 4
            : 0;
    if (!length || i + length > text.length) continue;
    const bytes = new Uint8Array(length);
    bytes[0] = lead;
    let valid = true;
    for (let j = 1; j < length && valid; j += 1) {
      const byte = byteOf(text[i + j]);
      valid = byte >= 0x80 && byte <= 0xbf;
      bytes[j] = byte;
    }
    if (!valid) continue;
    let fixed;
    try {
      fixed = utf8.decode(bytes);
    } catch {
      continue; // not UTF-8 after all
    }
    out += text.slice(copied, i) + fixed;
    i += length - 1;
    copied = i + 1;
  }
  return copied === 0 ? text : out + text.slice(copied);
}

/**
 * Undoes "UTF-8 read as Windows-1252", also when it happened more than once. Text that is already
 * right stays as it is. `broken`: some characters are beyond repair (bytes were lost).
 */
export function repairEncoding(input) {
  let text = input;
  for (let round = 0; round < 3; round += 1) {
    const next = repairOnce(text);
    if (next === text) break;
    text = next;
  }
  return { text, repaired: text !== input, broken: /\ufffd|ðŸ|â€/.test(text) };
}

// ---- HTML -> WhatsApp text ----

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  bull: '•',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  euro: '€',
  pound: '£',
  times: '×',
  frac12: '½',
  zwj: '\u200d',
  zwnj: '\u200c',
};

/** &amp; &#39; &#x1F60A; -> the character. Once only, so "&amp;lt;b&amp;gt;" never becomes a tag. */
export function decodeEntities(text) {
  return text.replace(/&(#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,10});/gi, (match, name) => {
    if (name[0] === '#') {
      const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '';
      return String.fromCodePoint(code);
    }
    return ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? match;
  });
}

// WhatsApp's own marks, as live chats in the CRM have them.
const MARKS = { b: '*', strong: '*', i: '_', em: '_', s: '~', del: '~', strike: '~', code: '`' };
const BLOCKS = new Set(
  'p div li ul ol tr table tbody thead h1 h2 h3 h4 h5 h6 blockquote section article header footer pre'.split(
    ' ',
  ),
);
const INLINE = new Set(
  'span font u small big sup sub label mark ins center td th button body html'.split(' '),
);
const MEDIA_TAGS = {
  img: 'image',
  video: 'video',
  audio: 'audio',
  source: null,
  iframe: 'document',
  embed: 'document',
};
const KNOWN = new Set([
  ...Object.keys(MARKS),
  ...BLOCKS,
  ...INLINE,
  ...Object.keys(MEDIA_TAGS),
  'a',
  'br',
  'hr',
]);
// No "<" inside a tag and short attribute values: a stray "<" can't swallow the message.
const TAG = /<(\/?)([a-z][a-z\d]*)((?:\s(?:"[^"]{0,4000}"|'[^']{0,4000}'|[^'"<>]){0,400})?)\/?>/gi;

const attribute = (attributes, name) => {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attributes);
  return match ? decodeEntities(match[1] ?? match[2] ?? match[3] ?? '').trim() : '';
};

/** An http(s) address that can be stored and shown as a link, or null (javascript:, data:…). */
export function safeUrl(value) {
  const text = String(value ?? '').trim();
  if (!/^https?:\/\//i.test(text) || text.length > MAX_URL || /[\s<>"]/.test(text)) return null;
  try {
    const url = new URL(text);
    return url.username || url.password ? null : text;
  } catch {
    return null;
  }
}

const KINDS = [
  ['image', /\.(jpe?g|png|webp|gif|heic|bmp)$/i],
  ['video', /\.(mp4|3gpp?|mov|webm|m4v)$/i],
  ['audio', /\.(ogg|oga|opus|mp3|m4a|aac|amr|wav)$/i],
  ['document', /\.(pdf|docx?|xlsx?|pptx?|csv|txt|zip|vcf)$/i],
];

/** What kind of file a link points to, from its name; null when it doesn't say. */
export function fileKind(url) {
  try {
    const { pathname } = new URL(url);
    return KINDS.find(([, pattern]) => pattern.test(decodeURIComponent(pathname)))?.[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * HTML -> plain text with WhatsApp's marks, plus the files it shows. Only real HTML tags are read:
 * "a < b", "<3" and "<name>" stay as typed. The result is plain text, never HTML.
 */
export function htmlToText(input) {
  const files = [];
  const source = input
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|title|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/(<br\s*\/?>)\r?\n/gi, '$1');
  // A stack of open marks and links; each holds the text written inside it so far.
  const stack = [{ tag: null, text: '' }];
  const write = (text) => {
    stack.at(-1).text += text;
  };
  const newline = () => {
    const open = stack.findLast((item) => item.text !== '');
    if (open && !open.text.endsWith('\n')) write('\n');
  };
  const close = (item) => {
    stack.pop();
    if (item.tag === 'a') {
      const label = item.text.trim();
      const url = safeUrl(item.href);
      const kind = url && fileKind(url);
      if (url && kind) {
        files.push({ kind, url });
        write(label && label !== url ? item.text : '');
      } else if (url && label && !label.includes(url) && url.replace(/\/$/, '') !== label)
        write(`${item.text} (${url})`);
      else write(label ? item.text : (url ?? ''));
      return;
    }
    // "<b> hi </b>" -> " *hi* ": WhatsApp ignores marks with a space inside. Line by line, too.
    write(
      item.text.replace(/[^\n]+/g, (line) =>
        line.replace(/^(\s*)(.*?)(\s*)$/, (_all, before, text, after) =>
          text ? `${before}${item.mark}${text}${item.mark}${after}` : line,
        ),
      ),
    );
  };

  let html = false;
  let last = 0;
  for (const match of source.matchAll(TAG)) {
    const tag = match[2].toLowerCase();
    if (!KNOWN.has(tag)) continue;
    html = true;
    write(decodeEntities(source.slice(last, match.index)));
    last = match.index + match[0].length;
    const closing = match[1] === '/';
    if (tag === 'br' || tag === 'hr') write('\n');
    else if (tag in MEDIA_TAGS) {
      if (closing) continue;
      const alt = attribute(match[3], 'alt');
      const url = safeUrl(attribute(match[3], 'src'));
      // Emoji are often small pictures with the character as their text.
      if (alt && /\p{Extended_Pictographic}/u.test(alt) && alt.length <= 16) write(alt);
      else if (url) files.push({ kind: fileKind(url) ?? MEDIA_TAGS[tag] ?? 'document', url });
    } else if (BLOCKS.has(tag)) {
      newline();
      if (tag === 'li' && !closing) write('• ');
    } else if (tag === 'td' || tag === 'th') {
      if (closing) write(' ');
    } else if (tag === 'a' || tag in MARKS) {
      if (!closing)
        stack.push({
          tag,
          mark: MARKS[tag],
          href: tag === 'a' ? attribute(match[3], 'href') : null,
          text: '',
        });
      else if (stack.some((item) => item.tag === tag)) {
        // Tags closed in the wrong order: everything opened inside closes too.
        while (stack.at(-1).tag !== tag) close(stack.at(-1));
        close(stack.at(-1));
      }
    }
  }
  write(decodeEntities(source.slice(last)));
  while (stack.length > 1) close(stack.at(-1));
  return { text: stack[0].text, files, html };
}

// ConvertWay's own storage. Photos and files in exports point here; any other link in a message is
// just a link somebody wrote.
const CONVERTWAY_HOSTS = new Set([
  'convertway-378311506727.s3.ap-south-1.amazonaws.com',
  'convertway-378311506727.s3-ap-south-1.amazonaws.com',
]);
export function isConvertWayFile(link) {
  try {
    const url = new URL(link);
    return url.protocol === 'https:' && !url.port && CONVERTWAY_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

/** What our copy of a ConvertWay file is called: made from the link, so each link finds its copy. */
export function copyNameFor(link) {
  const extension = /\.[a-z\d]{1,5}$/i.exec(new URL(link).pathname)?.[0].toLowerCase() ?? '';
  return `${createHash('sha256').update(link).digest('hex').slice(0, 32)}${extension}`;
}

/** A place on the map from an export, or null. */
function placeOf(value) {
  const [latitude, longitude] = [Number(value?.latitude), Number(value?.longitude)];
  if (!value || !(Math.abs(latitude) <= 90) || !(Math.abs(longitude) <= 180)) return null;
  const words = (text) => (typeof text === 'string' ? cleanMessage(text).text.slice(0, 300) || null : null);
  return { latitude, longitude, name: words(value.name), address: words(value.address) };
}

/**
 * ConvertWay exports everything but plain text as JSON: {"type":"image","media_url":"…","text":"…"}.
 * -> { type, text, url, name, location }, or null when it is an ordinary message (also one that
 * only looks like JSON: it then shows as it was written).
 */
export function unpackMessage(raw) {
  const input = String(raw ?? '').trim();
  if (!input.startsWith('{"') || !input.endsWith('}') || input.length > MAX_INPUT) return null;
  let data;
  try {
    data = JSON.parse(input);
  } catch {
    return null;
  }
  if (typeof data.type !== 'string' || !('media_url' in data)) return null;
  return {
    type: data.type,
    text: typeof data.text === 'string' ? data.text : '',
    url: safeUrl(data.media_url),
    name: typeof data.original_name === 'string' ? data.original_name : '',
    location: placeOf(data.location),
  };
}

/**
 * A message as exported -> { text, files, repaired, broken, html, cut }. `files`: links to photos
 * and documents, in order, each once. `type` is the export's own message type, if it has one.
 */
export function cleanMessage(raw, type = '') {
  const input = String(raw ?? '').slice(0, MAX_INPUT);
  const encoding = repairEncoding(input);
  const converted = htmlToText(encoding.text);
  let text = converted.text
    .replace(/\r\n?/g, '\n')
    // Control characters (never line breaks or tabs); emoji joiners stay.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const files = [...converted.files];

  // A message that is only a link to a file, or a media message whose text has the link.
  const mediaType = /image|photo|video|audio|voice|document|file|sticker|media/i
    .exec(type)?.[0]
    ?.toLowerCase();
  for (const [link] of text.matchAll(/https?:\/\/[^\s<>"]+/gi)) {
    const url = safeUrl(link);
    if (!url) continue;
    const alone = text === link;
    const kind = fileKind(url);
    if (!(alone && (kind || mediaType)) && !(mediaType && kind)) continue;
    files.push({
      kind:
        kind ??
        { photo: 'image', voice: 'audio', file: 'document', media: 'document', sticker: 'image' }[
          mediaType
        ] ??
        mediaType,
      url,
    });
    text = text.replace(link, '').trim();
  }
  const unique = [...new Map(files.map((file) => [file.url, file])).values()].slice(0, MAX_ATTACHMENTS);
  const cut = text.length > MAX_TEXT;
  if (cut) text = text.slice(0, MAX_TEXT).replace(/[\ud800-\udbff]$/, '');
  return {
    text,
    files: unique,
    repaired: encoding.repaired,
    broken: encoding.broken,
    html: converted.html,
    cut,
  };
}

/**
 * The text as compared for duplicates: letters and digits only, so bold marks, line breaks, emoji
 * broken in one export and punctuation don't matter. Messages without any (only "👍") compare as
 * they are.
 */
export function comparableText(text) {
  const plain = String(text ?? '')
    .normalize('NFKC')
    .toLowerCase();
  return plain.replace(/[^\p{L}\p{M}\p{N}]+/gu, '') || plain.replace(/\s+/g, '');
}

// ---- Do links to files expire? ----

const fromSeconds = (value) => (/^\d{9,11}$/.test(value ?? '') ? new Date(Number(value) * 1000) : null);
/** "20261227T083000Z" (AWS and Google signatures) -> Date, or null. */
function signedAt(value) {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value ?? '');
  return match ? new Date(Date.UTC(match[1], match[2] - 1, match[3], match[4], match[5], match[6])) : null;
}

/**
 * What a file link says about itself, without opening it: { host, expiresAt, expiry }.
 *   expiry: 'signed' (a signed link with an end date), 'meta' (WhatsApp's own link: about five
 *   minutes, and only with our token) or 'none' (no end date in the link; it can still be deleted).
 */
export function linkExpiry(link) {
  const url = new URL(link);
  const query = new Map([...url.searchParams].map(([key, value]) => [key.toLowerCase(), value]));
  const host = url.hostname.toLowerCase();
  if (/(^|\.)(fbsbx\.com|fbcdn\.net|whatsapp\.net)$/.test(host))
    return { host, expiry: 'meta', expiresAt: null };
  for (const prefix of ['x-amz', 'x-goog']) {
    const start = signedAt(query.get(`${prefix}-date`));
    const seconds = Number(query.get(`${prefix}-expires`));
    if (start && seconds > 0)
      return { host, expiry: 'signed', expiresAt: new Date(start.getTime() + seconds * 1000) };
  }
  const expires = fromSeconds(query.get('expires'));
  if (expires) return { host, expiry: 'signed', expiresAt: expires };
  const azure = query.has('sig') && query.get('se') ? new Date(query.get('se')) : null;
  if (azure && !Number.isNaN(azure.getTime())) return { host, expiry: 'signed', expiresAt: azure };
  return { host, expiry: 'none', expiresAt: null };
}
