/**
 * Audiences for campaigns: WhatsApp → Audience & Segments, through one narrow door
 * (docs/whatsapp-campaigns.md → "Audience"). The Audience module owns contacts, segments, imports,
 * consent and the do-not-contact list; campaigns keep none of that. This file only translates: a
 * campaign's selection and exclusion reasons on one side, campaign-audience.service.js on the other.
 *
 * Rules the Audience module keeps for every call: only people the actor may see (their lead scope),
 * only the campaign's brand, and only people opted in to WhatsApp marketing who haven't opted out and
 * aren't on the do-not-contact list. That holds for utility campaigns too: a broadcast is a broadcast.
 */
import * as audience from '#modules/audience/campaign-audience.service.js';
import { optOutByPhone } from '#modules/audience/consent.service.js';
import { leadScopeFilter } from '#modules/lead/lead.access.js';
import { Lead } from '#modules/lead/lead.model.js';
import { escapeRegex } from '#utils/string.js';

/** Audience count -> the campaign's exclusion reason (EXCLUSION_REASONS in campaign.model.js). */
const COUNT_REASONS = {
  duplicates: 'duplicate',
  excludedBySegment: 'excluded_segment',
  optedOut: 'opted_out',
  suppressed: 'blocked',
  notWhatsApp: 'invalid_phone',
  noConsent: 'no_consent',
  notVisible: 'not_visible',
};
const SEND_REASONS = {
  suppressed: 'blocked',
  opted_out: 'opted_out',
  not_whatsapp: 'invalid_phone',
  no_consent: 'no_consent',
  removed: 'removed',
};

const bodyOf = ({ brand, selection }) => ({
  brand,
  segmentIds: selection?.segmentIds ?? [],
  excludeSegmentIds: selection?.excludeSegmentIds ?? [],
  leadFilters: selection?.leadFilters ?? null,
  leadIds: selection?.leadIds ?? [],
  importIds: selection?.importIds ?? [],
});

/** Everyone counted once per source they are in: matched people plus the repeats. */
function summaryOf(counts, { over = 0 } = {}) {
  const excluded = {};
  for (const [key, reason] of Object.entries(COUNT_REASONS))
    if (counts[key] > 0) excluded[reason] = counts[key];
  if (over > 0) excluded.over_limit = over;
  return { total: counts.matched + counts.duplicates + (counts.notVisible ?? 0), excluded };
}

export const audienceProvider = Object.freeze({
  id: 'audience',

  /** Active segments of the brand, with their last counts. */
  async listSegments(actor, { brand }) {
    return (await audience.listCampaignSegments(actor, { brand })).segments;
  },

  /** Finished CSV / Excel imports of the brand (the person's own, or all for whole-audience viewers). */
  async listImports(actor, { brand, limit = 30 }) {
    return (await audience.listCampaignImports(actor, { brand, limit })).imports;
  },

  /** The person's leads of this brand, by name, to pick a few by hand. */
  async searchLeads(actor, { brand, q = '', limit = 20 }) {
    const text = q.trim();
    const leads = await Lead.find({
      $and: [leadScopeFilter(actor), { brand }, text ? { name: new RegExp(escapeRegex(text), 'i') } : {}],
    })
      .select('name phoneMasked city status')
      .sort({ receivedAt: -1 })
      .limit(limit)
      .lean();
    return leads.map((lead) => ({
      id: String(lead._id),
      name: lead.name,
      phoneMasked: lead.phoneMasked,
      city: lead.city ?? '',
      status: lead.status,
    }));
  },

  /**
   * Who a selection reaches now: { total, excluded, columns, people } where `people` is an async
   * generator of batches (at most `limit` people in all).
   */
  async open(actor, { brand, selection, limit }) {
    const filters = await audience.openAudience(actor, bodyOf({ brand, selection }));
    const counts = await audience.breakdown(filters);
    return {
      ...summaryOf(counts, { over: Math.max(0, counts.recipients - limit) }),
      columns: filters.columns,
      people: audience.eligiblePeople(filters, { limit }),
    };
  },

  /**
   * Fixes the audience for one campaign version (an immutable snapshot, after bringing the audience
   * up to date with the CRM). Same shape as open(), plus the snapshot's id.
   */
  async freeze(actor, { brand, selection, limit, campaignId }, requestInfo) {
    const { snapshot } = await audience.createSnapshot(
      actor,
      { ...bodyOf({ brand, selection }), campaignRef: String(campaignId), maxRecipients: limit },
      requestInfo,
    );
    return {
      ...summaryOf(snapshot.counts, { over: snapshot.counts.overLimit ?? 0 }),
      snapshotId: snapshot.id,
      people: audience.snapshotPeople(snapshot.id),
    };
  },

  /** A draft's earlier snapshot is not needed any more (never one a launched campaign used). */
  forget: (snapshotId) => audience.forgetSnapshotRecipients(snapshotId),

  /** The numbers to send to: Map<contactId, E.164>. For the sender only. */
  phones: (contactIds) => audience.phonesForContacts(contactIds),

  /** The last word right before one message goes out: null, or why not (an exclusion reason). */
  async stopReason({ contactId, phoneHash, brand }) {
    const { sendable, reason } = await audience.checkSendable(contactId, { phoneHash, brand });
    return sendable ? null : (SEND_REASONS[reason] ?? 'other');
  },

  /**
   * WhatsApp said this person turned marketing messages off (error 131050): opted out for the brand,
   * like a STOP. Handled once per message.
   */
  marketingStopped({ brand, phoneHash, campaignId, waMessageId = null, at = new Date() }) {
    return optOutByPhone({
      brand,
      phoneHash,
      source: 'whatsapp_preference',
      evidence: 'WhatsApp refused a marketing message: the person turned marketing messages off (131050)',
      waMessageId: waMessageId ? `pref.${waMessageId}`.slice(0, 256) : null,
      ref: `campaign:${campaignId}`,
      at,
    });
  },
});
