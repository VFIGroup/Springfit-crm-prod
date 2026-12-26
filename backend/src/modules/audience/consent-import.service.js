/**
 * Consent imports: files of WhatsApp marketing decisions made outside the CRM (for example
 * ConvertWay's unsubscribe list, or its records of who opted in), for one brand chosen up front.
 *
 *   opt_out  every valid number is opted out of the brand's marketing as soon as it is confirmed.
 *            It only ever restricts sending, so it needs no second person.
 *   opt_in   every row must carry its evidence: when the person agreed, how (an accepted method),
 *            the exact words they saw (naming the brand and WhatsApp), and that the box wasn't
 *            pre-ticked. Rows that fail are refused, with the reason. The file then waits for
 *            approval by someone other than the uploader; only then are the rows applied.
 *
 * Opt-in rows never re-subscribe anyone: a person who opted out (STOP, WhatsApp's own setting,
 * staff, an opt-out import) or is on the do-not-contact list is refused when the file is checked,
 * and again when it is applied (a STOP that came in while the file waited still wins).
 * Imports never create leads. Cells that look like spreadsheet formulas are cleaned; nothing in a
 * file is ever evaluated. Numbers are kept encrypted on the rows only until the import ends.
 */
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { csvCell } from '#modules/lead/lead.export.js';
import { User } from '#modules/user/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { phoneFields } from '#utils/contact.js';
import { decryptField } from '#utils/field-encryption.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { normalizePhone } from '#utils/phone.js';
import {
  AUDIENCE_LIMITS as LIMITS,
  CONSENT_STATUSES,
  IMPORT_OPT_IN_METHODS,
  IMPORT_OPT_IN_METHOD_KEYS,
} from './audience.constants.js';
import { AudienceContact } from './audience.model.js';
import { isMobileNumber } from './audience.sync.js';
import {
  AudienceConsentImport,
  AudienceConsentImportRow,
  CONSENT_IMPORT_KINDS as KINDS,
  CONSENT_IMPORT_STATUSES as S,
} from './consent.model.js';
import { optOutByPhone, recordOptIn } from './consent.service.js';
import { brandLabel } from './consent-wording.service.js';

const idOf = (value) => (value ? String(value._id ?? value) : null);
const DAY_MS = 24 * 60 * 60 * 1000;
const FORMULA = /^[=+\-@\t\r]+/;
const BATCH = 500;
const STUCK_MS = 30 * 60 * 1000;
const ABANDONED_MS = 7 * DAY_MS;

/** The columns each kind understands (the browser maps the file's columns to these). */
export const CONSENT_IMPORT_FIELDS = Object.freeze({
  [KINDS.OPT_OUT]: [
    { key: 'phone', label: 'Mobile number', required: true },
    { key: 'at', label: 'Opted out on' },
    { key: 'note', label: 'Note' },
  ],
  [KINDS.OPT_IN]: [
    { key: 'phone', label: 'Mobile number', required: true },
    { key: 'at', label: 'Opted in on', required: true },
    { key: 'method', label: 'How they opted in', required: true },
    { key: 'wording', label: 'Words they agreed to', required: true },
    { key: 'preTicked', label: 'Box was pre-ticked (yes/no)', required: true },
    { key: 'reference', label: 'Reference id' },
  ],
});

// ---- Cells ------------------------------------------------------------------------------------

/** A text cell made safe: trimmed, single spaces, no leading formula characters. */
function cleanText(value, max) {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(FORMULA, '')
    .trim();
  return text ? text.slice(0, max) : '';
}

const MONTHS = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

/**
 * A date cell: ISO (2026-03-01, 2026-03-01T10:30, 2026-03-01 10:30), Indian day-first
 * (01/03/2026, 01-03-2026 10:30), "1 Mar 2026", or an Excel serial number. Times without a zone
 * are India time. Returns a Date or null.
 */
