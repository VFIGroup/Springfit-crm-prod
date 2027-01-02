/**
 * WhatsApp → Settings → Import chat history (docs/whatsapp-history.md): what the screens ask for.
 * The work itself is done in the background by history.worker.js.
 *
 *   create → upload the file in parts → check (dry run) → start → completed → roll back
 *
 * Nothing here sends a message, touches a live chat, a lead, a contact or consent.
 */
import { gzipSync } from 'node:zlib';
import { config } from '#config/env.js';
import { LEAD_BRANDS } from '#constants/leads.js';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { Lead } from '#modules/lead/lead.model.js';
import { csvCell } from '#modules/lead/lead.export.js';
import { hasPermission } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { phoneHashFor } from '#utils/contact.js';
import { decryptBytes, decryptField, encryptBytes } from '#utils/field-encryption.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { formatPhone, maskE164, normalizePhone } from '#utils/phone.js';
import { WhatsAppMessage } from '../whatsapp.model.js';
import {
  HistoryChat,
  HistoryImport,
  HistoryIssue,
  HistoryMessage,
  HistoryReview,
  HistoryUpload,
  IMPORT_STATUSES as S,
  REVIEW_REASONS,
} from './history.model.js';
import {
  ensureChats,
  historyCursor,
  historyMessageDTO,
  historyPage,
  refreshChats,
  toBuffer,
  unpackBody,
} from './history.store.js';
import {
  assertRoom,
  BLOCKING_WARNING,
  insertMessages,
  kickHistoryImports,
  shareMessages,
  storageUse,
} from './history.worker.js';

// Under nginx's 1 MB limit for a request, so the server's configuration needs no change.
export const PART_BYTES = 700 * 1024;
export const MAX_FILE_BYTES = 150 * 1024 * 1024;
const UPLOAD_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;
const PAGE_SIZE = 40;
const DECIDE_CHUNK = 250;
const DUPLICATE_KEY = 11000;

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const person = (user) => (user?.name ? { id: String(user._id), name: user.name } : null);

function toImportDTO(doc) {
  return {
    id: String(doc._id),
    brand: doc.brand,
    fileName: doc.fileName,
    size: doc.size,
    status: doc.status,
    settings: doc.settings,
    file: doc.file
      ? {
          rows: doc.file.rows,
          encoding: doc.file.encoding,
          dateOrder: doc.file.dateOrder,
          hasSeconds: doc.file.hasSeconds,
        }
      : null,
    progress: doc.progress,
    check: doc.check ?? null,
    result: doc.result ?? null,
    warnings: doc.warnings ?? [],
    error: doc.error ?? null,
    removed: doc.removed ?? 0,
    createdBy: person(doc.createdBy),
    createdAt: doc.createdAt,
    startedBy: person(doc.startedBy),
    startedAt: doc.startedAt,
    completedAt: doc.completedAt,
    rolledBackBy: person(doc.rolledBackBy),
    rolledBackAt: doc.rolledBackAt,
  };
}

async function findImport(id) {
  const doc = await HistoryImport.findById(id).populate('createdBy startedBy rolledBackBy', 'name').lean();
  if (!doc) throw ApiError.notFound('Import not found');
  return doc;
}

const audit = (actor, doc, stage, requestInfo, more = {}) =>
  recordAudit({
    actor,
    action: AUDIT_ACTIONS.WHATSAPP_HISTORY_IMPORT,
    target: { type: 'whatsapp_history_import', id: doc._id },
    changes: { stage, brand: doc.brand, fileName: doc.fileName, ...more },
    requestInfo,
  });

/** Moves an import on, only from one of `from`: two people pressing at once do it once. */
async function move(id, from, set) {
  const doc = await HistoryImport.findOneAndUpdate(
    { _id: id, status: { $in: from } },
    { $set: set },
    { returnDocument: 'after' },
  ).lean();
  if (doc) return doc;
  const now = await findImport(id);
  throw ApiError.conflict(`This import can't do that now (it is ${now.status.replace(/_/g, ' ')}).`, {
    code: 'HISTORY_IMPORT_STATE',
  });
}

/** Lets the background work run. Tests wait for it. */
async function work() {
  const done = kickHistoryImports();
  if (config.isTest) await done;
}

// ---- Uploading ----

export async function createImport(actor, { brand, fileName, size, timezone, dateOrder }, requestInfo) {
  const doc = await HistoryImport.create({
    brand,
    fileName,
    size,
    parts: Math.ceil(size / PART_BYTES),
    settings: { timezone, dateOrder },
    createdBy: actor.id,
  });
  await audit(actor, doc, 'uploaded', requestInfo);
  return { import: toImportDTO(await findImport(doc._id)), partBytes: PART_BYTES, parts: doc.parts };
}

