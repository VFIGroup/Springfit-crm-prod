/**
 * Importing marketing contacts from CSV or Excel, for one brand chosen up front.
 *
 *   1. create   the import (brand, file name, options: tags, a static segment, do-not-contact)
 *   2. rows     the browser reads the file, the person maps its columns, and the rows arrive in
 *               chunks. Each row is checked and stored with its outcome: valid, invalid (with the
 *               reasons) or a duplicate of an earlier row. Nothing reaches the audience yet.
 *   3. preview  counts (valid, invalid, duplicates, already known, new) and sample rows
 *   4. commit   valid rows become (or are matched to) audience contacts in the background, with
 *               progress on the import; then the numbers are wiped from the import rows
 *   5. report   a CSV of every row that wasn't imported, and why
 *
 * Imports never opt anyone in, never change an existing consent, and never create leads.
 * A known number keeps its lead/customer details: the file's name, city and state are only used
 * where the CRM has none. Cells that look like spreadsheet formulas (=, +, -, @) are cleaned and
 * flagged; nothing in a file is ever evaluated.
 */
import { config } from '#config/env.js';
import { PERMISSIONS as P } from '#constants/permissions.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { Customer } from '#modules/customer/customer.model.js';
import { csvCell } from '#modules/lead/lead.export.js';
import { Lead } from '#modules/lead/lead.model.js';
import { logger } from '#config/logger.js';
import { hasPermission } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { phoneFields } from '#utils/contact.js';
import { encryptField } from '#utils/field-encryption.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { normalizePhone } from '#utils/phone.js';
import {
  AUDIENCE_LIMITS as LIMITS,
  CONSENT_STATUSES,
  SEGMENT_STATUSES,
  SEGMENT_TYPES,
} from './audience.constants.js';
import {
  AudienceConsentEvent,
  AudienceContact,
  AudienceImport,
  AudienceImportRow,
  AudienceSegment,
  AudienceTag,
  IMPORT_STATUSES,
} from './audience.model.js';
import { oid } from './audience.query.js';
import { isMobileNumber, syncPhones, textKey } from './audience.sync.js';
import { recountSegment } from './segment.service.js';
import { tagsByName } from './tag.service.js';

const idOf = (value) => (value ? String(value._id ?? value) : null);
const FORMULA = /^[=+\-@\t\r]+/;
const COMMIT_BATCH = 500;

/** The columns an import understands (the browser maps the file's columns to these). */
export const IMPORT_FIELDS = Object.freeze([
  { key: 'phone', label: 'Mobile number', required: true },
  { key: 'name', label: 'Name' },
  { key: 'city', label: 'City' },
  { key: 'state', label: 'State' },
  { key: 'tags', label: 'Tags (comma separated)' },
]);

export const IMPORT_COUNTRIES = Object.freeze([
  { key: 'IN', label: 'India (+91)' },
  { key: 'AE', label: 'United Arab Emirates (+971)' },
  { key: 'NP', label: 'Nepal (+977)' },
  { key: 'BD', label: 'Bangladesh (+880)' },
  { key: 'LK', label: 'Sri Lanka (+94)' },
  { key: 'GB', label: 'United Kingdom (+44)' },
  { key: 'US', label: 'United States (+1)' },
]);

function toImportDTO(doc) {
  return {
    id: idOf(doc),
    brand: doc.brand,
    fileName: doc.fileName,
    totalRows: doc.totalRows,
    defaultCountry: doc.defaultCountry,
    fields: doc.fields ?? [],
    columns: doc.columns ?? [],
    columnsUntil: doc.columnsUntil ?? null,
    options: {
      tags: (doc.options?.tags ?? []).map(String),
      segment: idOf(doc.options?.segment),
      consent: doc.options?.consent ?? 'none',
    },
    status: doc.status,
    counts: doc.counts ?? {},
    error: doc.error ?? null,
    createdBy: doc.createdBy?.name ? { id: idOf(doc.createdBy), name: doc.createdBy.name } : null,
    createdAt: doc.createdAt,
    startedAt: doc.startedAt ?? null,
    completedAt: doc.completedAt ?? null,
  };
}