export function parseDate(value) {
  if (value === null || value === undefined || value === '') return null;
  // A spreadsheet date read as text ("46327.5") is still an Excel serial number.
  if (typeof value === 'string' && /^\d{5}(\.\d+)?$/.test(value.trim())) value = Number(value);
  if (typeof value === 'number' && value > 20000 && value < 80000) {
    // Excel: days since 1899-12-30, in India time.
    return new Date(Math.round((value - 25569) * DAY_MS) - 5.5 * 60 * 60 * 1000);
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const text = String(value).trim();
  const ist = (y, m, d, hh = 0, mm = 0) => {
    const date = new Date(Date.UTC(y, m, d, hh, mm) - 5.5 * 60 * 60 * 1000);
    const back = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
    return back.getUTCFullYear() === y && back.getUTCMonth() === m && back.getUTCDate() === d ? date : null;
  };
  let match =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(
      text,
    );
  if (match) {
    if (match[6]) {
      const date = new Date(text.replace(' ', 'T'));
      return Number.isNaN(date.getTime()) ? null : date;
    }
    return ist(+match[1], +match[2] - 1, +match[3], +(match[4] ?? 0), +(match[5] ?? 0));
  }
  match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/.exec(text);
  if (match) return ist(+match[3], +match[2] - 1, +match[1], +(match[4] ?? 0), +(match[5] ?? 0));
  match = /^(\d{1,2})[\s-]([A-Za-z]{3})[A-Za-z]*[\s-,]+(\d{4})$/.exec(text);
  if (match && MONTHS[match[2].toLowerCase()] !== undefined)
    return ist(+match[3], MONTHS[match[2].toLowerCase()], +match[1]);
  return null;
}

const NOT_PRE_TICKED = new Set([
  'no',
  'n',
  'false',
  '0',
  'not pre-ticked',
  'not preticked',
  'unticked',
  'unchecked',
]);
const PRE_TICKED = new Set(['yes', 'y', 'true', '1', 'pre-ticked', 'preticked', 'ticked', 'checked']);

/** What words an opted-in person saw must at least say: the brand and WhatsApp. */
function wordingProblem(text, brand) {
  if (text.length < 20) return 'The words they agreed to are missing or too short';
  if (!/whatsapp/i.test(text)) return 'The words they agreed to don’t mention WhatsApp';
  const lower = text.toLowerCase();
  if (!lower.includes(brand) && !lower.includes(brandLabel(brand).toLowerCase()))
    return `The words they agreed to don’t name ${brandLabel(brand)}`;
  return null;
}

function methodKey(value) {
  const text = cleanText(value, 60)
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (IMPORT_OPT_IN_METHOD_KEYS.includes(text)) return text;
  const byLabel = IMPORT_OPT_IN_METHODS.find(
    (method) => method.label.toLowerCase() === cleanText(value, 60).toLowerCase(),
  );
  return byLabel?.key ?? null;
}

/** One row checked: { status, problems, phone fields, data }. */
function checkRow(row, doc, now) {
  const problems = [];
  const rawPhone = String(row.phone ?? '').trim();
  let e164 = null;
  if (!rawPhone) problems.push('No mobile number');
  else {
    e164 = normalizePhone(rawPhone.replace(/^'/, ''), doc.defaultCountry);
    if (!e164) problems.push('Not a valid phone number');
  }
  const data = { at: null, method: null, wording: null, reference: null, note: null };
  const at = parseDate(row.at);
  if (row.at !== undefined && row.at !== null && row.at !== '' && !at) problems.push('Date not understood');
  if (at && at.getTime() > now.getTime() + DAY_MS) problems.push('Date is in the future');
  data.at = at;

  if (doc.kind === KINDS.OPT_IN) {
    if (e164 && !isMobileNumber(e164)) problems.push('Not a mobile number: it can’t get WhatsApp messages');
    if (!at && !problems.includes('Date not understood')) problems.push('When they opted in is missing');
    if (at && now.getTime() - at.getTime() > LIMITS.optInMaxAgeDays * DAY_MS)
      problems.push(
        `Opted in more than ${Math.round(LIMITS.optInMaxAgeDays / 365)} years ago: ask again instead`,
      );
    data.method = methodKey(row.method);
    if (!data.method) problems.push('How they opted in is missing or not an accepted method');
    data.wording = cleanText(row.wording, LIMITS.wordingText);
    const wording = wordingProblem(data.wording, doc.brand);
    if (wording) problems.push(wording);
    const preTicked = cleanText(row.preTicked, 30).toLowerCase();
    if (PRE_TICKED.has(preTicked)) problems.push('The box was pre-ticked: that isn’t consent');
    else if (!NOT_PRE_TICKED.has(preTicked)) problems.push('Say whether the box was pre-ticked (yes or no)');
    data.reference = cleanText(row.reference, 200) || null;
  } else {
    data.note = cleanText(row.note, 300) || null;
  }
  const fields = e164 ? phoneFields(e164) : null;
  return {
    rowNumber: row.rowNumber,
    status: problems.length ? 'invalid' : 'valid',
    problems,
    phoneHash: fields?.phoneHash ?? null,
    phoneMasked: fields?.phoneMasked ?? null,
    phoneEnc: problems.length ? null : (fields?.phoneEnc ?? null),
    data: problems.length ? null : data,
  };
}

// ---- Reading ----------------------------------------------------------------------------------

async function peopleNames(docs) {
  const ids = docs.flatMap((doc) => [doc.createdBy, doc.reviewedBy]).filter(Boolean);
  const people = await User.find({ _id: { $in: ids } })
    .select('name')
    .lean();
  return new Map(people.map((person) => [String(person._id), person.name]));
}

function toImportDTO(doc, names = new Map(), actor = null) {
  return {
    id: idOf(doc),
    kind: doc.kind,
    brand: doc.brand,
    origin: doc.origin,
    fileName: doc.fileName,
    totalRows: doc.totalRows,
    note: doc.note ?? null,
    status: doc.status,
    counts: doc.counts ?? {},
    createdBy: { id: idOf(doc.createdBy), name: names.get(String(doc.createdBy)) ?? null },
    createdAt: doc.createdAt,
    submittedAt: doc.submittedAt ?? null,
    reviewedBy: doc.reviewedBy
      ? { id: idOf(doc.reviewedBy), name: names.get(String(doc.reviewedBy)) ?? null }
      : null,
    reviewedAt: doc.reviewedAt ?? null,
    reviewNote: doc.reviewNote ?? null,
    completedAt: doc.completedAt ?? null,
    error: doc.error ?? null,
    // The uploader may never approve their own opt-in file.
    ownImport: actor ? String(doc.createdBy) === String(actor.id) : false,
  };
}

async function findImport(id) {
  const doc = await AudienceConsentImport.findById(id).lean();
  if (!doc) throw ApiError.notFound('Consent import not found');
  return doc;
}

async function dto(id, actor) {
  const doc = await findImport(id);
  return toImportDTO(doc, await peopleNames([doc]), actor);
}

async function recount(importId) {
  const groups = await AudienceConsentImportRow.aggregate([
    { $match: { import: importId } },
    { $group: { _id: { status: '$status', outcome: '$outcome' }, count: { $sum: 1 } } },
  ]);
  const counts = {
    received: 0,
    valid: 0,
    invalid: 0,
    duplicate: 0,
    blocked: 0,
    applied: 0,
    unchanged: 0,
    skipped: 0,
  };
  for (const { _id, count } of groups) {
    counts.received += count;
    counts[_id.status] = (counts[_id.status] ?? 0) + count;
    if (_id.outcome === 'applied') counts.applied += count;
    else if (_id.outcome === 'unchanged') counts.unchanged += count;
    else if (_id.outcome) counts.skipped += count;
  }
  await AudienceConsentImport.updateOne(
    { _id: importId },
    { $set: Object.fromEntries(Object.entries(counts).map(([key, value]) => [`counts.${key}`, value])) },
  );
  return counts;
}

const rowView = (row) => ({
  rowNumber: row.rowNumber,
  status: row.status,
  phone: row.phoneMasked,
  problems: row.problems ?? [],
  at: row.data?.at ?? null,
  method: row.data?.method ?? null,
  reference: row.data?.reference ?? null,
  outcome: row.outcome ?? null,
});

// ---- Steps ------------------------------------------------------------------------------------

export async function createConsentImport(actor, body, requestInfo) {
  if (body.totalRows > LIMITS.consentImportRows) {
    throw ApiError.badRequest(`At most ${LIMITS.consentImportRows.toLocaleString('en-IN')} rows per file`, {
      code: 'IMPORT_TOO_LARGE',
    });
  }
  const doc = await AudienceConsentImport.create({
    kind: body.kind,
    brand: body.brand,
    origin: body.origin,
    fileName: body.fileName,
    totalRows: body.totalRows,
    defaultCountry: body.defaultCountry ?? config.leads.defaultPhoneCountry,
    note: body.note ?? null,
    createdBy: actor.id,
  });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_CONSENT_IMPORT,
    target: { type: 'consent_import', id: doc._id },
    changes: {
      stage: 'started',
      kind: doc.kind,
      brand: doc.brand,
      origin: doc.origin,
      totalRows: doc.totalRows,
    },
    requestInfo,
  });
  return { import: await dto(doc._id, actor) };
}

/** Checks and stores one chunk of rows. Sending the same chunk again changes nothing. */
export async function addConsentRows(actor, importId, rows) {
  const doc = await findImport(importId);
  if (doc.status !== S.CHECKING) {
    throw ApiError.badRequest('This import is no longer taking rows', { code: 'IMPORT_CLOSED' });
  }
  if (String(doc.createdBy) !== String(actor.id)) {
    throw ApiError.forbidden('Only the person who started this import can add rows to it', {
      code: 'FORBIDDEN',
    });
  }
  if ((doc.counts?.received ?? 0) + rows.length > doc.totalRows) {
    throw ApiError.badRequest('More rows than the file said it had', { code: 'IMPORT_TOO_MANY_ROWS' });
  }
  const now = new Date();
  const checked = rows.map((row) => ({ import: doc._id, ...checkRow(row, doc, now) }));

  // Duplicates: in this chunk, or in an earlier one.
  const first = new Map();
  const earlier = await AudienceConsentImportRow.find({
    import: doc._id,
    status: { $in: ['valid', 'blocked'] },
    phoneHash: { $in: checked.filter((row) => row.phoneHash).map((row) => row.phoneHash) },
  })
    .select('phoneHash rowNumber')
    .lean();
  for (const row of earlier) first.set(row.phoneHash, row.rowNumber);
  for (const row of checked) {
    if (row.status !== 'valid') continue;
    const seen = first.get(row.phoneHash);
    if (seen !== undefined && seen !== row.rowNumber) {
      Object.assign(row, {
        status: 'duplicate',
        problems: [`Same number as row ${seen}`],
        phoneEnc: null,
        data: null,
      });
    } else first.set(row.phoneHash, row.rowNumber);
  }

  // Opt-ins for people who opted out or are on the do-not-contact list: refused now.
  if (doc.kind === KINDS.OPT_IN) {
    const hashes = checked.filter((row) => row.status === 'valid').map((row) => row.phoneHash);
    const contacts = hashes.length
      ? await AudienceContact.find({ brand: doc.brand, phoneHash: { $in: hashes } })
          .select('phoneHash consent.status suppression.active')
          .lean()
      : [];
    const byHash = new Map(contacts.map((contact) => [contact.phoneHash, contact]));
    for (const row of checked) {
      const contact = row.status === 'valid' ? byHash.get(row.phoneHash) : null;
      if (contact?.consent?.status === CONSENT_STATUSES.OPTED_OUT) {
        Object.assign(row, {
          status: 'blocked',
          problems: ['They opted out: an import never re-subscribes anyone'],
          phoneEnc: null,
        });
      } else if (contact?.suppression?.active) {
        Object.assign(row, { status: 'blocked', problems: ['On the do-not-contact list'], phoneEnc: null });
      }
    }
  }

  try {
    await AudienceConsentImportRow.insertMany(checked, { ordered: false });
  } catch (error) {
    const writeErrors = error?.writeErrors ?? [];
    if (!writeErrors.length || writeErrors.some((item) => (item.code ?? item.err?.code) !== 11000))
      throw error;
  }
  const counts = await recount(doc._id);
  return { rows: checked.map(rowView), counts };
}

export async function getConsentImport(actor, importId, query = {}) {
  const doc = await findImport(importId);
  const filter = { import: doc._id, ...(query.status ? { status: query.status } : {}) };
  const page = { page: query.page ?? 1, limit: query.limit ?? 25 };
  const [rows, total] = await Promise.all([
    AudienceConsentImportRow.find(filter).sort({ rowNumber: 1 }).skip(skipFor(page)).limit(page.limit).lean(),
    AudienceConsentImportRow.countDocuments(filter),
  ]);
  return {
    import: toImportDTO(doc, await peopleNames([doc]), actor),
    rows: rows.map(rowView),
    pagination: paginationMeta(page, total),
  };
}

export async function listConsentImports(actor, query) {
  const filter = {
    ...(query.brand ? { brand: query.brand } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.kind ? { kind: query.kind } : {}),
  };
  const [docs, total] = await Promise.all([
    AudienceConsentImport.find(filter).sort({ createdAt: -1 }).skip(skipFor(query)).limit(query.limit).lean(),
    AudienceConsentImport.countDocuments(filter),
  ]);
  const names = await peopleNames(docs);
  return {
    imports: docs.map((doc) => toImportDTO(doc, names, actor)),
    pagination: paginationMeta(query, total),
  };
}

async function wipeRows(importId) {
  await AudienceConsentImportRow.updateMany(
    { import: importId, phoneEnc: { $ne: null } },
    { $set: { phoneEnc: null } },
  );
}

/**
 * Done checking. An opt-out list is applied now; an opt-in file goes to someone else for approval.
 */
export async function submitConsentImport(actor, importId, requestInfo) {
  const doc = await findImport(importId);
  if (doc.status !== S.CHECKING)
    throw ApiError.badRequest('This import was already submitted', { code: 'IMPORT_CLOSED' });
  if (String(doc.createdBy) !== String(actor.id)) {
    throw ApiError.forbidden('Only the person who started this import can submit it', { code: 'FORBIDDEN' });
  }
  const counts = await recount(doc._id);
  if (counts.received < doc.totalRows) {
    throw ApiError.badRequest('Not every row has been checked yet', { code: 'IMPORT_INCOMPLETE' });
  }
  if (counts.valid === 0)
    throw ApiError.badRequest('There are no valid rows to import', { code: 'IMPORT_EMPTY' });
  const next = doc.kind === KINDS.OPT_IN ? S.AWAITING_APPROVAL : S.APPLYING;
  const claimed = await AudienceConsentImport.findOneAndUpdate(
    { _id: doc._id, status: S.CHECKING },
    {
      $set: { status: next, submittedAt: new Date(), ...(next === S.APPLYING && { startedAt: new Date() }) },
    },
    { returnDocument: 'after' },
  ).lean();
  if (!claimed) throw ApiError.conflict('This import was already submitted', { code: 'IMPORT_CLOSED' });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_CONSENT_IMPORT,
    target: { type: 'consent_import', id: doc._id },
    changes: {
      stage: next === S.APPLYING ? 'applying' : 'awaiting_approval',
      kind: doc.kind,
      valid: counts.valid,
    },
    requestInfo,
  });
  if (next === S.APPLYING) await startApplying(doc._id, actor);
  return { import: await dto(doc._id, actor) };
}

