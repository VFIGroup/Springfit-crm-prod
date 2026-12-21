/**
 * The single way leads enter the system. "Add lead" uses it today; every integration
 * (Meta, Google Ads, IVR, website) will map its payload and call ingestLead() too, so
 * normalization, encryption, duplicate handling and routing are identical for all sources.
 *
 * Outcomes:
 *   created            a new lead
 *   merged             the person already has an open lead for this brand: the enquiry was
 *                      added to that lead's timeline and its owner kept (and told; see lead-owner.js)
 *
 * A known person is matched by phone number (or a number merged into their lead). A new lead from a
 * returning customer (earlier lead closed) goes to that lead's owner; one with the email of an open
 * lead goes to that lead's owner and is marked a possible duplicate (lead-owner.js).
 *   duplicate_ignored  this exact enquiry (same source + source id) was already received
 *
 * History imports (`history: true`, older leads fetched once from a source) create History leads,
 * which stay out of the working views. A live enquiry from someone with a History lead brings
 * that lead back as if it had just arrived.
 */
import { LEAD_SOURCES, LEAD_STATUSES, LEAD_TYPES, isOnIvrDesk, leadTypeFor } from '#constants/leads.js';
import { isIvrDeskMember, ivrDeskId } from '#modules/ivr/ivr-desk.js';
import { ApiError } from '#utils/api-error.js';
import { emailHashFor, nameKeysFor, phoneHashFor } from '#utils/contact.js';
import { encryptField } from '#utils/field-encryption.js';
import { maskEmail } from '#utils/mask.js';
import { maskE164, normalizePhone } from '#utils/phone.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from './lead-activity.model.js';
import {
  OWNER_VIA,
  afterRepeatEnquiry,
  assignedToKnownOwner,
  noticePossibleDuplicate,
  noticeReturning,
  ownerWhoCanTakeBack,
  samePerson,
} from './lead-owner.js';
import { Lead } from './lead.model.js';
import { leadIntakeInput } from './lead.validation.js';
import { onLeadReceived } from '#modules/distribution/distribution.service.js';

export const INTAKE_OUTCOMES = Object.freeze({
  CREATED: 'created',
  MERGED: 'merged',
  DUPLICATE_IGNORED: 'duplicate_ignored',
});

const DUPLICATE_KEY = 11000;

const WAITING_STATUSES = new Set([LEAD_STATUSES.FOLLOW_UP, LEAD_STATUSES.FUTURE]);

// Shared with customers (utils/contact.js); still exported here for existing callers.
export { nameKeysFor, phoneHashFor };

function invalid(field, message) {
  return ApiError.badRequest('Validation failed', {
    code: 'VALIDATION_ERROR',
    details: [{ field, message }],
  });
}

/** Timeline summary of an enquiry. No contact details. */
function enquiryData(input) {
  const data = { source: input.source };
  if (input.campaign?.name) data.campaignName = input.campaign.name;
  if (input.campaign?.formName) data.formName = input.campaign.formName;
  if (input.interest) data.interest = input.interest;
  return data;
}

/**
 * Merge a repeat enquiry into an open lead. Returns null if this exact enquiry was already merged.
 *
 * An older enquiry (history import) never makes the lead look more recent. A live enquiry
 * into a History lead brings it back: out of History, received now, so it is worked like a new lead.
 */
