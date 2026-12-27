/**
 * Filters shared by every audience screen and the Campaigns contract: eligibility, segment
 * membership, the contacts list's filters, and counts with a time limit.
 *
 * Eligibility, in one place:
 *   reachable  a mobile number, not opted out, not on the do-not-contact list
 *   eligible   reachable AND opted in for WhatsApp marketing with accepted evidence (an opt-in
 *              source in OPT_IN_SOURCE_KEYS). The only people a campaign or a staff marketing
 *              template may reach. An "opted in" without such a source (recorded by hand before
 *              manual opt-ins were removed) counts as no consent.
 */
import mongoose from 'mongoose';
import { ApiError } from '#utils/api-error.js';
import { phoneHashFor } from '#utils/contact.js';
import { normalizePhone } from '#utils/phone.js';
import { escapeRegex } from '#utils/string.js';
import { audienceScopeFilter, andFilters } from './audience.access.js';
import {
  AUDIENCE_LIMITS,
  CONSENT_STATUSES,
  OPT_IN_SOURCE_KEYS,
  SEGMENT_TYPES,
} from './audience.constants.js';
import { AudienceContact, AudienceSegment } from './audience.model.js';
import { compileConditions } from './segment.compiler.js';
import { textKey } from './audience.sync.js';

export const eligibleFilter = () => ({
  whatsappCapable: true,
  'consent.status': CONSENT_STATUSES.OPTED_IN,
  'consent.source': { $in: [...OPT_IN_SOURCE_KEYS] },
  'suppression.active': { $ne: true },
});

/** Opted in with accepted evidence (whatever the number or the do-not-contact list say). */
export const hasValidConsent = (contact) =>
  contact?.consent?.status === CONSENT_STATUSES.OPTED_IN &&
  OPT_IN_SOURCE_KEYS.includes(contact.consent.source);

export const reachableFilter = () => ({
  whatsappCapable: true,
  'consent.status': { $ne: CONSENT_STATUSES.OPTED_OUT },
  'suppression.active': { $ne: true },
});

export const isEligible = (contact) =>
  Boolean(contact.whatsappCapable) && hasValidConsent(contact) && !contact.suppression?.active;

/** Why a contact can't be messaged now, or null when it can. Order matters (first reason wins). */
export function exclusionReason(contact) {
  if (contact.suppression?.active) return 'suppressed';
  if (contact.consent?.status === CONSENT_STATUSES.OPTED_OUT) return 'opted_out';
  if (!contact.whatsappCapable) return 'not_whatsapp';
  if (!hasValidConsent(contact)) return 'no_consent';
  return null;
}

/** The contacts in a segment (whole brand; add the viewer's scope separately). */
export function segmentMatchFilter(segment, { now = new Date() } = {}) {
  if (segment.type === SEGMENT_TYPES.STATIC) {
    return {
      brand: segment.brand,
      staticSegments: new mongoose.Types.ObjectId(String(segment._id ?? segment.id)),
    };
  }
  return andFilters({ brand: segment.brand }, compileConditions(segment.conditions, { now }));
}

export const isObjectId = (value) => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
export const oid = (value) => new mongoose.Types.ObjectId(String(value));

/** A phone search ("98765 43210") or a name search ("pri"). */
export function searchFilter(q) {
  const text = String(q ?? '').trim();
  if (!text) return {};
  const digits = text.replace(/\D/g, '');
  if (digits.length >= 6 && digits.length >= text.replace(/\s/g, '').length - 2) {
    const e164 = normalizePhone(text);
    return e164 ? { phoneHash: phoneHashFor(e164) } : { _id: null };
  }
  return { nameKeys: { $regex: new RegExp(`^${escapeRegex(textKey(text).slice(0, 60))}`) } };
}

/**
 * The contacts list's filters (also used by bulk actions on "everyone matching"):
 *   { brand, q, consent, tag, origin, segment, eligibility, suppressed }
 * Always limited to the viewer's scope.
 */
export async function contactQueryFilter(actor, query = {}) {
  const parts = [audienceScopeFilter(actor)];
  if (query.brand) parts.push({ brand: query.brand });
  if (query.q) parts.push(searchFilter(query.q));
  if (query.consent) parts.push({ 'consent.status': query.consent });
  if (query.tag) parts.push({ tags: oid(query.tag) });
  if (query.origin) parts.push({ origins: query.origin });
  if (query.eligibility === 'eligible') parts.push(eligibleFilter());
  if (query.eligibility === 'reachable') parts.push(reachableFilter());
  if (query.eligibility === 'not_eligible') parts.push({ $nor: [eligibleFilter()] });
  if (query.suppressed === 'yes') parts.push({ 'suppression.active': true });
  if (query.segment) {
    const segment = await AudienceSegment.findById(query.segment).lean();
    if (!segment) throw ApiError.notFound('Segment not found');
    if (query.brand && segment.brand !== query.brand) parts.push({ _id: null });
    parts.push(segmentMatchFilter(segment));
  }
  return andFilters(...parts);
}

/** A count that gives up (400 QUERY_TOO_SLOW) instead of holding the database. */
export async function timedCount(filter) {
  try {
    return await AudienceContact.countDocuments(filter).maxTimeMS(AUDIENCE_LIMITS.queryTimeMs);
  } catch (error) {
    throw slowQuery(error);
  }
}

export function slowQuery(error) {
  if (error?.code === 50 || error?.codeName === 'MaxTimeMSExpired') {
    return ApiError.badRequest('This audience is too complex to count quickly. Simplify the conditions.', {
      code: 'QUERY_TOO_SLOW',
    });
  }
  return error;
}

/** { contacts, eligible } for a filter. */
export async function countPair(filter) {
  const [contacts, eligible] = await Promise.all([
    timedCount(filter),
    timedCount(andFilters(filter, eligibleFilter())),
  ]);
  return { contacts, eligible };
}