/** Approves someone else's opt-in file and applies it. */
export async function approveConsentImport(actor, importId, { note = null } = {}, requestInfo) {
  const doc = await findImport(importId);
  if (doc.kind !== KINDS.OPT_IN)
    throw ApiError.badRequest('Only opt-in imports need approval', { code: 'IMPORT_NO_APPROVAL' });
  if (String(doc.createdBy) === String(actor.id)) {
    throw ApiError.forbidden('Someone else has to approve an opt-in import you uploaded', {
      code: 'APPROVE_OWN_IMPORT',
    });
  }
  const claimed = await AudienceConsentImport.findOneAndUpdate(
    { _id: doc._id, status: S.AWAITING_APPROVAL },
    {
      $set: {
        status: S.APPLYING,
        reviewedBy: actor.id,
        reviewedAt: new Date(),
        reviewNote: note,
        startedAt: new Date(),
      },
    },
    { returnDocument: 'after' },
  ).lean();
  if (!claimed) throw ApiError.conflict('This import isn’t waiting for approval', { code: 'IMPORT_CLOSED' });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_CONSENT_IMPORT,
    target: { type: 'consent_import', id: doc._id },
    changes: { stage: 'approved', kind: doc.kind, brand: doc.brand, valid: doc.counts?.valid ?? 0 },
    requestInfo,
  });
  await startApplying(doc._id, actor);
  return { import: await dto(doc._id, actor) };
}