/** One part of the file, in any order. Sent twice, it is stored once. */
export async function addPart(importId, part, buffer) {
  const doc = await findImport(importId);
  if (doc.status !== S.UPLOADING) {
    throw ApiError.conflict('This file is already uploaded.', { code: 'HISTORY_IMPORT_STATE' });
  }
  const expected = part === doc.parts - 1 ? doc.size - part * PART_BYTES : PART_BYTES;
  if (!Buffer.isBuffer(buffer) || part >= doc.parts || buffer.length !== expected) {
    throw ApiError.badRequest('This part of the file didn’t arrive complete. Try again.', {
      code: 'HISTORY_PART',
    });
  }
  await HistoryUpload.updateOne(
    { import: doc._id, part },
    { $set: { data: encryptBytes(gzipSync(buffer)), expiresAt: new Date(Date.now() + UPLOAD_DAYS * DAY) } },
    { upsert: true },
  ).catch((error) => {
    if (error.code !== DUPLICATE_KEY) throw error;
  });
  return { received: await HistoryUpload.countDocuments({ import: doc._id }), parts: doc.parts };
}

/** Starts the dry run: after the upload, or again with other date settings. */
export async function checkImport(importId, { timezone, dateOrder }) {
  const doc = await findImport(importId);
  if ((await HistoryUpload.countDocuments({ import: doc._id })) !== doc.parts) {
    throw ApiError.badRequest('The file isn’t completely on the server. Upload it again.', {
      code: 'HISTORY_UPLOAD',
    });
  }
  await move(importId, [S.UPLOADING, S.NEEDS_SETTINGS, S.READY, S.FAILED], {
    status: S.CHECKING,
    settings: { timezone: timezone ?? doc.settings.timezone, dateOrder: dateOrder ?? doc.settings.dateOrder },
    error: null,
    check: null,
    warnings: [],
    sample: null,
    progress: { done: 0, total: 0 },
  });
  await work();
  return getImport(importId);
}

// ---- Importing, stopping, rolling back ----

export async function startImport(actor, importId, { confirmWarnings = false }, requestInfo) {
  const doc = await findImport(importId);
  if (doc.warnings?.some((warning) => warning.code === BLOCKING_WARNING)) {
    throw ApiError.conflict('This exact file was imported for another brand. Roll that import back first.', {
      code: 'HISTORY_OTHER_BRAND',
    });
  }
  if (doc.warnings?.length && !confirmWarnings) {
    throw ApiError.badRequest('Read and confirm the warnings first.', { code: 'HISTORY_WARNINGS' });
  }
  if (doc.status === S.READY || doc.status === S.STOPPED) {
    const left =
      1 - (doc.status === S.STOPPED && doc.progress.total ? doc.progress.done / doc.progress.total : 0);
    await assertRoom(Math.max(0.01, (doc.check?.storageMb ?? 0) * left)).catch((error) => {
      throw ApiError.conflict(error.message, { code: 'HISTORY_STORAGE' });
    });
  }
  const started = await move(importId, [S.READY, S.STOPPED], {
    status: S.IMPORTING,
    startedBy: actor.id,
    startedAt: doc.startedAt ?? new Date(),
    error: null,
    'progress.done': 0,
  });
  await audit(actor, started, doc.status === S.STOPPED ? 'continued' : 'started', requestInfo, {
    rows: doc.file?.rows,
    warnings: (doc.warnings ?? []).map((warning) => warning.code),
  });
  await work();
  return getImport(importId);
}

export async function stopImport(actor, importId, requestInfo) {
  const doc = await move(importId, [S.IMPORTING], { status: S.STOPPED, error: null });
  await audit(actor, doc, 'stopped', requestInfo);
  return getImport(importId);
}

/** Before anything was imported: the uploaded file goes at once. */
export async function cancelImport(actor, importId, requestInfo) {
  const doc = await move(importId, [S.UPLOADING, S.CHECKING, S.NEEDS_SETTINGS, S.READY, S.FAILED], {
    status: S.CANCELLED,
    sample: null,
  });
  await Promise.all([
    HistoryUpload.deleteMany({ import: doc._id }),
    HistoryIssue.deleteMany({ batch: doc._id }),
  ]);
  await audit(actor, doc, 'cancelled', requestInfo);
  return getImport(importId);
}

export async function rollBackImport(actor, importId, requestInfo) {
  const doc = await move(importId, [S.COMPLETED, S.STOPPED], {
    status: S.ROLLING_BACK,
    rolledBackBy: actor.id,
    removed: 0,
    error: null,
  });
  await audit(actor, doc, 'rolled_back', requestInfo, { imported: doc.result?.imported ?? 0 });
  await work();
  return getImport(importId);
}

