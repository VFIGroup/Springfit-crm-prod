/**
 * The audience side of WhatsApp Campaigns: everything the Campaigns module needs to pick who a
 * campaign goes to, without sending anything itself. Contract: docs/whatsapp-audience.md
 * ("Campaigns integration").
 *
 * A choice of people (`selection`) is a union of any of:
 *   segmentIds        active segments of the brand
 *   leadFilters       { city, state, status[], source[], assignedTo[], from, to } on the latest lead
 *   leadIds           picked leads (only those the person may see)
 *   importIds         finished CSV / Excel imports of the brand
 * minus everyone in excludeSegmentIds. Each person counts once.
 *
 *   previewAudience     counts: matched, duplicates across the sources, excluded (by segment, opted
 *                       out, no consent, do-not-contact, not WhatsApp, not visible)
 *   resolveRecipients   the eligible contacts, page by page (ids and masked numbers only)
 *   createSnapshot      fixes the audience: brings the audience up to date with the CRM, works out
 *                       every dynamic segment again, de-duplicates, and stores the recipients
 *                       (immutable). Requires campaign.create.
 *   recheckSnapshot     the recipients' eligibility now (consent and do-not-contact may change after
 *                       the snapshot), for the campaign screen
 *   openAudience, eligiblePeople, snapshotPeople
 *                       server-side only: the people with their personalisation details, in batches
 *   sendableRecipients  server-side only: an async generator for the sender, re-checking consent and
 *                       do-not-contact per batch, yielding the phone number to send to
 *   checkSendable       server-side only: the last check right before one message goes out
 *
 * Phone numbers never leave the server through these: APIs carry contact, lead and customer ids
 * and masked numbers. Everything is limited to the caller's scope and to one brand; a snapshot is
 * readable by whoever made it and by people who see the whole audience.
 */
import mongoose from 'mongoose';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { Customer } from '#modules/customer/customer.model.js';
import { leadScopeFilter } from '#modules/lead/lead.access.js';
import { Lead } from '#modules/lead/lead.model.js';
import { User } from '#modules/user/user.model.js';
import { WhatsAppConversation } from '#modules/whatsapp/whatsapp.model.js';
import { ApiError } from '#utils/api-error.js';
import { endOfIstDay, isDay, startOfIstDay } from '#utils/days.js';
import { decryptField } from '#utils/field-encryption.js';
import { SCOPES } from '#constants/scopes.js';
import { effectiveScope } from '#utils/access-control.js';
import { andFilters, audienceScopeFilter, seesWholeAudience } from './audience.access.js';
import {
  AUDIENCE_LIMITS as LIMITS,
  CONSENT_STATUSES,
  OPT_IN_SOURCE_KEYS,
  SEGMENT_STATUSES,
  SEGMENT_TYPES,
} from './audience.constants.js';
import {
  AudienceContact,
  AudienceImport,
  AudienceImportRow,
  AudienceSegment,
  AudienceSnapshot,
  AudienceSnapshotRecipient,
  IMPORT_STATUSES,
} from './audience.model.js';
import {
  eligibleFilter,
  exclusionReason,
  oid,
  segmentMatchFilter,
  slowQuery,
  timedCount,
} from './audience.query.js';
import { catchUp, syncPhones, textKey } from './audience.sync.js';
import { recountSegment } from './segment.service.js';

const idOf = (value) => (value ? String(value._id ?? value) : null);

async function loadSegments(brand, ids, label) {
  const unique = [...new Set(ids.map(String))];
  if (unique.length > LIMITS.snapshotSegments) {
    throw ApiError.badRequest(`Use at most ${LIMITS.snapshotSegments} segments`, {
      code: 'TOO_MANY_SEGMENTS',
    });
  }
  const segments = await AudienceSegment.find({ _id: { $in: unique } }).lean();
  if (segments.length !== unique.length) throw ApiError.notFound(`A ${label} segment was not found`);
  for (const segment of segments) {
    if (segment.brand !== brand) {
      throw ApiError.badRequest(`“${segment.name}” belongs to another brand`, {
        code: 'SEGMENT_WRONG_BRAND',
      });
    }
    if (segment.status !== SEGMENT_STATUSES.ACTIVE) {
      throw ApiError.badRequest(`“${segment.name}” is archived`, { code: 'SEGMENT_ARCHIVED' });
    }
  }
  return unique.map((id) => segments.find((segment) => String(segment._id) === id));
}