export async function rejectConsentImport(actor, importId, { note }, requestInfo) {
  const doc = await findImport(importId);
  if (String(doc.createdBy) === String(actor.id)) {
    throw ApiError.forbidden('Cancel your own import instead of rejecting it', {
      code: 'APPROVE_OWN_IMPORT',
    });
  }
  const claimed = await AudienceConsentImport.findOneAndUpdate(
    { _id: doc._id, status: S.AWAITING_APPROVAL },
    {
      $set: {
        status: S.REJECTED,
        reviewedBy: actor.id,
        reviewedAt: new Date(),
        reviewNote: note,
        completedAt: new Date(),
      },
    },
  ).lean();
  if (!claimed) throw ApiError.conflict('This import isn’t waiting for approval', { code: 'IMPORT_CLOSED' });
  await wipeRows(doc._id);
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_CONSENT_IMPORT,
    target: { type: 'consent_import', id: doc._id },
    changes: { stage: 'rejected', kind: doc.kind, note: note.slice(0, 120) },
    requestInfo,
  });
  return { import: await dto(doc._id, actor) };
}

export async function cancelConsentImport(actor, importId, requestInfo) {
  const doc = await findImport(importId);
  if (String(doc.createdBy) !== String(actor.id)) {
    throw ApiError.forbidden('Only the person who started this import can cancel it', { code: 'FORBIDDEN' });
  }
  const claimed = await AudienceConsentImport.findOneAndUpdate(
    { _id: doc._id, status: { $in: [S.CHECKING, S.AWAITING_APPROVAL] } },
    { $set: { status: S.CANCELLED, completedAt: new Date() } },
  ).lean();
  if (!claimed)
    throw ApiError.badRequest('Only an import that hasn’t been applied can be cancelled', {
      code: 'IMPORT_CLOSED',
    });
  await wipeRows(doc._id);
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_CONSENT_IMPORT,
    target: { type: 'consent_import', id: doc._id },
    changes: { stage: 'cancelled', kind: doc.kind },
    requestInfo,
  });
  return { import: await dto(doc._id, actor) };
}