// ---- Looking at imports ----

export async function getImport(importId) {
  const doc = await findImport(importId);
  const [issues, pending] = await Promise.all([
    HistoryIssue.find({ batch: doc._id }).sort({ level: 1, row: 1 }).limit(20).lean(),
    HistoryReview.aggregate([
      { $match: { batch: doc._id, decision: null } },
      { $group: { _id: '$reason', count: { $sum: 1 } } },
    ]),
  ]);
  return {
    import: toImportDTO(doc),
    sample: doc.sample ? JSON.parse(decryptBytes(toBuffer(doc.sample)).toString('utf8')) : [],
    issues: issues.map(({ row, level, message }) => ({ row, level, message })),
    review: pending.map(({ _id, count }) => ({ reason: _id, label: REVIEW_REASONS[_id], count })),
  };
}

export async function listImports(query) {
  const filter = query.brand ? { brand: query.brand } : {};
  const [docs, total, storage, totals] = await Promise.all([
    HistoryImport.find(filter)
      .sort({ createdAt: -1 })
      .skip(skipFor(query))
      .limit(query.limit)
      .populate('createdBy startedBy rolledBackBy', 'name')
      .lean(),
    HistoryImport.countDocuments(filter),
    storageUse(),
    HistoryChat.aggregate([
      { $group: { _id: '$brand', chats: { $sum: 1 }, messages: { $sum: '$messages' } } },
    ]),
  ]);
  return {
    imports: docs.map(toImportDTO),
    pagination: paginationMeta(query, total),
    storage,
    brands: LEAD_BRANDS.map(({ key, label }) => {
      const { chats = 0, messages = 0 } = totals.find((item) => item._id === key) ?? {};
      return { key, label, chats, messages };
    }),
    limits: { fileBytes: MAX_FILE_BYTES },
  };
}

/** The error report: row numbers and reasons. No phone numbers and no message text. */
export async function importReport(importId) {
  const doc = await findImport(importId);
  const issues = await HistoryIssue.find({ batch: doc._id }).sort({ row: 1 }).lean();
  const lines = issues.map(({ row, level, message }) => [
    row,
    level === 'error' ? 'Not imported' : 'Note',
    message,
  ]);
  return {
    fileName: `chat-history-${doc.brand}-report.csv`,
    csv: `\ufeff${[['Row in the file', 'Result', 'Reason'], ...lines].map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`,
  };
}

// ---- Messages that may already be in the CRM ----

/** Text of live messages, as the CRM shows it. */
async function liveTexts(ids) {
  const messages = await WhatsAppMessage.find({ _id: { $in: ids } })
    .select('at type contentEnc template')
    .lean();
  return new Map(
    messages.map((message) => {
      let text = null;
      try {
        text = JSON.parse(decryptField(message.contentEnc))?.text ?? null;
      } catch {
        // Shown as its type.
      }
      return [
        String(message._id),
        {
          at: message.at,
          type: message.type,
          text: text?.slice(0, 600) ?? null,
          template: message.template?.name ?? null,
        },
      ];
    }),
  );
}

export async function listReview(importId, { reason, ...query }) {
  const doc = await findImport(importId);
  const filter = { batch: doc._id, decision: null, ...(reason && { reason }) };
  const [items, total] = await Promise.all([
    HistoryReview.find(filter).sort({ row: 1 }).skip(skipFor(query)).limit(query.limit).lean(),
    HistoryReview.countDocuments(filter),
  ]);
  const live = await liveTexts(items.map((item) => item.live));
  return {
    items: items.map((item) => {
      const body = unpackBody(item.fields.body);
      return {
        id: String(item._id),
        row: item.row,
        reason: item.reason,
        phone: maskE164(decryptField(item.phoneEnc)),
        direction: item.fields.dir,
        category: item.fields.cat,
        at: item.fields.at,
        text: body.text?.slice(0, 600) ?? null,
        files: (body.files ?? []).map(([kind, url, name = null]) => ({ kind, url, name })),
        live: live.get(String(item.live)) ?? null,
      };
    }),
    pagination: paginationMeta(query, total),
  };
}