/** Other people's files only for all-scope roles (who is reached is limited to what they see anyway). */
const ownImports = (actor) => (effectiveScope(actor) === SCOPES.ALL ? {} : { createdBy: actor.id });

async function loadImports(actor, brand, ids) {
  const unique = [...new Set(ids.map(String))];
  if (unique.length > LIMITS.snapshotImports) {
    throw ApiError.badRequest(`Use at most ${LIMITS.snapshotImports} imports`, { code: 'TOO_MANY_IMPORTS' });
  }
  const imports = await AudienceImport.find({ _id: { $in: unique }, brand, ...ownImports(actor) }).lean();
  if (imports.length !== unique.length) throw ApiError.notFound('A chosen import was not found');
  for (const item of imports) {
    if (item.status !== IMPORT_STATUSES.COMPLETED) {
      throw ApiError.badRequest(`“${item.fileName}” hasn’t finished importing`, { code: 'IMPORT_NOT_READY' });
    }
    if (item.options?.consent === 'opt_out') {
      throw ApiError.badRequest(`“${item.fileName}” is a do-not-contact list`, { code: 'IMPORT_OPT_OUT' });
    }
  }
  return unique.map((id) => imports.find((item) => String(item._id) === id));
}

const dayStart = (value) => (isDay(value) ? startOfIstDay(value) : new Date(value));
const dayEnd = (value) => (isDay(value) ? endOfIstDay(value) : new Date(value));

/** People whose latest lead matches (city and state compare without case or extra spaces). */
function leadFilter(filters) {
  const query = { lead: { $ne: null } };
  if (filters.city?.trim()) query.cityKey = textKey(filters.city);
  if (filters.state?.trim()) query.stateKey = textKey(filters.state);
  if (filters.status?.length) query.leadStatus = { $in: filters.status };
  if (filters.source?.length) query.leadSource = { $in: filters.source };
  if (filters.assignedTo?.length) query.assignedTo = { $in: filters.assignedTo.map(oid) };
  if (filters.from || filters.to) {
    query.leadCreatedAt = {
      ...(filters.from && { $gte: dayStart(filters.from) }),
      ...(filters.to && { $lte: dayEnd(filters.to) }),
    };
  }
  return query;
}

/** Picked leads -> the people they are, as this person may see them. */
async function pickedLeads(actor, brand, ids) {
  const unique = [...new Set(ids.map(String))];
  if (unique.length > LIMITS.snapshotLeads) {
    throw ApiError.badRequest(`Pick at most ${LIMITS.snapshotLeads} leads`, { code: 'TOO_MANY_LEADS' });
  }
  const leads = await Lead.find(andFilters({ _id: { $in: unique.map(oid) }, brand }, leadScopeFilter(actor)))
    .select('phoneHash')
    .lean();
  const hashes = [...new Set(leads.map((lead) => lead.phoneHash))];
  // A lead added a moment ago may not be in the audience yet.
  if (hashes.length) await syncPhones(hashes);
  const filter = { phoneHash: { $in: hashes } };
  const people = hashes.length
    ? await AudienceContact.countDocuments(andFilters({ brand }, filter, audienceScopeFilter(actor)))
    : 0;
  return {
    filter,
    picked: unique.length,
    duplicates: leads.length - hashes.length,
    notVisible: unique.length - leads.length + (hashes.length - people),
  };
}

