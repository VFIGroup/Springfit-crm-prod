/**
 * "Same person" on a lead: the person's other leads (any brand, by phone or email), and merging two
 * open leads of the same brand into one. See docs/leads.md ("Duplicates").
 *
 * Merging keeps the lead it is done from and folds the other one into it:
 * - everything that pointed to the other lead (timeline, calls, WhatsApp chat, tickets, customers,
 *   notifications) now points to the kept one, with a "Merged" entry on its timeline;
 * - the other phone number is kept as one of the person's numbers, so its next enquiry finds this
 *   lead; enquiries and webhook ids are added up, missing details filled in;
 * - the kept lead's owner and status stay; the other lead's pending transfer requests are cancelled;
 * - the other lead is then deleted. Both must be open, of the same brand, and in the person's reach.
 */
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { AiCall } from '#modules/ai-call/ai-call.model.js';
import { Customer } from '#modules/customer/customer.model.js';
import { DistributionEvent } from '#modules/distribution/distribution-event.model.js';
import { IvrCall } from '#modules/ivr/ivr-call.model.js';
import { OutboundCall } from '#modules/ivr/outbound-call.model.js';
import { Notification } from '#modules/notification/notification.model.js';
import { Ticket } from '#modules/service/ticket.model.js';
import { WhatsAppAiRun } from '#modules/whatsapp/ai/ai.model.js';
import { WhatsAppConversation } from '#modules/whatsapp/whatsapp.model.js';
import { ApiError } from '#utils/api-error.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from './lead-activity.model.js';
import { leadAccessFilter } from './lead.access.js';
import { Lead } from './lead.model.js';
import { TRANSFER_CANCEL_REASONS } from './lead-transfer.model.js';
import { LeadTransfer } from './lead-transfer.model.js';
import { cancelPendingTransfers } from './lead-transfer.service.js';

const SAME_PERSON_LIMIT = 12;
const idOf = (value) => (value ? String(value._id ?? value) : null);

/** Conditions that find the person's other leads: their numbers, their email, a marked duplicate. */
function samePersonConditions(lead) {
  const hashes = [lead.phoneHash, ...(lead.altPhones ?? []).map((phone) => phone.hash)];
  const conditions = [
    { phoneHash: { $in: hashes } },
    { 'altPhones.hash': { $in: hashes } },
    { duplicateOf: lead._id },
  ];
  if (lead.emailHash) conditions.push({ emailHash: lead.emailHash });
  if (lead.duplicateOf) conditions.push({ _id: lead.duplicateOf });
  return conditions;
}

/**
 * The person's other leads, newest first, for the lead's drawer. Leads the viewer can't open still
 * show brand, status and owner (no contact details), so the two people calling know of each other.
 */
export async function samePersonLeads(actor, lead) {
  const others = await Lead.find({ _id: { $ne: lead._id }, $or: samePersonConditions(lead) })
    .sort({ receivedAt: -1 })
    .limit(SAME_PERSON_LIMIT)
    .select(
      'name brand status isOpen source receivedAt closedAt assignedTo phoneHash altPhones emailHash isHistory',
    )
    .populate('assignedTo', 'name')
    .lean();
  if (others.length === 0) return [];
  const reachable = new Set(
    (
      await Lead.find({
        $and: [{ _id: { $in: others.map((other) => other._id) } }, leadAccessFilter(actor)],
      }).distinct('_id')
    ).map(String),
  );
  const canMerge = actor.permissions.has('lead.update');
  const myHashes = new Set([lead.phoneHash, ...(lead.altPhones ?? []).map((phone) => phone.hash)]);
  return others.map((other) => {
    const samePhone =
      myHashes.has(other.phoneHash) || (other.altPhones ?? []).some((phone) => myHashes.has(phone.hash));
    const canOpen = reachable.has(String(other._id));
    return {
      id: String(other._id),
      name: other.name,
      brand: other.brand,
      status: other.status,
      isOpen: other.isOpen,
      isHistory: other.isHistory === true,
      source: other.source,
      receivedAt: other.receivedAt,
      closedAt: other.closedAt ?? null,
      owner: other.assignedTo ? { id: idOf(other.assignedTo), name: other.assignedTo.name } : null,
      match: samePhone ? 'phone' : 'email',
      canOpen,
      canMerge: canMerge && canOpen && lead.isOpen && other.isOpen && other.brand === lead.brand,
    };
  });
}

