/**
 * The background work of chat history imports: the dry run, the import and the rollback. One at a
 * time over all servers, in small steps, so the CRM stays quick and a restart loses nothing.
 *
 * Every step can run twice. A message's id comes from what it is (history.store.js), so an import
 * cut off half-way simply starts again: what is in stays, the rest is added.
 *
 * This file writes to the WhatsAppHistory… collections only. It reads leads, customers and live
 * chats to compare, sends nothing, and calls nothing that could (tests/whatsapp-history.test.js
 * compares every other collection before and after).
 */
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import mongoose from 'mongoose';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_BRANDS } from '#constants/leads.js';
import { Customer } from '#modules/customer/customer.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import { withJobLease } from '#modules/system/job-lease.model.js';
import { inBackground } from '#utils/background-work.js';
import { phoneHashFor } from '#utils/contact.js';
import { decryptBytes, encryptBytes, encryptField } from '#utils/field-encryption.js';
import { maskE164 } from '#utils/phone.js';
import { WhatsAppConversation } from '../whatsapp.model.js';
import { createCsvReader, CsvError, detectEncoding, readHeader } from './history.csv.js';
import { matchLive } from './history.match.js';
import {
  HistoryChat,
  HistoryImport,
  HistoryIssue,
  HistoryMessage,
  HistoryReview,
  HistoryUpload,
  IMPORT_STATUSES as S,
} from './history.model.js';
import { readDate, readRow, toInstant } from './history.rows.js';
import { ensureChats, messageId, messageKey, packBody, refreshChats, toBuffer } from './history.store.js';
import { comparableText, linkExpiry } from './history.text.js';

const LEASE = 'whatsapp-history-import';
const TICK_MS = 30_000;
const CHUNK = 250;
const MAX_ISSUES = 5000;
const MAX_ROWS = 300_000;
const DUPLICATE_KEY = 11000;
const MB = 1024 * 1024;
const RECOUNT = -1; // a chat whose counts are being worked out again
// Measured with scripts/whatsapp-history-perf.js: what the indexes add, and a chat with its indexes.
const INDEX_BYTES_PER_MESSAGE = 75;
const BYTES_PER_CHAT = 380;

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;

/** A problem with the file or the setup, in words for the person importing. */
class ImportError extends Error {}
/** Someone pressed Stop, or the server is shutting down: not a failure. */
class Halted extends Error {}

let stopping = false;

// ---- Reading the uploaded file ----

async function* fileParts(doc) {
  for (let part = 0; part < doc.parts; part += 1) {
    const stored = await HistoryUpload.findOne({ import: doc._id, part }).lean();
    if (!stored) throw new ImportError('The uploaded file is no longer on the server. Upload it again.');
    yield gunzipSync(decryptBytes(toBuffer(stored.data)));
  }
}

/** The file's rows, in pieces. The first row (the header) is included. */
async function* fileRows(doc, encoding, onBytes = null) {
  const decoder = new TextDecoder(encoding, { fatal: encoding === 'utf-8' });
  const reader = createCsvReader();
  for await (const bytes of fileParts(doc)) {
    onBytes?.(bytes);
    yield reader.push(decoder.decode(bytes, { stream: true }));
  }
  yield [...reader.push(decoder.decode()), ...reader.end()];
}

/** First look at the whole file: encoding, columns, number of rows, and how dates are written. */
async function inspect(doc) {
  const first = await fileParts(doc).next();
  const encoding = detectEncoding(first.value ?? Buffer.alloc(0));
  try {
    return await inspectAs(doc, encoding);
  } catch (error) {
    // Not valid UTF-8: saved by Excel or an old tool as Windows-1252.
    if (encoding === 'utf-8' && error instanceof TypeError) return inspectAs(doc, 'windows-1252');
    throw error;
  }
}