/** The filters for a choice of people, fixed at one moment. */
export async function openAudience(actor, body) {
  const { brand, segmentIds = [], excludeSegmentIds = [], leadIds = [], importIds = [] } = body;
  const leadFilters = body.leadFilters ?? null;
  if (!segmentIds.length && !leadFilters && !leadIds.length && !importIds.length) {
    throw ApiError.badRequest('Choose who to include first', { code: 'NO_SEGMENTS' });
  }
  const include = segmentIds.length ? await loadSegments(brand, segmentIds, 'chosen') : [];
  const exclude = excludeSegmentIds.length ? await loadSegments(brand, excludeSegmentIds, 'excluded') : [];
  const imports = importIds.length ? await loadImports(actor, brand, importIds) : [];
  const picked = leadIds.length ? await pickedLeads(actor, brand, leadIds) : null;
  const now = new Date();
  const scope = audienceScopeFilter(actor);
  const segmentFilters = include.map((segment) => segmentMatchFilter(segment, { now }));
  const sources = [
    ...segmentFilters,
    ...(leadFilters ? [leadFilter(leadFilters)] : []),
    ...(picked ? [picked.filter] : []),
    ...imports.map((item) => ({ imports: item._id })),
  ];
  const each = sources.map((source) => andFilters({ brand }, source, scope));
  const union = andFilters({ brand }, scope, { $or: sources });
  const excluded = exclude.length
    ? { $or: exclude.map((segment) => segmentMatchFilter(segment, { now })) }
    : null;
  const candidates = excluded ? andFilters(union, { $nor: [excluded] }) : union;
  return {
    brand,
    include,
    exclude,
    imports,
    leadFilters,
    picked,
    each,
    union,
    excluded,
    candidates,
    columns: [...new Set(imports.flatMap((item) => liveColumns(item)))],
  };
}

/** The kept extra columns of an import (none once their 30 days are over). */
const liveColumns = (item) =>
  item.columnsUntil && new Date(item.columnsUntil) > new Date() ? (item.columns ?? []) : [];

/** Who a choice of people reaches, and who is left out (and why). */
export async function breakdown(filters) {
  const { each, union, excluded, candidates } = filters;
  const [matched, perSegment, excludedBySegment, reasons] = await Promise.all([
    timedCount(union),
    Promise.all(each.map(timedCount)),
    excluded ? timedCount(andFilters(union, excluded)) : 0,
    AudienceContact.aggregate([
      { $match: candidates },
      {
        $group: {
          _id: {
            $switch: {
              branches: [
                { case: { $eq: ['$suppression.active', true] }, then: 'suppressed' },
                { case: { $eq: ['$consent.status', CONSENT_STATUSES.OPTED_OUT] }, then: 'opted_out' },
                { case: { $ne: ['$whatsappCapable', true] }, then: 'not_whatsapp' },
                {
                  case: {
                    $not: [
                      {
                        $and: [
                          { $eq: ['$consent.status', CONSENT_STATUSES.OPTED_IN] },
                          { $in: [{ $ifNull: ['$consent.source', ''] }, [...OPT_IN_SOURCE_KEYS]] },
                        ],
                      },
                    ],
                  },
                  then: 'no_consent',
                },
              ],
              default: 'eligible',
            },
          },
          count: { $sum: 1 },
        },
      },
    ])
      .option({ maxTimeMS: LIMITS.queryTimeMs })
      .catch((error) => {
        throw slowQuery(error);
      }),
  ]);
  const by = Object.fromEntries(reasons.map((row) => [row._id, row.count]));
  return {
    matched,
    duplicates:
      perSegment.reduce((sum, count) => sum + count, 0) - matched + (filters.picked?.duplicates ?? 0),
    notVisible: filters.picked?.notVisible ?? 0,
    perSegment: filters.include.map((segment, index) => ({
      id: idOf(segment),
      name: segment.name,
      contacts: perSegment[index],
    })),
    excludedBySegment,
    optedOut: by.opted_out ?? 0,
    noConsent: by.no_consent ?? 0,
    suppressed: by.suppressed ?? 0,
    notWhatsApp: by.not_whatsapp ?? 0,
    recipients: by.eligible ?? 0,
  };
}