// ---- Applying ---------------------------------------------------------------------------------

const OPT_IN_OUTCOME = {
  opted_in: 'applied',
  reconfirmed: 'unchanged',
  duplicate: 'unchanged',
  kept_opted_out: 'skipped_opted_out',
};

async function applyRow(row, doc, by) {
  const e164 = decryptField(row.phoneEnc);
  const evidenceBase = `${doc.origin} file “${doc.fileName}”, row ${row.rowNumber}`;
  if (doc.kind === KINDS.OPT_OUT) {
    const result = await optOutByPhone({
      brand: doc.brand,
      e164,
      source: 'optout_import',
      evidence: `${evidenceBase}${row.data?.note ? ` (${row.data.note})` : ''}`,
      reference: `consent-import:${idOf(doc)}:row:${row.rowNumber}`,
      ref: `consent-import:${idOf(doc)}`,
      by,
      capturedAt: row.data?.at ?? new Date(),
      audit: false,
    });
    return { outcome: result.changed ? 'applied' : 'unchanged', contact: result.contactId };
  }
  // A do-not-contact entry made while the file waited: still not applied.
  const contact = await AudienceContact.findOne({ brand: doc.brand, phoneHash: row.phoneHash })
    .select('suppression.active')
    .lean();
  if (contact?.suppression?.active) return { outcome: 'skipped_suppressed', contact: idOf(contact) };
  const method = IMPORT_OPT_IN_METHODS.find((item) => item.key === row.data.method);
  const result = await recordOptIn({
    brand: doc.brand,
    e164,
    source: 'consent_import',
    channel: `import:${row.data.method}`,
    wordingText: row.data.wording,
    reference: row.data.reference
      ? `${doc.origin}:${row.data.reference}`
      : `consent-import:${idOf(doc)}:row:${row.rowNumber}`,
    capturedAt: row.data.at,
    evidence: `${evidenceBase}: ${method?.label ?? row.data.method}; approved by a second person`,
    ref: `consent-import:${idOf(doc)}`,
    by,
    audit: false,
  });
  return { outcome: OPT_IN_OUTCOME[result.outcome] ?? 'failed', contact: result.contactId };
}