async function findImport(id) {
  const doc = await AudienceImport.findById(id).populate({ path: 'createdBy', select: 'name' });
  if (!doc) throw ApiError.notFound('Import not found');
  return doc;
}

export async function createImport(actor, body, requestInfo) {
  if (body.totalRows > LIMITS.importRows) {
    throw ApiError.badRequest(`Import at most ${LIMITS.importRows.toLocaleString('en-IN')} rows at a time`, {
      code: 'IMPORT_TOO_LARGE',
    });
  }
  const options = body.options ?? {};
  if (options.consent === 'opt_out' && !hasPermission(actor, P.AUDIENCE_SUPPRESSION_MANAGE)) {
    throw ApiError.forbidden('Importing a do-not-contact list needs permission to manage suppression', {
      code: 'FORBIDDEN',
    });
  }
  const tagIds = options.tags ?? [];
  if (tagIds.length) {
    if (!hasPermission(actor, P.AUDIENCE_TAG_MANAGE)) {
      throw ApiError.forbidden('Tagging imported contacts needs permission to manage tags', {
        code: 'FORBIDDEN',
      });
    }
    const tags = await AudienceTag.countDocuments({
      _id: { $in: tagIds },
      brand: body.brand,
      archived: false,
    });
    if (tags !== tagIds.length)
      throw ApiError.badRequest('Pick active tags of this brand', { code: 'TAG_WRONG_BRAND' });
  }
  if (options.segment) {
    if (!hasPermission(actor, P.AUDIENCE_SEGMENT_EDIT)) {
      throw ApiError.forbidden('Adding imported contacts to a segment needs permission to edit segments', {
        code: 'FORBIDDEN',
      });
    }
    const segment = await AudienceSegment.findOne({
      _id: options.segment,
      brand: body.brand,
      type: SEGMENT_TYPES.STATIC,
      status: SEGMENT_STATUSES.ACTIVE,
    }).lean();
    if (!segment)
      throw ApiError.badRequest('Pick an active static segment of this brand', { code: 'SEGMENT_INVALID' });
  }
  const doc = await AudienceImport.create({
    brand: body.brand,
    fileName: body.fileName,
    totalRows: body.totalRows,
    defaultCountry: body.defaultCountry ?? config.leads.defaultPhoneCountry,
    fields: body.fields ?? [],
    columns: [...new Set(body.columns ?? [])],
    options: { tags: tagIds, segment: options.segment ?? null, consent: options.consent ?? 'none' },
    createdBy: actor.id,
  });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_IMPORT,
    target: { type: 'audience_import', id: doc._id },
    changes: { stage: 'started', fileName: doc.fileName, totalRows: doc.totalRows, brand: doc.brand },
    requestInfo,
  });
  return { import: toImportDTO(await findImport(doc._id)) };
}

/** A text cell made safe: trimmed, single spaces, no leading formula characters. */
function cleanText(value, max, warnings, label) {
  let text = String(value ?? '')
    // Control characters (tabs, line breaks, NUL…) become spaces.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  if (FORMULA.test(text)) {
    text = text.replace(FORMULA, '').trim();
    warnings.push(`${label}: spreadsheet formula characters removed`);
  }
  if (text.length > max) {
    text = text.slice(0, max);
    warnings.push(`${label}: shortened to ${max} characters`);
  }
  return text;
}