/** Active segments of a brand, for the campaign's audience picker. */
export async function listCampaignSegments(actor, { brand }) {
  const segments = await AudienceSegment.find({ brand, status: SEGMENT_STATUSES.ACTIVE })
    .sort({ nameKey: 1 })
    .limit(LIMITS.segmentsPerBrand)
    .lean();
  return {
    segments: segments.map((segment) => ({
      id: idOf(segment),
      name: segment.name,
      description: segment.description ?? '',
      type: segment.type,
      brand: segment.brand,
      counts: { contacts: segment.counts?.contacts ?? 0, eligible: segment.counts?.eligible ?? 0 },
      calculatedAt: segment.counts?.calculatedAt ?? null,
      updatedAt: segment.updatedAt,
    })),
  };
}

export async function previewAudience(actor, body) {
  const filters = await openAudience(actor, body);
  return { brand: body.brand, counts: await breakdown(filters), columns: filters.columns };
}

/** Finished imports of a brand a campaign can be sent to (never a do-not-contact list). */
export async function listCampaignImports(actor, { brand, limit = 30 }) {
  const imports = await AudienceImport.find({
    brand,
    status: IMPORT_STATUSES.COMPLETED,
    'options.consent': { $ne: 'opt_out' },
    ...ownImports(actor),
  })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();
  return {
    imports: imports.map((item) => ({
      id: idOf(item),
      fileName: item.fileName,
      contacts: item.counts?.imported ?? 0,
      columns: liveColumns(item),
      columnsUntil: liveColumns(item).length ? item.columnsUntil : null,
      importedAt: item.completedAt ?? item.createdAt,
    })),
  };
}

/** Eligible contacts for a choice of people, ordered by id: { recipients, nextCursor }. */
export async function resolveRecipients(actor, body) {
  const filters = await openAudience(actor, body);
  const page = andFilters(
    filters.candidates,
    eligibleFilter(),
    body.after ? { _id: { $gt: oid(body.after) } } : {},
  );
  const limit = body.limit ?? 500;
  const contacts = await AudienceContact.find(page)
    .sort({ _id: 1 })
    .limit(limit + 1)
    .select('lead customer phoneMasked')
    .lean();
  const more = contacts.length > limit;
  const list = more ? contacts.slice(0, limit) : contacts;
  return {
    recipients: list.map((contact) => ({
      contactId: idOf(contact),
      leadId: idOf(contact.lead),
      customerId: idOf(contact.customer),
      phone: contact.phoneMasked,
    })),
    nextCursor: more ? idOf(list.at(-1)) : null,
  };
}

function snapshotDTO(snapshot) {
  return {
    id: idOf(snapshot),
    brand: snapshot.brand,
    campaignRef: snapshot.campaignRef ?? null,
    segments: (snapshot.segments ?? []).map(String),
    excludeSegments: (snapshot.excludeSegments ?? []).map(String),
    imports: (snapshot.imports ?? []).map(String),
    definition: snapshot.definition,
    counts: snapshot.counts,
    createdBy: idOf(snapshot.createdBy),
    createdAt: snapshot.createdAt,
  };
}

/**
 * Fixes a campaign's audience. Dynamic segments are worked out again from data brought up to date
 * with the CRM first, so the snapshot reflects the latest leads, chats and orders.
 */