async function processImport(importId, actorId) {
  const doc = await AudienceConsentImport.findById(importId).lean();
  // Opt-ins are recorded in the approver's name; opt-outs in the uploader's.
  const by = doc.reviewedBy ?? actorId ?? doc.createdBy;
  try {
    for (;;) {
      const rows = await AudienceConsentImportRow.find({ import: importId, status: 'valid', outcome: null })
        .sort({ rowNumber: 1 })
        .limit(BATCH)
        .lean();
      if (!rows.length) break;
      for (const row of rows) {
        let result;
        try {
          result = await applyRow(row, doc, by);
        } catch (error) {
          logger.error({ err: error }, 'Consent import: row not applied');
          result = { outcome: 'failed', contact: null };
        }
        await AudienceConsentImportRow.updateOne(
          { _id: row._id },
          { $set: { outcome: result.outcome, contact: result.contact ?? null, phoneEnc: null } },
        );
      }
      await recount(importId);
    }
    const counts = await recount(importId);
    await AudienceConsentImport.updateOne(
      { _id: importId, status: S.APPLYING },
      { $set: { status: S.COMPLETED, completedAt: new Date() } },
    );
    await wipeRows(importId);
    await recordAudit({
      actor: null,
      action: AUDIT_ACTIONS.AUDIENCE_CONSENT_IMPORT,
      target: { type: 'consent_import', id: importId },
      changes: {
        stage: 'completed',
        kind: doc.kind,
        brand: doc.brand,
        applied: counts.applied,
        unchanged: counts.unchanged,
        skipped: counts.skipped,
      },
    });
  } catch (error) {
    await AudienceConsentImport.updateOne(
      { _id: importId },
      { $set: { status: S.FAILED, completedAt: new Date(), error: String(error.message).slice(0, 300) } },
    );
    await wipeRows(importId);
    throw error;
  }
}