async function mergeIntoOpenLead(existing, input, refKey, actor, { history }) {
  const now = new Date();
  const set = { lastActivityAt: now };
  if (existing.isHistory && !history) {
    set.isHistory = false;
    set.receivedAt = input.receivedAt;
  }
  // Fill in details the first enquiry didn't have; never overwrite what's there.
  if (!existing.interest && input.interest) set.interest = input.interest;
  if (!existing.city && input.city) set.city = input.city;
  if (!existing.pincode && input.pincode) set.pincode = input.pincode;
  if (!existing.emailEnc && input.email) {
    set.emailEnc = encryptField(input.email);
    set.emailHash = emailHashFor(input.email);
    set.emailMasked = maskEmail(input.email);
  }
  // A hotel enquiry makes it a Hotel lead (never the other way round). Still waiting, it then goes to
  // the brand's Hotel team; already with someone, it stays with them.
  if (existing.leadType !== LEAD_TYPES.HOTEL && leadTypeFor(input) === LEAD_TYPES.HOTEL) {
    set.leadType = LEAD_TYPES.HOTEL;
  }

  // A lead waiting for a callback (Follow up / Future) whose person enquires again moves to
  // Re-enquired, so it's picked up now instead of on the callback date. History imports don't count.
  const wakesUp = !history && WAITING_STATUSES.has(existing.status);
  if (wakesUp) {
    set.status = LEAD_STATUSES.RE_ENQUIRED;
    set.statusChangedAt = now;
    set.nextFollowUpAt = null;
  }

  const update = { $inc: { enquiryCount: 1 }, $set: set, $max: { lastEnquiryAt: input.receivedAt } };
  if (refKey) update.$push = { sourceRefs: refKey };

  // The refKey condition makes a retried webhook a no-op instead of a second merge.
  const filter = refKey ? { _id: existing._id, sourceRefs: { $ne: refKey } } : { _id: existing._id };
  const lead = await Lead.findOneAndUpdate(filter, update, { returnDocument: 'after' });
  if (!lead) return null;

  const activities = [
    {
      lead: lead._id,
      type: LEAD_ACTIVITY_TYPES.RE_ENQUIRED,
      actor: actor?.id ?? null,
      data: enquiryData(input),
      // The timeline shows when the person enquired, not when we processed it.
      createdAt: input.receivedAt,
    },
  ];
  if (wakesUp) {
    activities.push({
      lead: lead._id,
      type: LEAD_ACTIVITY_TYPES.STATUS_CHANGED,
      actor: null,
      data: { from: existing.status, to: LEAD_STATUSES.RE_ENQUIRED },
      createdAt: now,
    });
  }
  if (input.note) {
    activities.push({
      lead: lead._id,
      type: LEAD_ACTIVITY_TYPES.NOTE,
      actor: actor?.id ?? null,
      data: { text: input.note },
    });
  }
  await LeadActivity.insertMany(activities);
  return lead;
}

/**
 * @param {object} rawInput  See leadIntakeInput in lead.validation.js
 * @param {object} context
 * @param {object|null} context.actor      req.user for manual leads, null for integrations
 * @param {object} [context.placement]     { assignedTo, team, region } for the new lead (default: central queue)
 * @param {boolean} [context.history]      an older enquiry being imported: create a History lead
 *
 * Unassigned live leads are shared out by automatic distribution (distribution.service.js), which
 * decides when (office hours) and to whom; intake only tells it a lead arrived.
 * @returns {Promise<{ lead: object, outcome: string }>}
 */