/** Checks one mapped row. Returns the row record to store (without match / duplicate status). */
function checkRow(row, { defaultCountry, tagMap, columns = [] }) {
  const problems = [];
  const warnings = [];
  const rawPhone = String(row.phone ?? '').trim();
  let e164 = null;
  if (!rawPhone) problems.push('No mobile number');
  else {
    e164 = normalizePhone(rawPhone.replace(/^'/, ''), defaultCountry);
    if (!e164) problems.push('Not a valid phone number');
  }
  const name = cleanText(row.name, 120, warnings, 'Name');
  const city = cleanText(row.city, 80, warnings, 'City');
  const state = cleanText(row.state, 80, warnings, 'State');
  const tagNames = [];
  if (row.tags) {
    for (const part of String(row.tags).split(/[,;|]/)) {
      const tagName = cleanText(part, 40, warnings, 'Tag');
      if (!tagName) continue;
      if (tagMap.has(textKey(tagName))) tagNames.push(textKey(tagName));
      else warnings.push(`Unknown tag “${tagName}” (create it under Tags first)`);
    }
  }
  const kept = {};
  for (const column of columns) {
    const value = cleanText(row.columns?.[column], LIMITS.importColumnValue, warnings, column);
    if (value) kept[column] = value;
  }
  const capable = e164 ? isMobileNumber(e164) : false;
  if (e164 && !capable) warnings.push('Not a mobile number: it can’t get WhatsApp messages');
  const fields = e164 ? phoneFields(e164) : null;
  return {
    rowNumber: row.rowNumber,
    status: problems.length ? 'invalid' : 'valid',
    problems,
    warnings,
    phoneHash: fields?.phoneHash ?? null,
    phoneMasked: fields?.phoneMasked ?? null,
    phoneEnc: problems.length ? null : (fields?.phoneEnc ?? null),
    whatsappCapable: capable,
    data: problems.length ? null : { name, city, state, tagNames: [...new Set(tagNames)] },
    columnsEnc: problems.length || !Object.keys(kept).length ? null : encryptField(JSON.stringify(kept)),
  };
}

/** How each valid row's number is already known: contact, lead, customer or new. */
async function matchRows(brand, rows) {
  const hashes = rows.filter((row) => row.status === 'valid').map((row) => row.phoneHash);
  if (!hashes.length) return;
  const [contacts, leads, customers] = await Promise.all([
    AudienceContact.find({ brand, phoneHash: { $in: hashes } })
      .select('phoneHash')
      .lean(),
    Lead.find({ brand, phoneHash: { $in: hashes } })
      .select('phoneHash')
      .lean(),
    Customer.find({ phoneHash: { $in: hashes } })
      .select('phoneHash')
      .lean(),
  ]);
  const inSet = (list) => new Set(list.map((item) => item.phoneHash));
  const [contactSet, leadSet, customerSet] = [inSet(contacts), inSet(leads), inSet(customers)];
  for (const row of rows) {
    if (row.status !== 'valid') continue;
    row.match = contactSet.has(row.phoneHash)
      ? 'contact'
      : leadSet.has(row.phoneHash)
        ? 'lead'
        : customerSet.has(row.phoneHash)
          ? 'customer'
          : 'new';
  }
}

async function recountImport(importId) {
  const groups = await AudienceImportRow.aggregate([
    { $match: { import: importId } },
    {
      $group: {
        _id: { status: '$status', match: '$match' },
        count: { $sum: 1 },
        warned: { $sum: { $cond: [{ $gt: [{ $size: '$warnings' }, 0] }, 1, 0] } },
      },
    },
  ]);
  const counts = { received: 0, valid: 0, invalid: 0, duplicate: 0, existing: 0, new: 0, warnings: 0 };
  for (const group of groups) {
    counts.received += group.count;
    counts[group._id.status] += group.count;
    counts.warnings += group.warned;
    if (group._id.status === 'valid') counts[group._id.match === 'new' ? 'new' : 'existing'] += group.count;
  }
  const set = Object.fromEntries(Object.entries(counts).map(([key, value]) => [`counts.${key}`, value]));
  await AudienceImport.updateOne({ _id: importId }, { $set: set });
  return counts;
}

const rowView = (row) => ({
  rowNumber: row.rowNumber,
  status: row.status,
  match: row.match ?? null,
  phone: row.phoneMasked,
  name: row.data?.name ?? '',
  problems: row.problems ?? [],
  warnings: row.warnings ?? [],
});

/** Checks and stores one chunk of rows. Sending the same chunk again changes nothing. */
export async function addRows(actor, importId, rows) {
  const doc = await findImport(importId);
  if (doc.status !== IMPORT_STATUSES.CHECKING) {
    throw ApiError.badRequest('This import is no longer taking rows', { code: 'IMPORT_CLOSED' });
  }
  if ((doc.counts?.received ?? 0) + rows.length > doc.totalRows) {
    throw ApiError.badRequest('More rows than the file said it had', { code: 'IMPORT_TOO_MANY_ROWS' });
  }
  const tagMap = await tagsByName(doc.brand);
  const checked = rows.map((row) => ({
    import: doc._id,
    ...checkRow(row, { defaultCountry: doc.defaultCountry, tagMap, columns: doc.columns ?? [] }),
  }));

  // A number twice in this chunk: the later rows are duplicates.
  const firstRowFor = new Map();
  for (const row of checked) {
    if (row.status !== 'valid') continue;
    if (firstRowFor.has(row.phoneHash)) {
      Object.assign(row, {
        status: 'duplicate',
        problems: [`Same number as row ${firstRowFor.get(row.phoneHash)}`],
        phoneEnc: null,
        data: null,
        columnsEnc: null,
      });
    } else firstRowFor.set(row.phoneHash, row.rowNumber);
  }
  // …or in an earlier chunk.
  const earlier = await AudienceImportRow.find({
    import: doc._id,
    status: 'valid',
    phoneHash: { $in: [...firstRowFor.keys()] },
  })
    .select('phoneHash rowNumber')
    .lean();
  const earlierRow = new Map(earlier.map((row) => [row.phoneHash, row.rowNumber]));
  for (const row of checked) {
    const first = row.status === 'valid' ? earlierRow.get(row.phoneHash) : undefined;
    if (first !== undefined && first !== row.rowNumber) {
      Object.assign(row, {
        status: 'duplicate',
        problems: [`Same number as row ${first}`],
        phoneEnc: null,
        data: null,
        columnsEnc: null,
      });
    }
  }
  await matchRows(doc.brand, checked);

  try {
    await AudienceImportRow.insertMany(checked, { ordered: false });
  } catch (error) {
    // Rows already stored (a chunk sent twice) are skipped; anything else is a real failure.
    const writeErrors = error?.writeErrors ?? [];
    if (!writeErrors.length || writeErrors.some((item) => (item.code ?? item.err?.code) !== 11000))
      throw error;
  }
  const counts = await recountImport(doc._id);
  return { rows: checked.map(rowView), counts };
}

export async function getImport(actor, importId) {
  const doc = await findImport(importId);
  const [problems, sample] = await Promise.all([
    AudienceImportRow.find({ import: doc._id, status: { $in: ['invalid', 'duplicate'] } })
      .sort({ rowNumber: 1 })
      .limit(50)
      .lean(),
    AudienceImportRow.find({ import: doc._id, status: 'valid' }).sort({ rowNumber: 1 }).limit(10).lean(),
  ]);
  return { import: toImportDTO(doc), problems: problems.map(rowView), sample: sample.map(rowView) };
}

export async function listImports(actor, query) {
  const filter = query.brand ? { brand: query.brand } : {};
  const [docs, total] = await Promise.all([
    AudienceImport.find(filter)
      .sort({ createdAt: -1 })
      .skip(skipFor(query))
      .limit(query.limit)
      .populate({ path: 'createdBy', select: 'name' })
      .lean(),
    AudienceImport.countDocuments(filter),
  ]);
  return { imports: docs.map(toImportDTO), pagination: paginationMeta(query, total) };
}

/**
 * Wipes the numbers and details kept on an import's rows (after it's done or cancelled). The
 * columns kept for campaigns stay for their 30 days unless `columns` is true.
 */
async function wipeRows(importId, { columns = false } = {}) {
  await AudienceImportRow.updateMany(
    {
      import: importId,
      $or: [
        { phoneEnc: { $ne: null } },
        { data: { $ne: null } },
        ...(columns ? [{ columnsEnc: { $ne: null } }] : []),
      ],
    },
    { $set: { phoneEnc: null, data: null, ...(columns && { columnsEnc: null }) } },
  );
}

const ABANDONED_MS = 7 * 24 * 60 * 60 * 1000;
const STUCK_MS = 30 * 60 * 1000;

/**
 * Housekeeping, run by the audience job: wipes kept columns whose 30 days are over, cancels files
 * that were checked but never imported (7 days), and ends imports a server restart cut off (they
 * can simply be run again: people already in are matched, not added twice).
 */
export async function cleanUpImports(now = new Date()) {
  const S = IMPORT_STATUSES;
  const [expired, abandoned, stuck] = await Promise.all([
    AudienceImport.find({ columnsUntil: { $lte: now } })
      .select('_id')
      .limit(100)
      .lean(),
    AudienceImport.find({
      status: S.CHECKING,
      updatedAt: { $lte: new Date(now.getTime() - ABANDONED_MS) },
    })
      .select('_id')
      .limit(100)
      .lean(),
    AudienceImport.find({ status: S.IMPORTING, updatedAt: { $lte: new Date(now.getTime() - STUCK_MS) } })
      .select('_id')
      .limit(100)
      .lean(),
  ]);
  for (const { _id } of expired) {
    await wipeRows(_id, { columns: true });
    // The names stay (which columns the file had); the date going marks them wiped.
    await AudienceImport.updateOne({ _id }, { $set: { columnsUntil: null } });
  }
  for (const { _id } of abandoned) {
    await AudienceImport.updateOne(
      { _id, status: S.CHECKING },
      { $set: { status: S.CANCELLED, completedAt: now, error: 'Not imported within 7 days' } },
    );
    await wipeRows(_id, { columns: true });
  }
  for (const { _id } of stuck) {
    await AudienceImport.updateOne(
      { _id, status: S.IMPORTING },
      {
        $set: {
          status: S.FAILED,
          completedAt: now,
          error: 'The server restarted during the import. Import the file again.',
        },
      },
    );
    await wipeRows(_id, { columns: true });
  }
  return { expired: expired.length, abandoned: abandoned.length, stuck: stuck.length };
}

export async function cancelImport(actor, importId, requestInfo) {
  const doc = await findImport(importId);
  if (![IMPORT_STATUSES.CHECKING, IMPORT_STATUSES.READY].includes(doc.status)) {
    throw ApiError.badRequest('Only an import that hasn’t started can be cancelled', {
      code: 'IMPORT_CLOSED',
    });
  }
  doc.status = IMPORT_STATUSES.CANCELLED;
  doc.completedAt = new Date();
  await doc.save();
  await wipeRows(doc._id, { columns: true });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_IMPORT,
    target: { type: 'audience_import', id: doc._id },
    changes: { stage: 'cancelled', fileName: doc.fileName },
    requestInfo,
  });
  return { import: toImportDTO(doc) };
}