async function startApplying(importId, actor) {
  const job = processImport(importId, actor?.id ?? null).catch((error) =>
    logger.error({ err: error }, 'Consent import failed'),
  );
  if (config.isTest) await job;
}

/**
 * Housekeeping (with the audience job): an apply a restart cut off is picked up where it stopped
 * (every row's outcome is saved, so nothing is applied twice); files checked but never submitted
 * are cancelled after 7 days.
 */
export async function cleanUpConsentImports(now = new Date()) {
  const [stuck, abandoned] = await Promise.all([
    AudienceConsentImport.find({
      status: S.APPLYING,
      updatedAt: { $lte: new Date(now.getTime() - STUCK_MS) },
    })
      .select('_id')
      .limit(20)
      .lean(),
    AudienceConsentImport.find({
      status: S.CHECKING,
      updatedAt: { $lte: new Date(now.getTime() - ABANDONED_MS) },
    })
      .select('_id')
      .limit(100)
      .lean(),
  ]);
  for (const { _id } of stuck) {
    await AudienceConsentImport.updateOne({ _id }, { $set: { updatedAt: now } });
    await startApplying(_id, null);
  }
  for (const { _id } of abandoned) {
    await AudienceConsentImport.updateOne(
      { _id, status: S.CHECKING },
      { $set: { status: S.CANCELLED, completedAt: now, error: 'Not submitted within 7 days' } },
    );
    await wipeRows(_id);
  }
  return { resumed: stuck.length, abandoned: abandoned.length };
}