export async function createSnapshot(actor, body, requestInfo) {
  await catchUp();
  const filters = await openAudience(actor, body);
  const counts = await breakdown(filters);
  // A campaign's own size limit leaves the rest out (counted); ours refuses.
  const max = body.maxRecipients ?? null;
  if (Math.min(counts.recipients, max ?? Infinity) > LIMITS.snapshotRecipients) {
    throw ApiError.badRequest(
      `That is ${counts.recipients} recipients; a campaign can reach at most ${LIMITS.snapshotRecipients}`,
      { code: 'AUDIENCE_TOO_LARGE' },
    );
  }
  const describe = (segment) => ({
    id: idOf(segment),
    name: segment.name,
    type: segment.type,
    conditions: segment.type === SEGMENT_TYPES.DYNAMIC ? segment.conditions : null,
  });
  // The recipients first, in a stable order (by contact id), then the snapshot with the number
  // actually written: nothing about a snapshot changes once it exists.
  const snapshotId = new mongoose.Types.ObjectId();
  let position = 0;
  let batch = [];
  const flush = async () => {
    if (!batch.length) return;
    await AudienceSnapshotRecipient.insertMany(batch, { ordered: false });
    batch = [];
  };
  let snapshot;
  try {
    const cursor = AudienceContact.find(andFilters(filters.candidates, eligibleFilter()))
      .sort({ _id: 1 })
      .select('lead customer phoneHash phoneMasked')
      .limit(max ?? 0)
      .lean()
      .cursor({ batchSize: 1000 });
    for await (const contact of cursor) {
      position += 1;
      batch.push({
        snapshot: snapshotId,
        position,
        contact: contact._id,
        lead: contact.lead ?? null,
        customer: contact.customer ?? null,
        phoneHash: contact.phoneHash,
        phoneMasked: contact.phoneMasked,
      });
      if (batch.length >= 1000) await flush();
    }
    await flush();
    snapshot = await AudienceSnapshot.create({
      _id: snapshotId,
      brand: body.brand,
      segments: filters.include.map((segment) => segment._id),
      excludeSegments: filters.exclude.map((segment) => segment._id),
      imports: filters.imports.map((item) => item._id),
      definition: {
        include: filters.include.map(describe),
        exclude: filters.exclude.map(describe),
        leadFilters: filters.leadFilters,
        pickedLeads: filters.picked?.picked ?? 0,
        imports: filters.imports.map((item) => ({ id: idOf(item), fileName: item.fileName })),
        scope: actor.scope,
      },
      campaignRef: body.campaignRef ?? null,
      counts: {
        ...counts,
        overLimit: Math.max(0, counts.recipients - position),
        recipients: position,
      },
      createdBy: actor.id,
      createdAt: new Date(),
    });
  } catch (error) {
    await AudienceSnapshotRecipient.deleteMany({ snapshot: snapshotId });
    throw error;
  }

  for (const segment of filters.include) await recountSegment(segment).catch(() => {});
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.AUDIENCE_SNAPSHOT_CREATE,
    target: { type: 'audience_snapshot', id: snapshot._id },
    changes: {
      brand: body.brand,
      segments: filters.include.map((segment) => segment.name),
      excluded: filters.exclude.map((segment) => segment.name),
      imports: filters.imports.map((item) => item.fileName),
      recipients: position,
      campaignRef: body.campaignRef ?? null,
    },
    requestInfo,
  });
  return getSnapshot(actor, snapshot._id, { counts });
}

async function findSnapshot(id) {
  const snapshot = await AudienceSnapshot.findById(id).lean();
  if (!snapshot) throw ApiError.notFound('Campaign audience not found');
  return snapshot;
}

/** A snapshot for a person: their own, or any when they see the whole audience. Else 404. */
async function snapshotFor(actor, id) {
  const snapshot = await findSnapshot(id);
  if (String(snapshot.createdBy) !== String(actor.id) && !seesWholeAudience(actor)) {
    throw ApiError.notFound('Campaign audience not found');
  }
  return snapshot;
}

/**
 * A draft campaign was submitted again or thrown away: the list of people it had fixed is not
 * needed any more (what was chosen and the counts stay). Never for a launched campaign.
 */
export async function forgetSnapshotRecipients(id) {
  if (id) await AudienceSnapshotRecipient.deleteMany({ snapshot: id });
}

export async function getSnapshot(actor, id, { counts } = {}) {
  const snapshot = await snapshotFor(actor, id);
  return { snapshot: { ...snapshotDTO(snapshot), perSegment: counts?.perSegment ?? undefined } };
}

