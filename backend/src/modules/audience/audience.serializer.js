/**
 * What the browser gets for a contact. The phone number is always the masked copy: the full number
 * only ever leaves the server through the audited reveal (audience.service.js revealContact).
 */
import { Team } from '#modules/org/team.model.js';
import { User } from '#modules/user/user.model.js';
import { SEGMENT_STATUSES } from './audience.constants.js';
import { AudienceSegment, AudienceTag } from './audience.model.js';
import { exclusionReason, hasValidConsent } from './audience.query.js';

const idOf = (value) => (value ? String(value._id ?? value) : null);

/** Names for the people, teams, tags and static segments a page of contacts refers to. */
export async function contactLookups(contacts) {
  const ids = (pick) => [...new Set(contacts.flatMap(pick).filter(Boolean).map(String))];
  const [users, teams, tags, segments] = await Promise.all([
    User.find({ _id: { $in: ids((contact) => [contact.assignedTo]) } })
      .select('name')
      .lean(),
    Team.find({ _id: { $in: ids((contact) => [contact.team]) } })
      .select('name')
      .lean(),
    AudienceTag.find({ _id: { $in: ids((contact) => contact.tags ?? []) } })
      .select('name color archived')
      .lean(),
    AudienceSegment.find({
      _id: { $in: ids((contact) => contact.staticSegments ?? []) },
      status: SEGMENT_STATUSES.ACTIVE,
    })
      .select('name')
      .lean(),
  ]);
  const byId = (list) => new Map(list.map((item) => [String(item._id), item]));
  return { users: byId(users), teams: byId(teams), tags: byId(tags), segments: byId(segments) };
}

export function toTagDTO(tag) {
  return { id: idOf(tag), name: tag.name, color: tag.color, archived: Boolean(tag.archived) };
}

export function toContactDTO(contact, lookups) {
  const user = contact.assignedTo ? lookups.users.get(String(contact.assignedTo)) : null;
  const team = contact.team ? lookups.teams.get(String(contact.team)) : null;
  const reason = exclusionReason(contact);
  return {
    id: idOf(contact),
    name: contact.name || 'Unnamed contact',
    phone: contact.phoneMasked,
    brand: contact.brand,
    city: contact.city || '',
    state: contact.state || '',
    pincode: contact.pincode || '',
    origins: contact.origins ?? [],
    leadId: idOf(contact.lead),
    leadCount: contact.leadCount ?? 0,
    customerId: idOf(contact.customer),
    leadSource: contact.leadSource,
    leadStatus: contact.leadStatus,
    leadType: contact.leadType,
    campaign: contact.campaignName,
    interest: contact.interest,
    assignedTo: user ? { id: idOf(user), name: user.name } : null,
    team: team ? { id: idOf(team), name: team.name } : null,
    lastInteractionAt: contact.lastInteractionAt,
    leadCreatedAt: contact.leadCreatedAt,
    firstSeenAt: contact.firstSeenAt,
    lastPurchase: contact.lastPurchaseAt
      ? { at: contact.lastPurchaseAt, total: contact.lastPurchaseTotal, title: contact.lastPurchaseTitle }
      : null,
    orderCount: contact.orderCount ?? 0,
    totalSpent: contact.totalSpent ?? 0,
    whatsapp: {
      capable: Boolean(contact.whatsappCapable),
      engagement: contact.waEngagement ?? 'none',
      lastInboundAt: contact.waLastInboundAt ?? null,
    },
    consent: {
      // "Opted in" only with accepted evidence (an old hand-recorded opt-in shows as Unknown).
      status: hasValidConsent(contact)
        ? 'opted_in'
        : contact.consent?.status === 'opted_out'
          ? 'opted_out'
          : 'unknown',
      source: contact.consent?.source ?? null,
      at: contact.consent?.at ?? null,
      capturedAt: contact.consent?.capturedAt ?? null,
      optedOutAt: contact.consent?.optedOutAt ?? null,
    },
    suppression: contact.suppression?.active
      ? { active: true, reason: contact.suppression.reason, at: contact.suppression.at }
      : { active: false },
    eligible: reason === null,
    excludedBecause: reason,
    tags: (contact.tags ?? [])
      .map((id) => lookups.tags.get(String(id)))
      .filter(Boolean)
      .map(toTagDTO),
    segments: (contact.staticSegments ?? [])
      .map((id) => lookups.segments.get(String(id)))
      .filter(Boolean)
      .map((segment) => ({ id: idOf(segment), name: segment.name, type: 'static' })),
  };
}

export async function toContactDTOs(contacts) {
  const lookups = await contactLookups(contacts);
  return contacts.map((contact) => toContactDTO(contact, lookups));
}