/** Starts importing the valid rows (in the background). Poll GET /imports/:id for progress. */
export async function commitImport(actor, importId, requestInfo) {
  const doc = await findImport(importId);
  if (doc.status !== IMPORT_STATUSES.CHECKING) {
    throw ApiError.badRequest('This import has already been started or cancelled', { code: 'IMPORT_CLOSED' });
  }
  const counts = await recountImport(doc._id);
  if (counts.valid === 0)
    throw ApiError.badRequest('There are no valid rows to import', { code: 'IMPORT_EMPTY' });
  const claimed = await AudienceImport.findOneAndUpdate(
    { _id: doc._id, status: IMPORT_STATUSES.CHECKING },
    { $set: { status: IMPORT_STATUSES.IMPORTING, startedAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!claimed) throw ApiError.conflict('This import is already running', { code: 'IMPORT_CLOSED' });
  const job = processImport(claimed._id, actor, requestInfo).catch((error) =>
    logger.error({ err: error }, 'Audience import failed'),
  );
  if (config.isTest) await job;
  return { import: toImportDTO(await findImport(doc._id)) };
}

async function processImport(importId, actor, requestInfo) {
  const doc = await AudienceImport.findById(importId).lean();
  const tagMap = await tagsByName(doc.brand);
  const fixedTags = (doc.options?.tags ?? []).map(String);
  const segment = doc.options?.segment ?? null;
  const optOut = doc.options?.consent === 'opt_out';
  let imported = 0;
  let failed = 0;
  try {
    let after = 0;
    for (;;) {
      const rows = await AudienceImportRow.find({
        import: importId,
        status: 'valid',
        rowNumber: { $gt: after },
      })
        .sort({ rowNumber: 1 })
        .limit(COMMIT_BATCH)
        .lean();
      if (!rows.length) break;
      after = rows.at(-1).rowNumber;
      const now = new Date();
      const writes = rows.map((row) => {
        const tags = [
          ...new Set([
            ...fixedTags,
            ...(row.data?.tagNames ?? []).map((key) => idOf(tagMap.get(key))).filter(Boolean),
          ]),
        ];
        const addToSet = { origins: 'import', imports: importId };
        if (tags.length) addToSet.tags = { $each: tags.map(oid) };
        if (segment) addToSet.staticSegments = segment;
        return {
          updateOne: {
            filter: { brand: doc.brand, phoneHash: row.phoneHash },
            update: {
              $setOnInsert: {
                phoneMasked: row.phoneMasked,
                phoneEnc: row.phoneEnc,
                whatsappCapable: row.whatsappCapable,
                firstSeenAt: now,
                nameSort: textKey(row.data?.name) || '~',
                name: row.data?.name ?? '',
              },
              $set: {
                imported: {
                  name: row.data?.name ?? '',
                  city: row.data?.city ?? '',
                  state: row.data?.state ?? '',
                  at: now,
                  import: importId,
                  by: actor.id,
                },
              },
              $addToSet: addToSet,
            },
            upsert: true,
          },
        };
      });
      try {
        await AudienceContact.bulkWrite(writes, { ordered: false });
      } catch (error) {
        logger.warn({ err: error }, 'Some audience import rows failed');
      }
      const hashes = rows.map((row) => row.phoneHash);
      await syncPhones(hashes);
      const contacts = await AudienceContact.find({ brand: doc.brand, phoneHash: { $in: hashes } })
        .select('phoneHash consent')
        .lean();
      const byHash = new Map(contacts.map((contact) => [contact.phoneHash, contact]));
      if (optOut) await optOutImported(contacts, doc, actor, now);
      const rowWrites = rows.map((row) => {
        const contact = byHash.get(row.phoneHash);
        if (contact) imported += 1;
        else failed += 1;
        return {
          updateOne: {
            filter: { _id: row._id },
            update: {
              $set: {
                outcome: contact ? 'imported' : 'failed',
                contact: contact?._id ?? null,
                phoneEnc: null,
                data: null,
              },
            },
          },
        };
      });
      await AudienceImportRow.bulkWrite(rowWrites, { ordered: false });
      await AudienceImport.updateOne(
        { _id: importId },
        { $set: { 'counts.imported': imported, 'counts.failed': failed } },
      );
    }
    await AudienceImport.updateOne(
      { _id: importId },
      {
        $set: {
          status: IMPORT_STATUSES.COMPLETED,
          completedAt: new Date(),
          ...(doc.columns?.length && {
            columnsUntil: new Date(Date.now() + LIMITS.importColumnDays * 24 * 60 * 60 * 1000),
          }),
        },
      },
    );
    if (segment) {
      const saved = await AudienceSegment.findById(segment).lean();
      if (saved) await recountSegment(saved);
    }
  } catch (error) {
    await AudienceImport.updateOne(
      { _id: importId },
      {
        $set: {
          status: IMPORT_STATUSES.FAILED,
          error: String(error.message).slice(0, 300),
          completedAt: new Date(),
        },
      },
    );
    await wipeRows(importId, { columns: true });
    throw error;
  } finally {
    await wipeRows(importId);
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.AUDIENCE_IMPORT,
      target: { type: 'audience_import', id: importId },
      changes: {
        stage: 'finished',
        fileName: doc.fileName,
        totalRows: doc.totalRows,
        imported,
        failed,
        doNotContact: optOut,
      },
      requestInfo,
    });
  }
}

