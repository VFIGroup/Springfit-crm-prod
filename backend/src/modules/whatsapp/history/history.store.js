/**
 * Keeping and reading imported chat history: the encrypted body, the fingerprint that stops a
 * message being stored twice, and the pages the chat screen shows.
 */
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import mongoose from 'mongoose';
import { blindIndex, decryptBytes, encryptBytes } from '#utils/field-encryption.js';
import { HistoryChat, HistoryMessage } from './history.model.js';
import { comparableText, isConvertWayFile } from './history.text.js';

const PLAIN = 0;
const DEFLATED = 1;
const COMPRESS_FROM = 120; // bytes; shorter texts don't get smaller

/** Bytes from the database (lean reads give BSON binaries) as a Buffer. */
export const toBuffer = (value) => (Buffer.isBuffer(value) ? value : Buffer.from(value.buffer));

export function packBody(content) {
  const json = Buffer.from(JSON.stringify(content));
  const small = json.length >= COMPRESS_FROM ? deflateRawSync(json) : null;
  const packed = small && small.length < json.length;
  return encryptBytes(Buffer.concat([Buffer.from([packed ? DEFLATED : PLAIN]), packed ? small : json]));
}

export function unpackBody(stored) {
  try {
    const bytes = decryptBytes(toBuffer(stored));
    const json = bytes[0] === DEFLATED ? inflateRawSync(bytes.subarray(1)) : bytes.subarray(1);
    return JSON.parse(json.toString('utf8'));
  } catch {
    return {}; // shown as "Message": one unreadable message never hides the rest of a chat
  }
}

/** Links in exports can be signed afresh each time: only the address counts, not its signature. */
function fileAddress(url) {
  const { host, pathname } = new URL(url);
  return host + pathname;
}

/** What makes two rows the same message (see the model). `nth`: 0 for the first identical one. */
export const messageKey = (brand, phoneHash, message) =>
  blindIndex(
    `wa-history:${[
      brand,
      phoneHash,
      message.dir,
      message.at.getTime(),
      comparableText(message.text),
      ...message.files.map((file) => fileAddress(file.url)),
      message.text || message.files.length ? '' : message.kind,
      ...(message.location ? [message.location.latitude, message.location.longitude] : []),
    ].join('|')}`,
  );
export const messageId = (key, nth) =>
  new mongoose.Types.ObjectId(
    Buffer.from(blindIndex(`wa-history-id:${key}:${nth}`), 'base64url').subarray(0, 12),
  );

// ---- Chats ----

/** Finds or creates the history chats of these people. Map(phoneHash -> id). */
export async function ensureChats(brand, people) {
  const hashes = [...people.keys()];
  if (hashes.length === 0) return new Map();
  await HistoryChat.bulkWrite(
    hashes.map((phoneHash) => ({
      updateOne: {
        filter: { brand, phoneHash },
        update: { $setOnInsert: { phoneEnc: people.get(phoneHash) } },
        upsert: true,
      },
    })),
    { ordered: false },
  );
  const chats = await HistoryChat.find({ brand, phoneHash: { $in: hashes } })
    .select('phoneHash')
    .lean();
  return new Map(chats.map((chat) => [chat.phoneHash, chat._id]));
}

/** Counts and dates of these chats, from their messages; chats left without any are removed. */
export async function refreshChats(chatIds) {
  const ids = [...new Map(chatIds.map((id) => [String(id), id])).values()];
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    const totals = await HistoryMessage.aggregate([
      { $match: { chat: { $in: part } } },
      {
        $group: {
          _id: '$chat',
          firstAt: { $min: '$at' },
          lastAt: { $max: '$at' },
          messages: { $sum: 1 },
          incoming: { $sum: { $cond: [{ $eq: ['$dir', 'in'] }, 1, 0] } },
        },
      },
    ]);
    if (totals.length) {
      await HistoryChat.bulkWrite(
        totals.map(({ _id, ...set }) => ({ updateOne: { filter: { _id }, update: { $set: set } } })),
        { ordered: false },
      );
    }
    const kept = new Set(totals.map((total) => String(total._id)));
    const empty = part.filter((id) => !kept.has(String(id)));
    if (empty.length) await HistoryChat.deleteMany({ _id: { $in: empty } });
  }
}

// ---- Reading ----

/**
 * The files of a message for the browser, in order. ConvertWay's own files have a copy in our
 * storage, asked for by position (history.media.js), so their link stays on the server. Any other
 * link is passed on.
 */
export const filesDTO = (files = []) =>
  files.map(([kind, url, name = null]) => ({ kind, name, url: isConvertWayFile(url) ? null : url }));

/** In the shape of a live message (whatsapp.service.js toMessageDTO), so one bubble shows both. */
export function historyMessageDTO(message) {
  const body = unpackBody(message.body);
  return {
    id: String(message._id),
    direction: message.dir,
    type: body.kind ?? 'text',
    text: body.text || null,
    filename: null,
    voice: false,
    location: body.location ?? null,
    media: null,
    template: null,
    referral: null,
    reactions: { customer: null, business: null },
    replyTo: null,
    status: message.st ?? null,
    error: null,
    sentBy: null,
    ai: null,
    rating: null,
    campaign: null,
    at: message.at,
    // From ConvertWay, before the CRM: read-only, can't be answered or reacted to.
    origin: 'history',
    history: {
      source: 'ConvertWay',
      category: message.cat,
      by: body.by || null,
      // Its status in ConvertWay when the CRM has no such status.
      status: message.st ? null : body.status || null,
      files: filesDTO(body.files),
    },
  };
}

/** A history message of this person's chat with this brand, as a place to read on from, or null. */
export async function historyCursor({ brand, phoneHash }, messageIdValue) {
  const message = await HistoryMessage.findById(messageIdValue).select('chat at seq').lean();
  if (!message) return null;
  const own = await HistoryChat.exists({ _id: message.chat, brand, phoneHash });
  return own ? { at: message.at, seq: message.seq } : null;
}

/**
 * The newest `limit` history messages of a chat, newest first; with `before` ({ at, seq }) the
 * ones before it. Without a seq, everything up to and including `at` (before a live message:
 * history of the same second counts as older).
 */
export async function historyPage({ brand, phoneHash, chatId }, { before = null, limit }) {
  const chat = chatId ?? (await HistoryChat.findOne({ brand, phoneHash }).select('_id').lean())?._id;
  if (!chat) return [];
  const filter = { chat };
  if (before) {
    if (before.seq === undefined) filter.at = { $lte: before.at };
    else filter.$or = [{ at: { $lt: before.at } }, { at: before.at, seq: { $lt: before.seq } }];
  }
  return HistoryMessage.find(filter).sort({ at: -1, seq: -1 }).limit(limit).lean();
}
