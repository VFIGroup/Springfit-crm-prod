/**
 * Campaign delivery tracking from Meta's status webhooks (called by the WhatsApp webhook after
 * the chats' own tick handling, which it never changes).
 *
 *   - A status finds its recipient by WhatsApp message id, or by the callback id the CRM put in
 *     the message (biz_opaque_callback_data). The callback id is how an "unknown" send (timeout)
 *     is reconciled: if Meta reports on it, it was sent.
 *   - Brand isolation: a status counts only if it came through the number the campaign sends
 *     from (the webhook has already held statuses from another brand's account).
 *   - Ticks only move forward. Meta's pricing block (billable, category, type) is kept.
 *   - "This person doesn't take marketing messages" (131050) and "not on WhatsApp" (131026) are
 *     passed on to the Audience module, which owns suppression.
 */
import mongoose from 'mongoose';
import { logger } from '#config/logger.js';
import {
  RECIPIENT_RANK,
  RECIPIENT_STATUSES as R,
  WhatsAppCampaign,
  WhatsAppCampaignRecipient,
} from './campaign.model.js';
import { parseCallback } from './campaign.sender.js';
import { audienceProvider } from './providers/audience.js';

const clip = (value, max) => (typeof value === 'string' && value ? value.slice(0, max) : null);
const lowerThan = (status) =>
  Object.keys(RECIPIENT_RANK).filter((key) => RECIPIENT_RANK[key] < RECIPIENT_RANK[status]);
const timeOf = (status) => {
  const seconds = Number(status?.timestamp);
  return Number.isFinite(seconds) && seconds > 1_000_000_000 ? new Date(seconds * 1000) : new Date();
};

async function findRecipient(status, campaignNumbers) {
  const waMessageId = clip(status.id, 256);
  let recipient = waMessageId
    ? await WhatsAppCampaignRecipient.findOne({ waMessageId })
        .select('campaign brand phoneHash status waMessageId')
        .lean()
    : null;
  if (!recipient) {
    const callback = parseCallback(status.biz_opaque_callback_data);
    if (!callback || !mongoose.isValidObjectId(callback.recipientId)) return null;
    recipient = await WhatsAppCampaignRecipient.findOne({
      _id: callback.recipientId,
      campaign: callback.campaignId,
    })
      .select('campaign brand phoneHash status waMessageId')
      .lean();
    // A recipient that already has another message id is not this message.
    if (recipient?.waMessageId && recipient.waMessageId !== waMessageId) return null;
  }
  if (!recipient) return null;
  const key = String(recipient.campaign);
  if (!campaignNumbers.has(key)) {
    const campaign = await WhatsAppCampaign.findById(recipient.campaign)
      .select('sending.phoneNumberId')
      .lean();
    campaignNumbers.set(key, campaign?.sending?.phoneNumberId ?? null);
  }
  return { recipient, phoneNumberId: campaignNumbers.get(key), waMessageId };
}

/**
 * @param {{ phoneNumberId: string, statuses: object[] }[]} groups  statuses per number (webhook `value`)
 * @returns {Promise<number>} how many recipients changed
 */
export async function applyCampaignStatuses(groups) {
  let changed = 0;
  const campaignNumbers = new Map();
  for (const { phoneNumberId, statuses } of groups) {
    for (const status of statuses ?? []) {
      const kind = status?.status;
      if (!['sent', 'delivered', 'read', 'failed'].includes(kind)) continue;
      const found = await findRecipient(status, campaignNumbers);
      if (!found) continue;
      if (String(found.phoneNumberId) !== String(phoneNumberId)) {
        logger.warn(
          { campaignId: String(found.recipient.campaign) },
          'Campaign status from another number ignored',
        );
        continue;
      }
      const at = timeOf(status);
      const set = {};
      if (found.waMessageId && !found.recipient.waMessageId) set.waMessageId = found.waMessageId;
      if (status.pricing && typeof status.pricing === 'object') {
        if (typeof status.pricing.billable === 'boolean') set.billable = status.pricing.billable;
        set.pricingCategory = clip(status.pricing.category, 30);
        set.pricingType = clip(status.pricing.type ?? status.pricing.pricing_model, 40);
      }
      let result;
      if (kind === 'failed') {
        const problem = status.errors?.[0] ?? {};
        const code = Number.isFinite(Number(problem.code)) ? Number(problem.code) : null;
        result = await WhatsAppCampaignRecipient.updateOne(
          { _id: found.recipient._id, status: { $in: [R.SENDING, R.UNKNOWN, R.SENT, R.DELIVERED] } },
          {
            $set: {
              ...set,
              status: R.FAILED,
              failedAt: at,
              error: {
                code,
                kind: 'delivery',
                title: clip(problem.error_data?.details ?? problem.title ?? problem.message, 300),
              },
            },
          },
        );
        const signal = code === 131050 ? 'marketing_stopped' : code === 131026 ? 'undeliverable' : null;
        if (signal && result.modifiedCount) {
          await audienceProvider()
            .recordSignal({
              brand: found.recipient.brand,
              phoneHash: found.recipient.phoneHash,
              signal,
              source: `campaign:${found.recipient.campaign}`,
              at,
            })
            .catch((error) => logger.warn({ err: error }, 'Could not pass the WhatsApp signal on'));
        }
      } else {
        const stamp = { sent: 'sentAt', delivered: 'deliveredAt', read: 'readAt' }[kind];
        result = await WhatsAppCampaignRecipient.updateOne(
          { _id: found.recipient._id, status: { $in: lowerThan(kind) } },
          { $set: { ...set, status: kind, [stamp]: at } },
        );
        // Read implies delivered and sent; fill the times a skipped tick left empty.
        if (kind !== 'sent') {
          await WhatsAppCampaignRecipient.updateOne(
            { _id: found.recipient._id, sentAt: null },
            { $set: { sentAt: at } },
          );
        }
        if (kind === 'read') {
          await WhatsAppCampaignRecipient.updateOne(
            { _id: found.recipient._id, deliveredAt: null },
            { $set: { deliveredAt: at } },
          );
        }
        // A tick that doesn't move the status can still carry pricing or the message id.
        if (!result.modifiedCount && Object.keys(set).length) {
          await WhatsAppCampaignRecipient.updateOne({ _id: found.recipient._id }, { $set: set });
        }
      }
      if (result.modifiedCount) changed += 1;
    }
  }
  return changed;
}