async function inspectAs(doc, encoding) {
  const hash = createHash('sha256');
  const phones = { indian: 0, all: 0 };
  const dates = { dayFirst: 0, monthFirst: 0, numeric: 0, seconds: 0 };
  const orders = ['day_first', 'month_first'].map((dateOrder) => ({
    dateOrder,
    future: 0,
    up: 0,
    down: 0,
    last: null,
  }));
  const soon = Date.now() + 24 * 60 * 60 * 1000;
  let header = null;
  let rows = 0;
  for await (const batch of fileRows(doc, encoding, (bytes) => hash.update(bytes))) {
    for (const { cells } of batch) {
      if (!header) {
        header = readHeader(cells);
        continue;
      }
      rows += 1;
      const phone = (cells[header.columns.phone] ?? '').trim();
      if (phone) phones.all += 1;
      if (/^91[6-9]\d{9}$/.test(phone)) phones.indian += 1;
      const read = readDate(cells[header.columns.date]);
      if (!read) continue;
      if (read.hasSeconds && read.s !== 0) dates.seconds += 1;
      if (read.parts?.a !== undefined) {
        dates.numeric += 1;
        if (read.parts.a > 12) dates.dayFirst += 1;
        if (read.parts.b > 12) dates.monthFirst += 1;
      }
      for (const order of orders) {
        const at = toInstant(read, { dateOrder: order.dateOrder, timezone: 'UTC' })?.getTime();
        if (!at) continue;
        if (at > soon) order.future += 1;
        if (order.last !== null && at > order.last) order.up += 1;
        if (order.last !== null && at < order.last) order.down += 1;
        order.last = at;
      }
    }
    if (rows > MAX_ROWS)
      throw new ImportError(`A file can have at most ${MAX_ROWS.toLocaleString('en-IN')} rows. Split it.`);
    if (stopping) throw new Halted();
  }
  if (!header) throw new ImportError('The file is empty.');
  if (rows === 0) throw new ImportError('The file has a header but no messages.');
  const dateOrder = dateOrderOf(doc.settings.dateOrder, dates, orders);
  const order = orders.find((item) => item.dateOrder === dateOrder) ?? orders[0];
  return {
    encoding,
    rows,
    dateOrder,
    // Day and month can't be told apart, or the file mixes both.
    mixedDates: dates.dayFirst > 0 && dates.monthFirst > 0,
    hasSeconds: dates.seconds > 0,
    // Numbers are written with their country code and no plus: 65… is Singapore, not an Indian mobile.
    withCountryCode: phones.indian > phones.all / 2,
    newestFirst: order.down > order.up,
    sha256: hash.digest('hex'),
  };
}

/** day_first, month_first, or null when the file leaves it open. */
function dateOrderOf(chosen, dates, [dayFirst, monthFirst]) {
  if (chosen !== 'auto') return chosen;
  if (dates.numeric === 0) return 'day_first'; // not needed: months are names, or the year comes first
  if (dates.dayFirst && dates.monthFirst) return null;
  if (dates.dayFirst) return 'day_first';
  if (dates.monthFirst) return 'month_first';
  // Every day and month is 12 or less: one of the readings may lie in the future.
  if (dayFirst.future > 0 && monthFirst.future === 0) return 'month_first';
  if (monthFirst.future > 0 && dayFirst.future === 0) return 'day_first';
  return null;
}

// ---- One run over the file (dry run or import) ----

const emptyResult = () => ({
  rows: 0,
  invalid: 0,
  // What happens to the good rows: these four add up to rows - invalid.
  imported: 0,
  duplicateFiles: 0,
  duplicateLive: 0,
  review: 0,
  repeated: 0,
  repaired: 0,
  broken: 0,
  html: 0,
  withFiles: 0,
  cut: 0,
  categories: {},
  statuses: {},
  reviewReasons: {},
  from: null,
  to: null,
});
const bump = (counts, key, by = 1) => {
  counts[key] = (counts[key] ?? 0) + by;
};

/**
 * Reads every row and decides what happens to it. With `write`, it also happens: messages and
 * review items are stored. Returns what was counted.
 */