// ---- Files ------------------------------------------------------------------------------------

const RESULT = {
  invalid: 'Refused: invalid',
  duplicate: 'Refused: duplicate',
  blocked: 'Refused: opted out or do-not-contact',
};
const OUTCOME = {
  applied: 'Applied',
  unchanged: 'Already so',
  skipped_opted_out: 'Not applied: they opted out',
  skipped_suppressed: 'Not applied: do-not-contact',
  failed: 'Not applied: failed',
};

/** Every row with its result (numbers masked). */
export async function consentImportReport(importId) {
  const doc = await findImport(importId);
  const rows = await AudienceConsentImportRow.find({ import: doc._id }).sort({ rowNumber: 1 }).lean();
  const lines = [['Row', 'Result', 'Phone (masked)', 'Problems', 'Date', 'Method', 'Reference']];
  for (const row of rows) {
    lines.push([
      row.rowNumber,
      RESULT[row.status] ?? OUTCOME[row.outcome] ?? 'Checked, not applied',
      row.phoneMasked ?? '',
      (row.problems ?? []).join('; '),
      row.data?.at ? row.data.at.toISOString() : '',
      row.data?.method ?? '',
      row.data?.reference ?? '',
    ]);
  }
  const body = lines.map((line) => line.map(csvCell).join(',')).join('\r\n');
  return { filename: `consent-import-${String(doc._id).slice(-6)}.csv`, csv: `\uFEFF${body}\r\n` };
}

/** A sample file for each kind, with made-up rows. */
export function consentImportSample(kind) {
  const lines =
    kind === KINDS.OPT_IN
      ? [
          [
            'Mobile number',
            'Opted in on',
            'How they opted in',
            'Words they agreed to',
            'Box was pre-ticked',
            'Reference id',
          ],
          [
            '98765 43210',
            '2026-11-02 14:05',
            'checkout_checkbox',
            'Yes, send me offers and order updates from Springfit on WhatsApp. Reply STOP anytime.',
            'no',
            'CW-1001',
          ],
        ]
      : [
          ['Mobile number', 'Opted out on', 'Note'],
          ['98765 43210', '2026-10-15', 'Unsubscribed in ConvertWay'],
        ];
  return `\uFEFF${lines.map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
