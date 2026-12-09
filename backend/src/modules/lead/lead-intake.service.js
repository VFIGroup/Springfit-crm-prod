/**
 * The single way leads enter the system. "Add lead" uses it today; every integration
 * (Meta, Google Ads, IVR, website) will map its payload and call ingestLead() too, so
 * normalization, encryption, duplicate handling and routing are identical for all sources.
 *
 * Outcomes:
 *   created            a new lead
 *   merged             the person already has an open lead for this brand: the enquiry was
 *                      added to that lead's timeline and its owner kept
 *   duplicate_ignored  this exact enquiry (same source + source id) was already received
 *
 * History imports (`history: true`, older leads fetched once from a source) create History leads,
 * which stay out of the working views. A live enquiry from someone with a History lead brings
 * that lead back as if it had just arrived.
 */
import { LEAD_BRANDS, LEAD_STATUSES } from '#constants/leads.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { ApiError } from '#utils/api-error.js';
import { blindIndex, encryptField } from '#utils/field-encryption.js';
import { maskEmail } from '#utils/mask.js';
import { maskE164, normalizePhone } from '#utils/phone.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from './lead-activity.model.js';
import { Lead } from './lead.model.js';
import { leadIntakeInput } from './lead.validation.js';
import { placementForNewLead } from './round-robin.service.js';

export const INTAKE_OUTCOMES = Object.freeze({
  CREATED: 'created',
  MERGED: 'merged',
  DUPLICATE_IGNORED: 'duplicate_ignored',
});

const DUPLICATE_KEY = 11000;

const WAITING_STATUSES = new Set([LEAD_STATUSES.FOLLOW_UP, LEAD_STATUSES.FUTURE]);

/** "  Priya   Sharma " -> ["priya sharma", "priya", "sharma"] */
export function nameKeysFor(name) {
  const full = name.trim().replace(/\s+/g, ' ').toLowerCase();
  return [...new Set([full, ...full.split(' ')])].filter(Boolean);
}

/** Lookup key for the phone blind index. Also used by search. */
export const phoneHashFor = (e164) => blindIndex(`phone:${e164}`);
const emailHashFor = (email) => blindIndex(`email:${email}`);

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
 * @param {boolean} [context.autoRoute]    send a NEW lead to its brand team's rotation (default:
 *                                         on for live integration leads without a placement)
 * @returns {Promise<{ lead: object, outcome: string }>}
 */
export async function ingestLead(
  rawInput,
  { actor = null, placement, history = false, autoRoute = !actor && !placement && !history } = {},
) {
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
    const open = await Lead.findOne({ phoneHash, brand: input.brand, isOpen: true });
    if (open) {
      const merged = await mergeIntoOpenLead(open, input, refKey, actor, { history });
      if (merged) return { lead: merged, outcome: INTAKE_OUTCOMES.MERGED };
      return { lead: open, outcome: INTAKE_OUTCOMES.DUPLICATE_IGNORED };
    }

    // 3. New lead (linked to the most recent closed one for this person, if any).
    const previous = await Lead.findOne({ phoneHash, brand: input.brand, isOpen: false })
      .sort({ receivedAt: -1 })
      .select('_id');
    const now = new Date();
    // Only a brand-new lead takes a turn in the rotation (merges and duplicates returned above).
    const { assigneeName, ...where } =
      placement ??
      (autoRoute ? await placementForNewLead(input.brand) : { assignedTo: null, team: null, region: null });

    try {
      const lead = await Lead.create({
        name: input.name.replace(/\s+/g, ' '),
        nameKeys: nameKeysFor(input.name),
        phoneEnc: encryptField(phone),
        phoneHash,
        phoneMasked: maskE164(phone),
        emailEnc: input.email ? encryptField(input.email) : null,
        emailHash: input.email ? emailHashFor(input.email) : null,
        emailMasked: input.email ? maskEmail(input.email) : null,
        brand: input.brand,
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
        isHistory: history,
        ...where,
        assignedAt: where.assignedTo ? now : null,
        assignedBy: where.assignedTo ? (actor?.id ?? null) : null,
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
      const routed = autoRoute && !placement && where.assignedTo;
      if (routed) {
        activities.push({
          lead: lead._id,
          type: LEAD_ACTIVITY_TYPES.ASSIGNED,
          actor: null,
          data: {
            from: { user: null, team: null },
            to: { user: { id: String(where.assignedTo), name: assigneeName }, team: null },
            via: 'round_robin',
          },
          createdAt: new Date(input.receivedAt.getTime() + 1),
        });
      }
      await LeadActivity.insertMany(activities);

      if (routed) {
        const brand = LEAD_BRANDS.find((item) => item.key === input.brand)?.label ?? input.brand;
        await notify([where.assignedTo], {
          type: NOTIFICATION_TYPES.LEAD_ASSIGNED,
          title: `New lead assigned: ${lead.name}`,
          body: `${brand} · your turn in the team rotation`,
          lead: lead._id,
          data: { count: 1, leadIds: [String(lead._id)], source: input.source },
        });
      }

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