async function run(doc, { write }) {
  const { file } = doc;
  const settings = {
    timezone: doc.settings.timezone,
    dateOrder: file.dateOrder,
    withCountryCode: file.withCountryCode,
  };
  const result = emptyResult();
  const state = {
    write,
    result,
    people: new Map(), // phone hash -> { phoneEnc, chat, incoming, new }
    hashes: new Map(), // number as written -> hash
    repeats: new Map(), // message key -> how many so far
    used: new Set(), // live messages already matched
    zone: write ? null : { same: 0, shifted: 0 },
    hosts: new Map(),
    samples: new Map(),
    bytes: 0,
    issues: 0,
    newestFirst: file.newestFirst,
  };
  const pause = pacer(write ? 1 : 10);
  let header = null;
  let waiting = [];
  let chunks = 0;

  const flush = async (rows) => {
    await handleChunk(doc, rows, header, settings, state);
    const saved = await HistoryImport.updateOne(
      { _id: doc._id, status: doc.status },
      { $set: { 'progress.done': result.rows, ...(write && { result: { ...result } }) } },
    );
    if (saved.matchedCount === 0 || stopping) throw new Halted();
    chunks += 1;
    if (write && chunks % 20 === 0) await assertRoom(0);
    await pause(rows.length);
  };
  for await (const batch of fileRows(doc, file.encoding)) {
    for (const row of batch) {
      if (header) waiting.push(row);
      else header = readHeader(row.cells);
    }
    while (waiting.length >= CHUNK) {
      await flush(waiting.slice(0, CHUNK));
      waiting = waiting.slice(CHUNK);
    }
  }
  if (waiting.length) await flush(waiting);
  return state;
}

/** Waits between chunks, to stay under the database's operations per second. */
function pacer(faster) {
  const perSecond = config.whatsapp.history.rowsPerSecond * faster;
  let last = Date.now();
  return async (rows) => {
    if (config.isTest || !perSecond) return;
    const wait = last + (rows / perSecond) * 1000 - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    last = Date.now();
  };
}

async function handleChunk(doc, rows, header, settings, state) {
  const { result, write, people } = state;
  const issues = [];
  const note = (row, level, message) => {
    if (state.issues >= MAX_ISSUES) return;
    state.issues += 1;
    issues.push({ batch: doc._id, row, level, message });
  };

  const candidates = [];
  for (const { number, cells } of rows) {
    result.rows += 1;
    const { message, problem } = readRow(cells, header, settings);
    if (problem) {
      result.invalid += 1;
      note(number, 'error', problem);
      continue;
    }
    candidates.push(prepare(doc, number, message, state, note));
  }

  // Already imported, by another file or by this import before it was cut off?
  const stored = new Map(
    (
      await HistoryMessage.find({ _id: { $in: candidates.map((item) => item.id) } })
        .select('batch')
        .lean()
    ).map((message) => [String(message._id), String(message.batch)]),
  );
  const fresh = [];
  const shared = [];
  for (const item of candidates) {
    const batch = stored.get(String(item.id));
    if (!batch) fresh.push(item);
    else if (batch === String(doc._id)) {
      result.imported += 1;
      people.get(item.phoneHash).new = true;
    } else {
      result.duplicateFiles += 1;
      shared.push(item.id);
    }
  }

  const live = await matchLive(doc.brand, fresh, { used: state.used, zone: state.zone });
  const messages = [];
  const reviews = [];
  for (const item of fresh) {
    const match = live.get(item);
    if (match?.verdict === 'same') {
      result.duplicateLive += 1;
      continue;
    }
    const fields = {
      at: item.at,
      seq: item.seq,
      dir: item.dir,
      cat: item.message.cat,
      st: item.message.status,
      body: packBody(contentOf(item.message)),
    };
    if (match) {
      result.review += 1;
      bump(result.reviewReasons, match.verdict);
      reviews.push({
        batch: doc._id,
        message: item.id,
        reason: match.verdict,
        live: match.live,
        row: item.row,
        phoneHash: item.phoneHash,
        phoneEnc: people.get(item.phoneHash).phoneEnc,
        fields,
        decision: null,
      });
      continue;
    }
    result.imported += 1;
    people.get(item.phoneHash).new = true;
    messages.push({ item, fields });
  }

  if (!write) {
    const size = mongoose.mongo.BSON.calculateObjectSize;
    for (const { item, fields } of messages)
      state.bytes += size({ _id: item.id, chat: item.id, batch: item.id, ...fields });
    if (issues.length) await HistoryIssue.insertMany(issues);
    return;
  }
  const without = new Map(
    messages
      .filter(({ item }) => !people.get(item.phoneHash).chat)
      .map(({ item }) => [item.phoneHash, people.get(item.phoneHash).phoneEnc]),
  );
  for (const [hash, chat] of await ensureChats(doc.brand, without)) people.get(hash).chat = chat;
  await insertMessages(
    messages.map(({ item, fields }) => ({
      _id: item.id,
      chat: people.get(item.phoneHash).chat,
      batch: doc._id,
      ...fields,
    })),
  );
  if (shared.length) await shareMessages(shared, doc._id);
  if (reviews.length) {
    await HistoryReview.bulkWrite(
      reviews.map(({ batch, message, ...rest }) => ({
        updateOne: { filter: { batch, message }, update: { $setOnInsert: rest }, upsert: true },
      })),
      { ordered: false },
    );
  }
}

