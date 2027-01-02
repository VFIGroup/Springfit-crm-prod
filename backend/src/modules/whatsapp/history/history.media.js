/**
 * Showing the photos, videos, voice notes and documents of imported chats (docs/whatsapp-history-media.md).
 *
 * ConvertWay's own files were copied into our private storage, under convertway-media/<brand>/. A
 * message keeps ConvertWay's link; the copy's name is made from it. The browser gets neither: it
 * asks for "file 0 of this message", and after checking who asks, gets a signed link for 20 minutes.
 *
 * What a file is comes from its first bytes. ConvertWay's names are often wrong: nearly every
 * ".mp3" is an Ogg voice note. Anything not known to be safe to show can only be downloaded.
 */
import path from 'node:path';
import { logger } from '#config/logger.js';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { leadAccessFilter } from '#modules/lead/lead.access.js';
import { Lead } from '#modules/lead/lead.model.js';
import { fileLink, peekStoredFile } from '#services/file-storage.js';
import { hasPermission } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { HistoryChat, HistoryImport, HistoryMessage, HistoryReview } from './history.model.js';
import { unpackBody } from './history.store.js';
import { copyNameFor, isConvertWayFile } from './history.text.js';

const FOLDER = 'convertway-media';
export const copyKey = (brand, link) => `${FOLDER}/${brand}/${copyNameFor(link)}`;

// ---- What kind of file it is ----

const OFFICE = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
};
const show = (kind, mimeType, extension) => ({ kind, mimeType, extension, preview: true });
const keep = (mimeType, extension) => ({ kind: 'document', mimeType, extension, preview: false });
const extensionOf = (name) =>
  path
    .extname(String(name ?? ''))
    .slice(1)
    .toLowerCase();

/** `head`: the first 64 bytes. `said`: the kind in the export; `names`: where an extension may be found. */
export function fileTypeOf(head, { said, names = [] } = {}) {
  const at = (offset, text) => head.subarray(offset, offset + text.length).toString('latin1') === text;
  if (at(0, '\xff\xd8\xff')) return show('image', 'image/jpeg', 'jpg');
  if (at(0, '\x89PNG\r\n')) return show('image', 'image/png', 'png');
  if (at(0, 'RIFF') && at(8, 'WEBP')) return show('image', 'image/webp', 'webp');
  if (at(0, 'GIF8')) return show('image', 'image/gif', 'gif');
  if (at(0, '%PDF')) return show('document', 'application/pdf', 'pdf');
  if (at(0, 'OggS')) return show('audio', 'audio/ogg', 'ogg');
  if (at(0, 'ID3')) return show('audio', 'audio/mpeg', 'mp3');
  if (at(0, '#!AMR')) return show('audio', 'audio/amr', 'amr');
  if (at(4, 'ftyp')) {
    if (at(8, '3gp')) return show('video', 'video/3gpp', '3gp');
    return said === 'audio' || at(8, 'M4A')
      ? show('audio', 'audio/mp4', 'm4a')
      : show('video', 'video/mp4', 'mp4');
  }
  // MPEG audio starts with eleven 1-bits; the two after them tell AAC from MP3.
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) {
    return (head[1] & 0x06) === 0 ? show('audio', 'audio/aac', 'aac') : show('audio', 'audio/mpeg', 'mp3');
  }
  const named = names.map(extensionOf).find((extension) => OFFICE[extension]);
  const office = at(0, 'PK\x03\x04') ? /x$/ : at(0, '\xd0\xcf\x11\xe0') ? /[^x]$/ : null;
  if (office && named && office.test(named)) return keep(OFFICE[named], named);
  if (at(0, 'PK\x03\x04')) return keep('application/zip', 'zip');
  return keep('application/octet-stream', 'bin');
}

const MEDIA_EXTENSION = /\.(jpe?g|png|webp|gif|mp3|mp4|m4a|ogg|oga|opus|amr|aac|3gp)$/i;
const SAME = { jpeg: 'jpg', oga: 'ogg', opus: 'ogg' };

/** The name it is saved under: its own, with the extension of what it really is ("voice.mp3" -> "voice.ogg"). */
function downloadName(name, type, at) {
  const given = String(name ?? '')
    .replace(/[\p{Cc}\p{Cf}/\\:*?"<>|]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const extension = extensionOf(given);
  const base = given || `WhatsApp ${type.kind} ${at.toISOString().slice(0, 10)}`;
  if ((SAME[extension] ?? extension) === type.extension) return base.slice(-150);
  const stem = type.kind === 'document' ? base : base.replace(MEDIA_EXTENSION, '');
  return `${stem.slice(0, 140)}.${type.extension}`;
}

// ---- Links ----

const notFound = () => ApiError.notFound('File not found');

async function linkTo(brand, file, at) {
  const [said, link, name] = file ?? [];
  if (!link || !isConvertWayFile(link)) throw notFound();
  const key = copyKey(brand, link);
  let found;
  try {
    found = await peekStoredFile(key);
  } catch (error) {
    logger.error({ reason: error.name, brand }, 'Imported chat file: the storage did not answer');
    throw new ApiError(503, 'The file storage can’t be reached right now. Try again in a minute.', {
      code: 'HISTORY_FILE_STORAGE',
    });
  }
  if (!found) {
    throw ApiError.notFound('The CRM has no copy of this file.', { code: 'HISTORY_FILE_MISSING' });
  }
  if (found.size === 0) {
    throw ApiError.notFound('This file is empty. It was already empty in ConvertWay.', {
      code: 'HISTORY_FILE_EMPTY',
    });
  }
  const type = fileTypeOf(found.head, { said, names: [name, link && new URL(link).pathname] });
  const filename = downloadName(name, type, at);
  const [view, download] = await Promise.all([
    type.preview ? fileLink(key, { contentType: type.mimeType }) : null,
    fileLink(key, { contentType: type.mimeType, download: filename }),
  ]);
  return {
    kind: type.kind,
    mimeType: type.mimeType,
    filename,
    size: found.size,
    url: view?.url ?? null,
    downloadUrl: download.url,
    expiresAt: download.expiresAt,
  };
}

/**
 * Links to one file of an imported message, for whoever may see that chat: people who can open a
 * lead of this person with this brand (the rule for live files), and those who can open Imported chats.
 */
export async function historyFile(actor, messageId, index) {
  const message = await HistoryMessage.findById(messageId).select('chat at body').lean();
  const chat = message && (await HistoryChat.findById(message.chat).select('brand phoneHash').lean());
  const visible =
    chat &&
    (hasPermission(actor, P.WHATSAPP_HISTORY_IMPORT) ||
      (await Lead.exists({
        $and: [{ brand: chat.brand, phoneHash: chat.phoneHash }, leadAccessFilter(actor)],
      })));
  if (!visible) throw notFound();
  return linkTo(chat.brand, unpackBody(message.body).files?.[index], message.at);
}

/** The same for a message waiting for a decision (the route lets in only people who import). */
export async function reviewFile(reviewId, index) {
  const item = await HistoryReview.findById(reviewId).lean();
  const batch = item?.fields?.body && (await HistoryImport.findById(item.batch).select('brand').lean());
  if (!batch) throw notFound();
  return linkTo(batch.brand, unpackBody(item.fields.body).files?.[index], item.fields.at);
}