/** A do-not-contact import: everyone in it opted out (never the other way round). */
async function optOutImported(contacts, doc, actor, now) {
  const fresh = contacts.filter((contact) => contact.consent?.status !== CONSENT_STATUSES.OPTED_OUT);
  if (!fresh.length) return;
  await AudienceContact.updateMany(
    { _id: { $in: fresh.map((contact) => contact._id) } },
    {
      $set: {
        'consent.status': CONSENT_STATUSES.OPTED_OUT,
        'consent.source': 'import_file',
        'consent.evidence': `File: ${doc.fileName}`.slice(0, 500),
        'consent.at': now,
        'consent.by': actor.id,
        'consent.optedOutAt': now,
      },
    },
    { timestamps: false },
  );
  await AudienceConsentEvent.insertMany(
    fresh.map((contact) => ({
      contact: contact._id,
      brand: doc.brand,
      kind: 'consent',
      from: contact.consent?.status ?? 'unknown',
      to: CONSENT_STATUSES.OPTED_OUT,
      source: 'import_file',
      evidence: `File: ${doc.fileName}`.slice(0, 500),
      by: actor.id,
      ref: String(doc._id),
      at: now,
    })),
  );
}

const MATCH_LABEL = {
  new: 'New contact',
  contact: 'Already in the audience',
  lead: 'Matches a lead',
  customer: 'Matches a customer',
};