/** A page of a snapshot's recipients, by position. */
export async function snapshotRecipients(actor, id, { after = 0, limit = 500 }) {
  const snapshot = await snapshotFor(actor, id);
  const recipients = await AudienceSnapshotRecipient.find({
    snapshot: snapshot._id,
    position: { $gt: after },
  })
    .sort({ position: 1 })
    .limit(limit + 1)
    .lean();
  const more = recipients.length > limit;
  const list = more ? recipients.slice(0, limit) : recipients;
  return {
    recipients: list.map((recipient) => ({
      recipientId: idOf(recipient),
      position: recipient.position,
      contactId: idOf(recipient.contact),
      leadId: idOf(recipient.lead),
      customerId: idOf(recipient.customer),
      phone: recipient.phoneMasked,
    })),
    nextCursor: more ? list.at(-1).position : null,
  };
}

/** Recipients with their eligibility as of now: who would be skipped if the campaign sent today. */
export async function recheckSnapshot(actor, id, { after = 0, limit = 500 }) {
  const snapshot = await snapshotFor(actor, id);
  const page = await AudienceSnapshotRecipient.find({ snapshot: snapshot._id, position: { $gt: after } })
    .sort({ position: 1 })
    .limit(limit + 1)
    .lean();
  const more = page.length > limit;
  const list = more ? page.slice(0, limit) : page;
  const contacts = await AudienceContact.find({ _id: { $in: list.map((recipient) => recipient.contact) } })
    .select('whatsappCapable consent suppression')
    .lean();
  const byId = new Map(contacts.map((contact) => [String(contact._id), contact]));
  const summary = { sendable: 0, skipped: 0, reasons: {} };
  const recipients = list.map((recipient) => {
    const contact = byId.get(String(recipient.contact));
    const reason = contact ? exclusionReason(contact) : 'removed';
    if (reason) {
      summary.skipped += 1;
      summary.reasons[reason] = (summary.reasons[reason] ?? 0) + 1;
    } else summary.sendable += 1;
    return {
      recipientId: idOf(recipient),
      position: recipient.position,
      contactId: idOf(recipient.contact),
      leadId: idOf(recipient.lead),
      sendable: !reason,
      reason,
    };
  });
  return { recipients, summary, nextCursor: more ? list.at(-1).position : null };
}

/** Whole-snapshot version of recheckSnapshot's summary (how many would be sent now). */
export async function recheckSummary(actor, id) {
  const snapshot = await snapshotFor(actor, id);
  const rows = await AudienceSnapshotRecipient.aggregate([
    { $match: { snapshot: snapshot._id } },
    {
      $lookup: { from: AudienceContact.collection.name, localField: 'contact', foreignField: '_id', as: 'c' },
    },
    { $unwind: { path: '$c', preserveNullAndEmptyArrays: true } },
    {
      $group: {
        _id: {
          $switch: {
            branches: [
              { case: { $eq: [{ $type: '$c' }, 'missing'] }, then: 'removed' },
              { case: { $eq: ['$c.suppression.active', true] }, then: 'suppressed' },
              { case: { $eq: ['$c.consent.status', CONSENT_STATUSES.OPTED_OUT] }, then: 'opted_out' },
              { case: { $ne: ['$c.whatsappCapable', true] }, then: 'not_whatsapp' },
              {
                case: {
                  $not: [
                    {
                      $and: [
                        { $eq: ['$c.consent.status', CONSENT_STATUSES.OPTED_IN] },
                        { $in: [{ $ifNull: ['$c.consent.source', ''] }, [...OPT_IN_SOURCE_KEYS]] },
                      ],
                    },
                  ],
                },
                then: 'no_consent',
              },
            ],
            default: 'sendable',
          },
        },
        count: { $sum: 1 },
      },
    },
  ]).option({ maxTimeMS: 30_000 });
  const by = Object.fromEntries(rows.map((row) => [row._id, row.count]));
  const { sendable = 0, ...reasons } = by;
  return { snapshotId: idOf(snapshot), recipients: snapshot.counts.recipients, sendable, skipped: reasons };
}