/** Counts a good row and works out its person, its id and its place. */
function prepare(doc, row, message, state, note) {
  const { result, people } = state;
  let phoneHash = state.hashes.get(message.e164);
  if (!phoneHash) {
    phoneHash = phoneHashFor(message.e164);
    state.hashes.set(message.e164, phoneHash);
    people.set(phoneHash, { phoneEnc: encryptField(message.e164), chat: null, incoming: 0, new: false });
  }
  if (message.dir === 'in') people.get(phoneHash).incoming += 1;
  bump(result.categories, message.category);
  // Statuses are only listed when they look like one (a shifted cell could hold anything).
  const status = (message.rawStatus || '(none)').toLowerCase();
  const listed =
    /^[a-z(][a-z _()-]{0,29}$/.test(status) &&
    (status in result.statuses || Object.keys(result.statuses).length < 30);
  bump(result.statuses, listed ? status : '(other)');
  if (!result.from || message.at < result.from) result.from = message.at;
  if (!result.to || message.at > result.to) result.to = message.at;
  if (message.repaired) result.repaired += 1;
  if (message.html) result.html += 1;
  if (message.broken) {
    result.broken += 1;
    note(row, 'note', 'Some characters were already lost in the export and can’t be repaired');
  }
  if (message.cut) {
    result.cut += 1;
    note(row, 'note', 'Very long message: the end was cut');
  }
  if (message.files.length) {
    result.withFiles += 1;
    for (const { url } of message.files) countLink(state.hosts, url);
  }

  const key = messageKey(doc.brand, phoneHash, message);
  const nth = state.repeats.get(key) ?? 0;
  state.repeats.set(key, nth + 1);
  if (nth > 0) {
    result.repeated += 1;
    note(row, 'note', 'Identical to an earlier row (same person, time and text): kept as a repeated message');
  }
  if (!state.write) addSample(state.samples, message);
  return {
    id: messageId(key, nth),
    row,
    message,
    phoneHash,
    dir: message.dir,
    at: message.at,
    // Files list the newest message first or last: same-second messages keep the right order.
    seq: state.newestFirst ? -row : row,
    text: comparableText(message.text),
  };
}

const contentOf = (message) => ({
  ...(message.text && { text: message.text }),
  ...(message.files.length && {
    files: message.files.map(({ kind, url, name }) => (name ? [kind, url, name] : [kind, url])),
  }),
  ...(message.location && { location: message.location }),
  ...(message.kind !== 'text' && { kind: message.kind }),
  ...(message.by && { by: message.by }),
  ...(message.dir === 'out' && !message.status && message.rawStatus && { status: message.rawStatus }),
});

function countLink(hosts, url) {
  const { host, expiry, expiresAt } = linkExpiry(url);
  const name = hosts.has(host) || hosts.size < 30 ? host : '(others)';
  const entry = hosts.get(name) ?? { host: name, links: 0, signed: 0, expired: 0, meta: 0, lastExpiry: null };
  entry.links += 1;
  if (expiry === 'meta') entry.meta += 1;
  if (expiry === 'signed') {
    entry.signed += 1;
    if (expiresAt.getTime() < Date.now()) entry.expired += 1;
    if (!entry.lastExpiry || expiresAt > entry.lastExpiry) entry.lastExpiry = expiresAt;
  }
  hosts.set(name, entry);
}

/** A few rows of each kind for the preview, and some whose text was repaired or had HTML. */
function addSample(samples, message) {
  const kind = message.repaired
    ? 'repaired'
    : message.html
      ? 'html'
      : message.files.length
        ? 'files'
        : message.category;
  const list = samples.get(kind) ?? [];
  if (list.length >= 3) return;
  list.push({
    phone: maskE164(message.e164),
    at: message.at,
    direction: message.dir,
    category: message.category,
    status: message.status ?? message.rawStatus,
    by: message.by || null,
    text: message.text.slice(0, 600),
    files: message.files,
    repaired: message.repaired,
    html: message.html,
  });
  samples.set(kind, list);
}

/** Stores messages; ones that are already there (a step that ran twice) are left alone. */
export async function insertMessages(documents) {
  if (documents.length === 0) return;
  try {
    await HistoryMessage.collection.insertMany(documents, { ordered: false });
  } catch (error) {
    const errors = error?.writeErrors ?? [];
    const codes = [errors].flat().map((item) => item.code ?? item.err?.code);
    if (codes.length === 0 || codes.some((code) => code !== DUPLICATE_KEY)) throw error;
  }
}

/** Notes that this import's file has these messages too (see `also` in the model). */
export const shareMessages = (ids, batch) =>
  HistoryMessage.collection.updateMany(
    { _id: { $in: ids }, batch: { $ne: batch } },
    { $addToSet: { also: batch } },
  );

// ---- Storage ----

/** What this database holds now (data and indexes, as Atlas counts it) and where imports stop. */
export async function storageUse() {
  const stats = await mongoose.connection.db.command({ dbStats: 1 });
  return {
    usedMb: Math.round(((stats.dataSize + stats.indexSize) / MB) * 10) / 10,
    limitMb: config.whatsapp.history.maxDatabaseMb,
  };
}

/** A full database stops the whole CRM, so imports stop well before. */
export async function assertRoom(extraMb) {
  const { usedMb, limitMb } = await storageUse();
  if (usedMb + extraMb <= limitMb) return;
  throw new ImportError(
    extraMb > 0
      ? `Not enough database space: ${Math.round(usedMb)} MB in use, about ${Math.ceil(extraMb)} MB more needed, and imports stop at ${limitMb} MB.`
      : `Stopped: the database reached ${Math.round(usedMb)} MB, and imports stop at ${limitMb} MB. Nothing is lost; go on once there is more space, or roll back.`,
  );
}

// ---- The dry run's findings ----

const inChunks = (list, size) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_item, index) =>
    list.slice(index * size, (index + 1) * size),
  );