/** Every row that wasn't imported (or was imported with warnings), as CSV. No phone numbers. */
export async function importReport(importId) {
  const doc = await findImport(importId);
  const rows = await AudienceImportRow.find({
    import: doc._id,
    $or: [{ status: { $ne: 'valid' } }, { 'warnings.0': { $exists: true } }, { outcome: 'failed' }],
  })
    .sort({ rowNumber: 1 })
    .lean();
  const lines = [['Row', 'Result', 'Phone (masked)', 'Problems', 'Warnings', 'Match']];
  for (const row of rows) {
    const result =
      row.status === 'invalid'
        ? 'Not imported: invalid'
        : row.status === 'duplicate'
          ? 'Not imported: duplicate'
          : row.outcome === 'failed'
            ? 'Not imported: failed'
            : row.outcome === 'imported'
              ? 'Imported with warnings'
              : 'Valid (not imported yet)';
    lines.push([
      row.rowNumber,
      result,
      row.phoneMasked ?? '',
      (row.problems ?? []).join('; '),
      (row.warnings ?? []).join('; '),
      row.match ? MATCH_LABEL[row.match] : '',
    ]);
  }
  const body = lines.map((line) => line.map(csvCell).join(',')).join('\r\n');
  return { filename: `import-report-${String(doc._id).slice(-6)}.csv`, csv: `\uFEFF${body}\r\n` };
}

/** The sample file: our columns, with made-up example rows. */
export function sampleCsv() {
  const lines = [
    ['Mobile number', 'Name', 'City', 'State', 'Tags'],
    ['98765 43210', 'Priya Sharma', 'New Delhi', 'Delhi', 'VIP Customer, Repeat Buyer'],
    ['919123456780', 'Rahul Verma', 'Pune', 'Maharashtra', 'Interested'],
  ];
  return `\uFEFF${lines.map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