/** `decision`: 'import' (it is another message) or 'skip' (the CRM has it). For ids, a reason or all. */
export async function decideReview(actor, importId, { ids, reason, decision }, requestInfo) {
  const doc = await findImport(importId);
  if (![S.COMPLETED, S.STOPPED].includes(doc.status)) {
    throw ApiError.conflict('Decide once the import has finished.', { code: 'HISTORY_IMPORT_STATE' });
  }
  const filter = {
    batch: doc._id,
    decision: null,
    ...(ids && { _id: { $in: ids } }),
    ...(reason && { reason }),
  };
  let decided = 0;
  for (;;) {
    const items = await HistoryReview.find(filter).limit(DECIDE_CHUNK).lean();
    if (items.length === 0) break;
    if (decision === 'import') await importReviewed(doc, items);
    await HistoryReview.updateMany(
      { _id: { $in: items.map((item) => item._id) } },
      // The message itself isn't needed here any more.
      { $set: { decision, decidedBy: actor.id, decidedAt: new Date(), 'fields.body': null } },
    );
    decided += items.length;
  }
  if (decided)
    await audit(actor, doc, `review_${decision}`, requestInfo, { messages: decided, reason: reason ?? null });
  return { decided, ...(await getImport(importId)) };
}

async function importReviewed(doc, items) {
  const chats = await ensureChats(doc.brand, new Map(items.map((item) => [item.phoneHash, item.phoneEnc])));
  await insertMessages(
    items.map((item) => ({
      _id: item.message,
      chat: chats.get(item.phoneHash),
      batch: doc._id,
      ...item.fields,
      body: toBuffer(item.fields.body),
    })),
  );
  // Decided the same way for an overlapping file already: this import has it too.
  await shareMessages(
    items.map((item) => item.message),
    doc._id,
  );
  await refreshChats([...chats.values()]);
}

// ---- Imported chats (everyone's, with or without a lead) ----

const shownPhone = (actor, phoneEnc) => {
  const e164 = decryptField(phoneEnc);
  return hasPermission(actor, P.LEAD_PHONE_VIEW) ? formatPhone(e164) : maskE164(e164);
};

export async function listChats(actor, { brand, q, ...query }) {
  const filter = brand ? { brand } : {};
  if (q) {
    const e164 = normalizePhone(q);
    if (!e164) throw ApiError.badRequest('Search with a full phone number', { code: 'HISTORY_SEARCH' });
    filter.phoneHash = phoneHashFor(e164);
  }
  const [chats, total] = await Promise.all([
    HistoryChat.find(filter).sort({ lastAt: -1 }).skip(skipFor(query)).limit(query.limit).lean(),
    HistoryChat.countDocuments(filter),
  ]);
  // The person's lead for this brand, newest first, if they have one.
  const leads = await Lead.find({ phoneHash: { $in: chats.map((chat) => chat.phoneHash) } })
    .sort({ receivedAt: -1 })
    .select('name brand phoneHash')
    .lean();
  const leadOf = new Map();
  for (const lead of leads) {
    const key = `${lead.brand}:${lead.phoneHash}`;
    if (!leadOf.has(key)) leadOf.set(key, { id: String(lead._id), name: lead.name });
  }
  return {
    chats: chats.map((chat) => ({
      id: String(chat._id),
      brand: chat.brand,
      phone: shownPhone(actor, chat.phoneEnc),
      lead: leadOf.get(`${chat.brand}:${chat.phoneHash}`) ?? null,
      firstAt: chat.firstAt,
      lastAt: chat.lastAt,
      messages: chat.messages,
      incoming: chat.incoming,
    })),
    pagination: paginationMeta(query, total),
  };
}

/** One imported chat, in pages going back in time like a lead's chat. Opening one is logged. */
export async function getChat(actor, chatId, { before }, requestInfo) {
  const chat = await HistoryChat.findById(chatId).lean();
  if (!chat) throw ApiError.notFound('Chat not found');
  if (!before) {
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.WHATSAPP_HISTORY_VIEW,
      target: { type: 'whatsapp_history_chat', id: chat._id },
      changes: { brand: chat.brand },
      requestInfo,
    });
  }
  const cursor = before ? await historyCursor(chat, before) : null;
  const messages = await historyPage({ chatId: chat._id }, { before: cursor, limit: PAGE_SIZE + 1 });
  return {
    chat: {
      id: String(chat._id),
      brand: chat.brand,
      brandLabel: brandLabel(chat.brand),
      phone: shownPhone(actor, chat.phoneEnc),
    },
    messages: messages.slice(0, PAGE_SIZE).reverse().map(historyMessageDTO),
    hasMore: messages.length > PAGE_SIZE,
  };
}

/** For tests and the docs: every collection this feature writes to. */
export const HISTORY_COLLECTIONS = [
  HistoryImport,
  HistoryUpload,
  HistoryChat,
  HistoryMessage,
  HistoryReview,
  HistoryIssue,
].map((model) => model.collection.collectionName);