/** Who the numbers belong to, in this brand, without reading anybody's details. */
async function matchPeople(brand, people) {
  const counts = { total: people.size, withLead: 0, customerOnly: 0, unknown: 0, newChats: 0 };
  const liveByBrand = {};
  for (const hashes of inChunks([...people.keys()], 1000)) {
    const [leads, customers, chats, live] = await Promise.all([
      Lead.distinct('phoneHash', { brand, phoneHash: { $in: hashes } }),
      Customer.distinct('phoneHash', { phoneHash: { $in: hashes } }),
      HistoryChat.distinct('phoneHash', { brand, phoneHash: { $in: hashes } }),
      WhatsAppConversation.aggregate([
        { $match: { phoneHash: { $in: hashes } } },
        { $group: { _id: '$brand', count: { $sum: 1 } } },
      ]),
    ]);
    const [withLead, customer, existing] = [new Set(leads), new Set(customers), new Set(chats)];
    for (const hash of hashes) {
      if (withLead.has(hash)) counts.withLead += 1;
      else if (customer.has(hash)) counts.customerOnly += 1;
      else counts.unknown += 1;
      if (people.get(hash).new && !existing.has(hash)) counts.newChats += 1;
    }
    for (const { _id, count } of live) bump(liveByBrand, _id, count);
  }
  return { counts, liveByBrand };
}