export async function ingestLead(rawInput, { actor = null, placement, history = false } = {}) {
  const parsed = leadIntakeInput.safeParse(rawInput);
  if (!parsed.success) {
    throw ApiError.badRequest('Validation failed', {
      code: 'VALIDATION_ERROR',
      details: parsed.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
    });
  }
  const input = { ...parsed.data, receivedAt: parsed.data.receivedAt ?? new Date() };

  const phone = normalizePhone(input.phone);
  if (!phone) throw invalid('phone', 'Please provide a valid phone number');
  const phoneHash = phoneHashFor(phone);
  const refKey = input.sourceRef ? `${input.source}:${input.sourceRef}` : null;

  // 1. Exact same enquiry seen before (e.g. a webhook delivered twice).
  if (refKey) {
    const seen = await Lead.findOne({ sourceRefs: refKey });
    if (seen) return { lead: seen, outcome: INTAKE_OUTCOMES.DUPLICATE_IGNORED };
  }

  // Two attempts: if a parallel request creates the same open lead between our lookup and
  // insert, the unique index rejects ours and the second pass merges into theirs.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    // 2. Same person, same brand, lead still open: merge.
    const open = await Lead.findOne({ ...samePerson(phoneHash), brand: input.brand, isOpen: true });
    if (open) {
      const merged = await mergeIntoOpenLead(open, input, refKey, actor, { history });
      if (merged) {
        // The owner hears about it (or, if they have left, the lead goes back to the queue).
        if (!history) await afterRepeatEnquiry(merged, input);
        // IVR desk leads are shared out by the desk (ivr.service.js), not by distribution.
        if (!history && !isOnIvrDesk(merged)) onLeadReceived(merged, { reEnquiry: true });
        return { lead: merged, outcome: INTAKE_OUTCOMES.MERGED };
      }
      return { lead: open, outcome: INTAKE_OUTCOMES.DUPLICATE_IGNORED };
    }

    // 3. New lead (linked to the most recent closed one for this person, if any).
    const previous = await Lead.findOne({ ...samePerson(phoneHash), brand: input.brand, isOpen: false })
      .sort({ receivedAt: -1 })
      .select('_id assignedTo status closedAt');
    // Another number with the email of an open lead: probably the same person.
    const emailHash = input.email ? emailHashFor(input.email) : null;
    const sameEmail =
      !previous && emailHash
        ? await Lead.findOne({ emailHash, brand: input.brand, isOpen: true }).select('_id name assignedTo')
        : null;
    const now = new Date();

    // A known person goes to the person who dealt with them, unless whoever added the lead by hand
    // put it somewhere (themselves, their team or region; the central queue doesn't count).
    const placedByHand = Boolean(placement?.assignedTo || placement?.team || placement?.region);
    const known = !history && !placedByHand ? (previous ?? sameEmail) : null;
    const owner = known ? await ownerWhoCanTakeBack(known.assignedTo, input.brand) : null;

    // Every IVR lead belongs to the IVR desk: it waits there for the desk's rotation (or stays
    // with the desk member who added it by hand), unless it goes straight to a known owner.
    const desk = input.source === LEAD_SOURCES.IVR && !owner;
    const where = owner
      ? { assignedTo: owner._id, team: owner.team ?? null, region: owner.region ?? null }
      : desk
        ? {
            assignedTo: actor && (await isIvrDeskMember(actor)) ? actor.id : null,
            team: await ivrDeskId(),
            region: null,
          }
        : (placement ?? { assignedTo: null, team: null, region: null });
    // An IVR call from a known person skips the desk: it is handed to their owner at once.
    const skipsDesk = owner && input.source === LEAD_SOURCES.IVR;

    try {
      const lead = await Lead.create({
        name: input.name.replace(/\s+/g, ' '),
        nameKeys: nameKeysFor(input.name),
        phoneEnc: encryptField(phone),
        phoneHash,
        phoneMasked: maskE164(phone),
        emailEnc: input.email ? encryptField(input.email) : null,
        emailHash,
        emailMasked: input.email ? maskEmail(input.email) : null,
        brand: input.brand,
        leadType: leadTypeFor(input),
        interest: input.interest ?? '',
        city: input.city ?? '',
        pincode: input.pincode ?? '',
        formAnswers: input.formAnswers ?? [],
        source: input.source,
        sourceRefs: refKey ? [refKey] : undefined,
        campaign: input.campaign,
        receivedAt: input.receivedAt,
        lastEnquiryAt: input.receivedAt,
        previousLead: previous?._id ?? null,
        duplicateOf: sameEmail?._id ?? null,
        isHistory: history,
        ...where,
        assignedAt: where.assignedTo ? now : null,
        assignedBy: where.assignedTo ? (actor?.id ?? null) : null,
        ...(skipsDesk && { handedOverAt: now, ivrHandover: 'returning' }),
        createdBy: actor?.id ?? null,
        lastActivityAt: now,
      });

      const activities = [
        {
          lead: lead._id,
          type: LEAD_ACTIVITY_TYPES.RECEIVED,
          actor: actor?.id ?? null,
          data: enquiryData(input),
          createdAt: input.receivedAt,
        },
      ];
      if (input.note) {
        activities.push({
          lead: lead._id,
          type: LEAD_ACTIVITY_TYPES.NOTE,
          actor: actor?.id ?? null,
          data: { text: input.note },
        });
      }
      await LeadActivity.insertMany(activities);

      if (owner) {
        await assignedToKnownOwner(lead._id, owner, previous ? OWNER_VIA.RETURNING : OWNER_VIA.SAME_EMAIL);
        if (previous) await noticeReturning(owner, lead, previous);
        else await noticePossibleDuplicate(owner, lead, sameEmail);
      } else if (sameEmail?.assignedTo && !history) {
        // Not theirs to take (e.g. added by hand), but the owner of the other lead should still know.
        const other = await ownerWhoCanTakeBack(sameEmail.assignedTo, input.brand);
        if (other) await noticePossibleDuplicate(other, lead, sameEmail);
      }

      if (!history && !desk) onLeadReceived(lead);
      return { lead, outcome: INTAKE_OUTCOMES.CREATED };
    } catch (error) {
      if (error.code !== DUPLICATE_KEY) throw error;
      if (refKey && error.keyPattern?.sourceRefs) {
        const seen = await Lead.findOne({ sourceRefs: refKey });
        if (seen) return { lead: seen, outcome: INTAKE_OUTCOMES.DUPLICATE_IGNORED };
      }
      // Lost the race on phone + brand: loop and merge into the winner.
    }
  }
  throw ApiError.conflict('This lead is being updated by another request. Please try again.', {
    code: 'LEAD_INTAKE_CONFLICT',
  });
}