// ---- Server-side only (never exposed over HTTP) ---------------------------------------------------

const PERSON_FIELDS =
  'brand phoneHash phoneMasked lead customer name city state interest assignedTo consent.source';

/** Contacts -> what a campaign personalises with. `cache` keeps the executives' names. */
async function toPeople(contacts, importIds, cache) {
  const missing = [
    ...new Set(contacts.map((contact) => idOf(contact.assignedTo)).filter((id) => id && !cache.has(id))),
  ];
  if (missing.length) {
    const users = await User.find({ _id: { $in: missing } })
      .select('name')
      .lean();
    for (const id of missing) cache.set(id, '');
    for (const user of users) cache.set(String(user._id), user.name);
  }
  const columns = new Map();
  if (importIds.length) {
    const rows = await AudienceImportRow.find({
      import: { $in: importIds },
      contact: { $in: contacts.map((contact) => contact._id) },
      outcome: 'imported',
      columnsEnc: { $ne: null },
    })
      .select('contact columnsEnc')
      .sort({ _id: 1 })
      .lean();
    for (const row of rows) {
      const key = String(row.contact);
      try {
        columns.set(key, { ...columns.get(key), ...JSON.parse(decryptField(row.columnsEnc)) });
      } catch {
        // Unreadable: as if the file had no value for them.
      }
    }
  }
  return contacts.map((contact) => ({
    contactId: idOf(contact),
    brand: contact.brand,
    phoneHash: contact.phoneHash,
    phoneMasked: contact.phoneMasked,
    leadId: idOf(contact.lead),
    customerId: idOf(contact.customer),
    consent: contact.consent?.source ?? 'opted_in',
    attributes: {
      name: contact.name ?? '',
      firstName: (contact.name ?? '').trim().split(/\s+/)[0] ?? '',
      city: contact.city ?? '',
      state: contact.state ?? '',
      product: contact.interest ?? '',
      executive: contact.assignedTo ? (cache.get(idOf(contact.assignedTo)) ?? '') : '',
    },
    columns: columns.get(idOf(contact)) ?? {},
  }));
}

/** Everyone eligible for an opened audience, in batches of people (see toPeople), by contact id. */
export async function* eligiblePeople(filters, { batchSize = 1000, limit = Infinity } = {}) {
  const cache = new Map();
  const importIds = filters.imports.map((item) => item._id);
  let after = null;
  let left = limit;
  while (left > 0) {
    const contacts = await AudienceContact.find(
      andFilters(filters.candidates, eligibleFilter(), after ? { _id: { $gt: after } } : {}),
    )
      .sort({ _id: 1 })
      .limit(Math.min(batchSize, left))
      .select(PERSON_FIELDS)
      .lean();
    if (!contacts.length) return;
    after = contacts.at(-1)._id;
    left -= contacts.length;
    yield toPeople(contacts, importIds, cache);
  }
}

/** Everyone in a snapshot, in batches of people, with their details as they are now. */
export async function* snapshotPeople(snapshotId, { batchSize = 1000 } = {}) {
  const snapshot = await findSnapshot(snapshotId);
  const cache = new Map();
  let position = 0;
  for (;;) {
    const recipients = await AudienceSnapshotRecipient.find({
      snapshot: snapshot._id,
      position: { $gt: position },
    })
      .sort({ position: 1 })
      .limit(batchSize)
      .lean();
    if (!recipients.length) return;
    position = recipients.at(-1).position;
    const contacts = await AudienceContact.find({ _id: { $in: recipients.map((item) => item.contact) } })
      .sort({ _id: 1 })
      .select(PERSON_FIELDS)
      .lean();
    yield toPeople(contacts, snapshot.imports ?? [], cache);
  }
}

/** The numbers to send to for these contacts: Map<contactId, E.164>. */
export async function phonesForContacts(contactIds) {
  const contacts = await AudienceContact.find({ _id: { $in: contactIds } })
    .select('phoneHash phoneEnc lead customer conversation')
    .lean();
  return phonesFor(contacts);
}