async function findWarnings(doc, file, state, liveByBrand) {
  const warnings = [];
  const warn = (code, message) => warnings.push({ code, message });
  const label = brandLabel(doc.brand);
  const inDatabase = [S.IMPORTING, S.STOPPED, S.COMPLETED];

  const same = await HistoryImport.find({
    sha256: file.sha256,
    _id: { $ne: doc._id },
    status: { $in: inDatabase },
  })
    .select('brand')
    .lean();
  const other = same.find((item) => item.brand !== doc.brand);
  if (other) warn('other_brand_file', `This exact file was already imported for ${brandLabel(other.brand)}.`);
  else if (same.length)
    warn('same_file', 'This exact file was already imported. Its messages are all duplicates.');

  const [rival, count] = Object.entries(liveByBrand)
    .filter(([brand]) => brand !== doc.brand)
    .sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  if (count >= 10 && count > 2 * (liveByBrand[doc.brand] ?? 0)) {
    warn(
      'brand_mismatch',
      `More of these people chat with ${brandLabel(rival)} (${count}) than with ${label} (${liveByBrand[doc.brand] ?? 0}) in the CRM. Is this file really ${label}'s?`,
    );
  }
  if (state.zone.shifted > 3 && state.zone.shifted > state.zone.same) {
    warn(
      'timezone',
      `${state.zone.shifted} messages are in the CRM exactly 5½ hours earlier or later: the time zone is probably wrong.`,
    );
  }
  const before = await HistoryImport.findOne({
    brand: doc.brand,
    _id: { $ne: doc._id },
    status: { $in: inDatabase },
    'settings.timezone': { $ne: doc.settings.timezone },
  }).lean();
  if (before)
    warn(
      'timezone_differs',
      `Earlier ${label} files were read in another time zone (${before.settings.timezone}). Overlapping messages would come in twice.`,
    );

  const incoming = [...state.people.values()].map((person) => person.incoming);
  const all = incoming.reduce((sum, value) => sum + value, 0);
  const most = incoming.reduce((max, value) => Math.max(max, value), 0);
  if (all >= 50 && most > all * 0.3) {
    warn(
      'one_number',
      `${Math.round((most / all) * 100)}% of the incoming messages are on one number. "Sent to" may be our own number on those rows, not the customer's.`,
    );
  }
  if (state.result.invalid > state.result.rows * 0.02) {
    warn(
      'many_errors',
      `${state.result.invalid.toLocaleString('en-IN')} rows can't be read. Look at the error report before importing.`,
    );
  }
  return warnings;
}

// Importing these anyway has to be confirmed; the first one can't be confirmed away.
export const BLOCKING_WARNING = 'other_brand_file';

async function check(doc) {
  await HistoryIssue.deleteMany({ batch: doc._id });
  const file = await inspect(doc);
  await HistoryImport.updateOne(
    { _id: doc._id },
    { $set: { file, sha256: file.sha256, 'progress.total': file.rows, 'progress.done': 0 } },
  );
  if (!file.dateOrder) {
    await finish(doc, S.NEEDS_SETTINGS, {
      error: file.mixedDates
        ? 'Some dates only work with the day first and others only with the month first. Choose how this file writes dates; the others will be reported as errors.'
        : 'The dates can be read both ways (05/11 is 5 November or 11 May). Choose how this file writes dates.',
    });
    return;
  }
  const state = await run({ ...doc, file }, { write: false });
  const { counts, liveByBrand } = await matchPeople(doc.brand, state.people);
  const bytes =
    state.bytes + state.result.imported * INDEX_BYTES_PER_MESSAGE + counts.newChats * BYTES_PER_CHAT;
  await finish(doc, S.READY, {
    check: {
      ...state.result,
      people: counts,
      storageMb: Math.ceil((bytes / MB) * 100) / 100,
      links: [...state.hosts.values()].sort((a, b) => b.links - a.links),
      at: new Date(),
    },
    sample: encryptBytes(Buffer.from(JSON.stringify([...state.samples.values()].flat()))),
    warnings: await findWarnings(doc, file, state, liveByBrand),
  });
}

/** Ends a step, unless someone stopped or cancelled it meanwhile. */
const finish = (doc, status, set) =>
  HistoryImport.updateOne({ _id: doc._id, status: doc.status }, { $set: { error: null, ...set, status } });

// ---- The import and the rollback ----

const importedChats = (batch) => HistoryMessage.distinct('chat', { batch });

async function importFile(doc) {
  const { result } = await run(doc, { write: true });
  await refreshChats(await importedChats(doc._id));
  await finish(doc, S.COMPLETED, { result, completedAt: new Date(), sample: null });
  await HistoryUpload.deleteMany({ import: doc._id });
}

/**
 * Takes out what this import brought in, and only that. Messages another imported file had too
 * stay, and belong to that import from now on.
 */
