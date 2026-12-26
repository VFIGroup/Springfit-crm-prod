/**
 * The audience side of WhatsApp Campaigns: everything the Campaigns module needs to pick who a
 * campaign goes to, without sending anything itself. Contract: docs/whatsapp-audience.md
 * ("Campaigns integration").
 *
 *   previewAudience     counts for a choice of segments: matched, duplicates across segments,
 *                       excluded (by segment, opted out, no consent, do-not-contact, not WhatsApp)
 *   resolveRecipients   the eligible contacts, page by page (ids and masked numbers only)
 *   createSnapshot      fixes the audience: brings the audience up to date with the CRM, works out
 *                       every dynamic segment again, de-duplicates, and stores the recipients
 *                       (immutable). Requires whatsapp.manage.
 *   recheckSnapshot     the recipients' eligibility now (consent and do-not-contact may change after
 *                       the snapshot), for the campaign screen
 *   sendableRecipients  server-side only: an async generator for the sender, re-checking consent and
 *                       do-not-contact per batch, yielding the phone number to send to
 *   checkSendable       server-side only: the last check right before one message goes out
 *
 * Phone numbers never leave the server through these: APIs carry contact, lead and customer ids
 * and masked numbers. Everything is limited to the caller's scope and to one brand.
 */
import mongoose from 'mongoose';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { Customer } from '#modules/customer/customer.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import { WhatsAppConversation } from '#modules/whatsapp/whatsapp.model.js';
import { ApiError } from '#utils/api-error.js';
import { decryptField } from '#utils/field-encryption.js';
import { andFilters, audienceScopeFilter } from './audience.access.js';
import {
  AUDIENCE_LIMITS as LIMITS,
  CONSENT_STATUSES,
  SEGMENT_STATUSES,
  SEGMENT_TYPES,
} from './audience.constants.js';
import {
  AudienceContact,
  AudienceSegment,
  AudienceSnapshot,
  AudienceSnapshotRecipient,
} from './audience.model.js';
import {
  eligibleFilter,
  exclusionReason,
  oid,
  segmentMatchFilter,
  slowQuery,
  timedCount,
} from './audience.query.js';
import { catchUp } from './audience.sync.js';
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

/** The filters for a choice of segments, fixed at one moment. */
async function audienceFilters(actor, { brand, segmentIds, excludeSegmentIds = [] }) {
  if (!segmentIds?.length) throw ApiError.badRequest('Pick at least one segment', { code: 'NO_SEGMENTS' });
  const include = await loadSegments(brand, segmentIds, 'chosen');
  const exclude = excludeSegmentIds.length ? await loadSegments(brand, excludeSegmentIds, 'excluded') : [];
  const now = new Date();
  const scope = audienceScopeFilter(actor);
  const each = include.map((segment) => andFilters(segmentMatchFilter(segment, { now }), scope));
  const union = andFilters({ brand }, scope, {
    $or: include.map((segment) => segmentMatchFilter(segment, { now })),
  });
  const excluded = exclude.length
    ? { $or: exclude.map((segment) => segmentMatchFilter(segment, { now })) }
    : null;
  const candidates = excluded ? andFilters(union, { $nor: [excluded] }) : union;
  return { include, exclude, each, union, excluded, candidates };
}

/** Who a choice of segments reaches, and who is left out (and why). */
async function breakdown(filters) {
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
                { case: { $ne: ['$consent.status', CONSENT_STATUSES.OPTED_IN] }, then: 'no_consent' },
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
    duplicates: perSegment.reduce((sum, count) => sum + count, 0) - matched,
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
  const filters = await audienceFilters(actor, body);
  return { brand: body.brand, counts: await breakdown(filters) };
}

/** Eligible contacts for a choice of segments, ordered by id: { recipients, nextCursor }. */
export async function resolveRecipients(actor, body) {
  const filters = await audienceFilters(actor, body);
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
  const filters = await audienceFilters(actor, body);
  const counts = await breakdown(filters);
  if (counts.recipients > LIMITS.snapshotRecipients) {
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
      definition: {
        include: filters.include.map(describe),
        exclude: filters.exclude.map(describe),
        scope: actor.scope,
      },
      campaignRef: body.campaignRef ?? null,
      counts: { ...counts, recipients: position },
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

export async function getSnapshot(actor, id, { counts } = {}) {
  const snapshot = await findSnapshot(id);
  return { snapshot: { ...snapshotDTO(snapshot), perSegment: counts?.perSegment ?? undefined } };
}

/** A page of a snapshot's recipients, by position. */
export async function snapshotRecipients(actor, id, { after = 0, limit = 500 }) {
  const snapshot = await findSnapshot(id);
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
  const snapshot = await findSnapshot(id);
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
  const snapshot = await findSnapshot(id);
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
              { case: { $ne: ['$c.consent.status', CONSENT_STATUSES.OPTED_IN] }, then: 'no_consent' },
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

/** The last check before one message goes out: { sendable, reason }. */
export async function checkSendable(contactId) {
  const contact = await AudienceContact.findById(contactId)
    .select('whatsappCapable consent suppression')
    .lean();
  if (!contact) return { sendable: false, reason: 'removed' };
  const reason = exclusionReason(contact);
  return { sendable: !reason, reason };
}
