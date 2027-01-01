/**
 * Who handles a person who is already known, and telling them. See docs/leads.md ("Duplicates").
 *
 * - A returning customer (their earlier lead for the brand is closed, Sale or Junk) goes straight to
 *   that lead's owner, if they can still take it: active, a role that works leads, and not only in
 *   other brands' teams. Otherwise the new lead goes to the rotation as usual.
 * - The same goes for a new number with the email of an open lead (a possible duplicate).
 * - The owner hears about every repeat enquiry on their open lead (in the CRM and by email), at most
 *   once per lead every 12 hours, so repeated calls don't flood their inbox.
 * - When an account is deactivated, its open leads go back to the queue (distribution or the IVR
 *   desk). A repeat enquiry on a lead whose owner has left does the same for that lead.
 *
 * Notices carry names, brand and source only, never phone numbers or emails.
 */
import { LEAD_BRANDS, LEAD_SOURCE_INFO } from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import { logger } from '#config/logger.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { Role } from '#modules/role/role.model.js';
import { teamForBrand, teamsOf, placementFor } from '#modules/user/user-teams.js';
import { User } from '#modules/user/user.model.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from './lead-activity.model.js';
import { Lead } from './lead.model.js';

export const RE_ENQUIRY_NOTICE_MS = 12 * 60 * 60 * 1000;

/** How the lead reached its owner (shown on the timeline). */
export const OWNER_VIA = Object.freeze({
  RETURNING: 'returning_customer',
  SAME_EMAIL: 'same_email',
  OWNER_LEFT: 'owner_left',
});

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const sourceLabel = (key) => LEAD_SOURCE_INFO.find((source) => source.key === key)?.label ?? key;
const dayFormat = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Asia/Kolkata',
});

/** The same person: their number, or a number merged into the lead. */
export const samePerson = (phoneHash) => ({ $or: [{ phoneHash }, { 'altPhones.hash': phoneHash }] });

/**
 * The owner, if they can take this brand's lead back: { _id, name, team, region }, else null. Someone
 * in several teams gets it in the team of that brand.
 */
export async function ownerWhoCanTakeBack(userId, brand) {
  if (!userId) return null;
  const user = await User.findById(userId).select('name isActive role team otherTeams region').lean();
  if (!user?.isActive) return null;
  const role = await Role.findById(user.role).select('permissions').lean();
  const permissions = new Set(role?.permissions ?? []);
  if (!permissions.has(PERMISSIONS.LEAD_VIEW) || !permissions.has(PERMISSIONS.LEAD_UPDATE)) return null;
  if (user.team) {
    const team = teamForBrand(await teamsOf(user), brand);
    if (team?.brand && team.brand !== brand) return null; // moved to another brand's team
  }
  const { team, region } = await placementFor(user, brand);
  return { ...user, team: team?._id ?? null, region };
}

/** Timeline entry: the lead went to its known owner. */
export function assignedToKnownOwner(leadId, owner, via) {
  return LeadActivity.create({
    lead: leadId,
    type: LEAD_ACTIVITY_TYPES.ASSIGNED,
    actor: null,
    data: { from: {}, to: { user: { id: String(owner._id), name: owner.name } }, via },
  });
}

/** Tells the old owner their customer is back (in the CRM and by email). */
export function noticeReturning(owner, lead, previous) {
  const closed = previous.status === 'sale' ? 'a sale' : 'closed as Junk';
  const when = previous.closedAt ? ` on ${dayFormat.format(previous.closedAt)}` : '';
  return notify([owner._id], {
    type: NOTIFICATION_TYPES.LEAD_RETURNED,
    title: `${lead.name} is back`,
    body:
      `${brandLabel(lead.brand)} · ${sourceLabel(lead.source)}. Their earlier lead was ${closed}${when}. ` +
      'The new lead is yours.',
    lead: lead._id,
  });
}