async function rollBack(doc) {
  const batch = doc._id;
  await HistoryMessage.collection.updateMany({ also: batch }, { $pull: { also: batch } });
  await HistoryMessage.collection.updateMany({ batch, 'also.0': { $exists: true } }, [
    {
      $set: { batch: { $first: '$also' }, also: { $slice: ['$also', 1, { $max: [1, { $size: '$also' }] }] } },
    },
  ]);
  const pause = pacer(1);
  let removed = doc.removed ?? 0;
  for (;;) {
    const messages = await HistoryMessage.find({ batch }).select('chat').limit(CHUNK).lean();
    if (messages.length === 0) break;
    const chats = messages.map((message) => message.chat);
    // Marked first: if this is cut off, the next round still knows which chats to count again.
    await HistoryChat.updateMany({ _id: { $in: chats } }, { $set: { messages: RECOUNT } });
    removed += (await HistoryMessage.deleteMany({ _id: { $in: messages.map((message) => message._id) } }))
      .deletedCount;
    await refreshChats(chats);
    await HistoryImport.updateOne({ _id: batch }, { $set: { removed } });
    if (stopping) throw new Halted();
    await pause(messages.length);
  }
  const marked = await HistoryChat.find({ brand: doc.brand, messages: RECOUNT }).select('_id').lean();
  await refreshChats(marked.map((chat) => chat._id));
  await HistoryReview.deleteMany({ batch });
  await HistoryUpload.deleteMany({ import: batch });
  await finish(doc, S.ROLLED_BACK, { rolledBackAt: new Date(), sample: null, removed });
}

// ---- The worker ----

const STEPS = [
  [S.ROLLING_BACK, rollBack],
  [S.IMPORTING, importFile],
  [S.CHECKING, check],
];

async function nextStep() {
  for (const [status, step] of STEPS) {
    const doc = await HistoryImport.findOne({ status }).sort({ createdAt: 1, _id: 1 }).lean();
    if (doc) return { doc, step };
  }
  return null;
}

/** Works until nothing is waiting. Errors end up on the import, never in the caller. */
async function workAll() {
  while (!stopping) {
    const next = await nextStep();
    if (!next) return;
    const { doc, step } = next;
    try {
      await step(doc);
      logger.info({ importId: String(doc._id), step: doc.status }, 'WhatsApp history import: step finished');
    } catch (error) {
      if (error instanceof Halted) {
        // Stopped by someone: what came in so far is counted. A shutdown goes on after the restart.
        if (doc.status === S.IMPORTING && !stopping) await refreshChats(await importedChats(doc._id));
        continue;
      }
      await fail(doc, error);
    }
  }
}

async function fail(doc, error) {
  const known = error instanceof ImportError || error instanceof CsvError;
  // Never the error's own text for the unexpected: it could quote a message.
  if (!known) logger.error({ err: error, importId: String(doc._id) }, 'WhatsApp history import failed');
  const message = known ? error.message : 'Something went wrong on the server. Try again.';
  if (doc.status === S.CHECKING) await finish(doc, S.FAILED, { error: message });
  else if (doc.status === S.IMPORTING) {
    await refreshChats(await importedChats(doc._id)).catch(() => {});
    await finish(doc, S.STOPPED, { error: message });
  } else {
    // A rollback is never left half-done on purpose: it is tried again on the next round.
    await HistoryImport.updateOne({ _id: doc._id }, { $set: { error: message } });
    throw error;
  }
}

let working = null;

/** Starts working on what waits, if it isn't already. In tests it can be awaited. */
export function kickHistoryImports() {
  working ??= inBackground(
    withJobLease(LEASE, workAll)
      .catch((error) => logger.error({ err: error }, 'WhatsApp history import round failed'))
      .finally(() => {
        working = null;
      }),
  );
  return working;
}

let timer = null;

/** Picks up imports a restart cut off. Does nothing (one small query) when none is waiting. */
export function startHistoryImports() {
  stopping = false;
  const tick = async () => {
    if (await HistoryImport.exists({ status: { $in: STEPS.map(([status]) => status) } }))
      await kickHistoryImports();
  };
  timer = setInterval(
    () => tick().catch((error) => logger.error({ err: error }, 'WhatsApp history check failed')),
    TICK_MS,
  );
  timer.unref();
}

/** No new steps; the one in progress ends after its current chunk and goes on after the restart. */
export function stopHistoryImports() {
  stopping = true;
  clearInterval(timer);
  return working ?? Promise.resolve();
}

/** For tests: as if the server started again. */
export const resumeHistoryImports = () => {
  stopping = false;
};