/** Folds lead `otherId` into lead `keepId`. Returns the kept lead's id. */
export async function mergeLeads(actor, keepId, otherId, requestInfo) {
  if (String(keepId) === String(otherId))
    throw ApiError.badRequest('Pick another lead to merge.', { code: 'MERGE_SAME' });
  const [keep, other] = await Promise.all(
    [keepId, otherId].map((id) => Lead.findOne({ $and: [{ _id: id }, leadAccessFilter(actor)] }).lean()),
  );
  if (!keep || !other) throw ApiError.notFound('Lead not found');
  if (keep.brand !== other.brand) {
    throw ApiError.badRequest('Only leads of the same brand can be merged.', { code: 'MERGE_BRAND' });
  }
  if (!keep.isOpen || !other.isOpen) {
    throw ApiError.badRequest('Both leads must be open to merge them.', { code: 'MERGE_CLOSED' });
  }

  // 1. Requests to hand over the other lead end; everything else that points to it moves over.
  await cancelPendingTransfers([other._id], TRANSFER_CANCEL_REASONS.LEAD_CHANGED, actor.id);
  const move = { $set: { lead: keep._id } };
  await Promise.all([
    LeadActivity.updateMany({ lead: other._id }, move),
    LeadTransfer.updateMany({ lead: other._id }, move),
    IvrCall.updateMany({ lead: other._id }, move),
    OutboundCall.updateMany({ lead: other._id }, move),
    AiCall.updateMany({ lead: other._id }, move),
    WhatsAppConversation.updateMany({ lead: other._id }, move),
    Ticket.updateMany({ lead: other._id }, move),
    Customer.updateMany({ lead: other._id }, move),
    WhatsAppAiRun.updateMany({ lead: other._id }, move),
    Notification.updateMany({ lead: other._id }, move),
    DistributionEvent.updateMany({ lead: other._id }, move),
    Lead.updateMany({ previousLead: other._id }, { $set: { previousLead: keep._id } }),
    Lead.updateMany({ duplicateOf: other._id, _id: { $ne: keep._id } }, { $set: { duplicateOf: keep._id } }),
  ]);

  // 2. The other lead goes (its webhook ids are unique, so it must go before they move over).
  await Lead.deleteOne({ _id: other._id });

  // 3. The kept lead takes the other one's number, enquiries and anything it was missing.
  const keepHashes = new Set([keep.phoneHash, ...(keep.altPhones ?? []).map((phone) => phone.hash)]);
  const phones = [
    { enc: other.phoneEnc, hash: other.phoneHash, masked: other.phoneMasked },
    ...(other.altPhones ?? []),
  ].filter((phone) => !keepHashes.has(phone.hash));
  const later = (a, b) => (a && b ? (new Date(a) > new Date(b) ? a : b) : (a ?? b ?? null));
  const set = {
    lastEnquiryAt: later(keep.lastEnquiryAt, other.lastEnquiryAt),
    whatsappAt: later(keep.whatsappAt, other.whatsappAt),
    lastActivityAt: new Date(),
    duplicateOf: idOf(keep.duplicateOf) === idOf(other._id) ? null : (keep.duplicateOf ?? null),
  };
  for (const field of ['interest', 'city', 'pincode'])
    if (!keep[field] && other[field]) set[field] = other[field];
  if (!keep.emailEnc && other.emailEnc) {
    Object.assign(set, {
      emailEnc: other.emailEnc,
      emailHash: other.emailHash,
      emailMasked: other.emailMasked,
    });
  }
  if (later(keep.lastIvrCall?.at, other.lastIvrCall?.at) === other.lastIvrCall?.at && other.lastIvrCall?.at) {
    set.lastIvrCall = other.lastIvrCall;
  }
  const update = {
    $set: set,
    $inc: {
      enquiryCount: other.enquiryCount ?? 1,
      ivrCallCount: other.ivrCallCount ?? 0,
      whatsappUnread: other.whatsappUnread ?? 0,
    },
  };
  const push = {};
  if (other.sourceRefs?.length) push.sourceRefs = { $each: other.sourceRefs };
  if (phones.length) push.altPhones = { $each: phones };
  if (Object.keys(push).length) update.$push = push;
  await Lead.updateOne({ _id: keep._id }, update);

  await LeadActivity.create({
    lead: keep._id,
    type: LEAD_ACTIVITY_TYPES.MERGED,
    actor: actor.id,
    data: {
      other: {
        name: other.name,
        source: other.source,
        status: other.status,
        receivedAt: other.receivedAt,
        enquiryCount: other.enquiryCount ?? 1,
      },
    },
  });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.LEAD_MERGE,
    target: { type: 'lead', id: keep._id },
    changes: { mergedLead: { from: String(other._id), to: String(keep._id) } },
    requestInfo,
  });
  return String(keep._id);
}