/** The full number to send to, from wherever the CRM keeps it (lead, customer, chat, the contact). */
export async function phonesFor(contacts) {
  const leadIds = contacts.map((contact) => contact.lead).filter(Boolean);
  const customerIds = contacts.map((contact) => contact.customer).filter(Boolean);
  const chatIds = contacts.map((contact) => contact.conversation).filter(Boolean);
  const [leads, customers, chats] = await Promise.all([
    leadIds.length
      ? Lead.find({ _id: { $in: leadIds } })
          .select('phoneEnc phoneHash')
          .lean()
      : [],
    customerIds.length
      ? Customer.find({ _id: { $in: customerIds } })
          .select('phoneEnc phoneHash')
          .lean()
      : [],
    chatIds.length
      ? WhatsAppConversation.find({ _id: { $in: chatIds } })
          .select('phoneEnc phoneHash')
          .lean()
      : [],
  ]);
  const byId = new Map([...leads, ...customers, ...chats].map((doc) => [String(doc._id), doc]));
  const phones = new Map();
  for (const contact of contacts) {
    const source = [contact.lead, contact.customer, contact.conversation]
      .map((id) => (id ? byId.get(String(id)) : null))
      // Only a record that still has this contact's number (a lead's number can be edited).
      .find((doc) => doc?.phoneEnc && doc.phoneHash === contact.phoneHash);
    const stored = source?.phoneEnc ?? contact.phoneEnc;
    if (!stored) continue;
    try {
      phones.set(String(contact._id), decryptField(stored));
    } catch {
      // Unreadable: skipped (counted as not sendable).
    }
  }
  return phones;
}

/**
 * For the campaign sender, in this process: the recipients that may still be messaged, in order,
 * re-checked batch by batch. Yields { recipientId, position, contactId, leadId, customerId, brand,
 * phone } where phone is E.164. Never send it to a browser or log it.
 */
export async function* sendableRecipients(snapshotId, { batchSize = 200, after = 0 } = {}) {
  const snapshot = await findSnapshot(snapshotId);
  let position = after;
  for (;;) {
    const recipients = await AudienceSnapshotRecipient.find({
      snapshot: snapshot._id,
      position: { $gt: position },
    })
      .sort({ position: 1 })
      .limit(batchSize)
      .lean();
    if (!recipients.length) return;
    position = recipients.at(-1).position;
    const contacts = await AudienceContact.find({
      _id: { $in: recipients.map((recipient) => recipient.contact) },
    })
      .select('brand phoneHash phoneEnc lead customer conversation whatsappCapable consent suppression')
      .lean();
    const byId = new Map(contacts.map((contact) => [String(contact._id), contact]));
    const sendable = contacts.filter(
      (contact) => contact.brand === snapshot.brand && !exclusionReason(contact),
    );
    const phones = await phonesFor(sendable);
    for (const recipient of recipients) {
      const contact = byId.get(String(recipient.contact));
      const phone = contact ? phones.get(String(contact._id)) : null;
      if (!contact || exclusionReason(contact) || !phone) continue;
      yield {
        recipientId: idOf(recipient),
        position: recipient.position,
        contactId: idOf(contact),
        leadId: idOf(contact.lead),
        customerId: idOf(contact.customer),
        brand: snapshot.brand,
        phone,
      };
    }
  }
}

/**
 * The last check before one message goes out: { sendable, reason }. With `phoneHash` and `brand`,
 * the contact must still be that number of that brand.
 */
export async function checkSendable(contactId, { phoneHash, brand } = {}) {
  const contact = await AudienceContact.findById(contactId)
    .select('brand phoneHash whatsappCapable consent suppression')
    .lean();
  if (!contact || (phoneHash && contact.phoneHash !== phoneHash) || (brand && contact.brand !== brand)) {
    return { sendable: false, reason: 'removed' };
  }
  const reason = exclusionReason(contact);
  return { sendable: !reason, reason };
}