/** Tells the owner a new number looks like their customer (same email). */
export function noticePossibleDuplicate(owner, lead, other) {
  return notify([owner._id], {
    type: NOTIFICATION_TYPES.LEAD_POSSIBLE_DUPLICATE,
    title: `Possible duplicate: ${lead.name}`,
    body:
      `${brandLabel(lead.brand)} · ${sourceLabel(lead.source)}. Same email as your lead ${other.name}, ` +
      'but another phone number. If it is the same person, merge the two.',
    lead: lead._id,
    data: { otherLead: String(other._id) },
  });
}

/**
 * After a repeat enquiry was merged into `lead`: tells its owner (at most once per 12 h per lead),
 * or puts the lead back in the queue if the owner has left. Returns true when it went back.
 */
export async function afterRepeatEnquiry(lead, input) {
  if (!lead.assignedTo) return false;
  const owner = await User.findById(lead.assignedTo).select('name isActive').lean();
  if (!owner?.isActive) {
    const released = await Lead.updateOne(
      { _id: lead._id, assignedTo: lead.assignedTo },
      { $set: { assignedTo: null, assignedAt: null, assignedBy: null, queuedReason: null } },
    );
    if (released.modifiedCount === 1) {
      await LeadActivity.create({
        lead: lead._id,
        type: LEAD_ACTIVITY_TYPES.ASSIGNED,
        actor: null,
        data: {
          from: { user: { id: String(lead.assignedTo), name: owner?.name ?? '' } },
          to: {},
          via: OWNER_VIA.OWNER_LEFT,
        },
      });
      lead.assignedTo = null;
      return true;
    }
    return false;
  }

  const now = new Date();
  const claimed = await Lead.updateOne(
    {
      _id: lead._id,
      $or: [
        { reEnquiryNoticeAt: null },
        { reEnquiryNoticeAt: { $lt: new Date(now.getTime() - RE_ENQUIRY_NOTICE_MS) } },
      ],
    },
    { $set: { reEnquiryNoticeAt: now } },
  );
  if (claimed.modifiedCount === 1) {
    await notify([owner._id], {
      type: NOTIFICATION_TYPES.LEAD_RE_ENQUIRED,
      title: `${lead.name} enquired again`,
      body: `${brandLabel(lead.brand)} · ${sourceLabel(input.source)}. Enquiry number ${lead.enquiryCount} on the same lead.`,
      lead: lead._id,
    });
  }
  return false;
}

/**
 * A deactivated person's open leads go back to the queue: the brand's distribution, or the IVR desk
 * for desk calls. Returns how many. Never throws (the deactivation itself already happened).
 */
export async function returnLeadsOfDeactivated(user, actor) {
  try {
    const leads = await Lead.find({ assignedTo: user._id, isOpen: true }).select('_id').lean();
    if (leads.length === 0) return 0;
    const ids = leads.map((lead) => lead._id);
    await Lead.updateMany(
      { _id: { $in: ids }, assignedTo: user._id },
      { $set: { assignedTo: null, assignedAt: null, assignedBy: null, queuedReason: null } },
    );
    await LeadActivity.insertMany(
      ids.map((id) => ({
        lead: id,
        type: LEAD_ACTIVITY_TYPES.ASSIGNED,
        actor: actor?.id ?? null,
        data: {
          from: { user: { id: String(user._id), name: user.name } },
          to: {},
          via: OWNER_VIA.OWNER_LEFT,
        },
      })),
    );
    // Imported lazily: these modules import the lead module too.
    const [
      { cancelPendingTransfers },
      { TRANSFER_CANCEL_REASONS },
      { triggerDistribution },
      { triggerIvrAssignment },
    ] = await Promise.all([
      import('./lead-transfer.service.js'),
      import('./lead-transfer.model.js'),
      import('#modules/distribution/distribution.service.js'),
      import('#modules/ivr/ivr.service.js'),
    ]);
    await cancelPendingTransfers(ids, TRANSFER_CANCEL_REASONS.REASSIGNED, actor?.id ?? null);
    triggerDistribution();
    triggerIvrAssignment();
    return ids.length;
  } catch (error) {
    logger.error({ err: error, user: String(user._id) }, 'Could not return a deactivated person’s leads');
    return 0;
  }
}
