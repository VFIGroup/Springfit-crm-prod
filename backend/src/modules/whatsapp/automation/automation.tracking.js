/**
 * Delivery ticks for automation messages, from the existing WhatsApp webhook (called after its own
 * handling, like campaigns; a problem here never affects chats or leads).
 *
 * A status is matched by WhatsApp message id, or by the callback id we sent (an unconfirmed send:
 * no answer came, but Meta did send it). It only counts from the number the message was sent from,
 * and statuses only move forward (sent → delivered → read). A failure keeps Meta's code; Meta's
 * "pricing" block says whether it was billable.
 */
import { handleMarketingRefusal } from '#modules/audience/marketing-consent.js';
import { logger } from '#config/logger.js';
import { chargeOf } from '../pricing/pricing.service.js';
import { SEND_STATUSES, WhatsAppAutomationSend } from './automation.model.js';
import { parseCallback } from './automation.sender.js';

const RANK = { sending: 0, retry_wait: 0, unconfirmed: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
const TIME_FIELD = { delivered: 'deliveredAt', read: 'readAt', failed: 'failedAt', sent: 'sentAt' };

/** @param {Array<{ phoneNumberId: string, statuses: object[] }>} groups */
export async function applyAutomationStatuses(groups) {
  let applied = 0;
  for (const { phoneNumberId, statuses } of groups) {
    for (const status of statuses ?? []) {
      const next = String(status?.status ?? '');
      if (!(next in TIME_FIELD)) continue;
      const sendId = parseCallback(status.biz_opaque_callback_data);
      const waMessageId = typeof status.id === 'string' ? status.id : null;
      if (!sendId && !waMessageId) continue;
      const send = await WhatsAppAutomationSend.findOne(sendId ? { _id: sendId } : { waMessageId }).lean();
      if (!send || send.dryRun) continue;
      // Ticks from another number never touch this brand's message.
      if (send.phoneNumberId && String(send.phoneNumberId) !== String(phoneNumberId)) continue;
      if (send.status === SEND_STATUSES.SKIPPED) continue;
      const at = status.timestamp ? new Date(Number(status.timestamp) * 1000) : new Date();
      const set = { [TIME_FIELD[next]]: at };
      if (!send.waMessageId && waMessageId) set.waMessageId = waMessageId;
      if (!send.phoneNumberId) set.phoneNumberId = String(phoneNumberId);
      if (chargeOf(status.pricing) !== null) {
        if (typeof status.pricing.billable === 'boolean') set.billable = status.pricing.billable;
        set.pricingCategory = String(status.pricing.category ?? '').slice(0, 40) || null;
        set.pricingType = String(status.pricing.type ?? '').slice(0, 40) || null;
      }
      const forward =
        next === 'failed' ? send.status !== SEND_STATUSES.READ : (RANK[next] ?? 0) > (RANK[send.status] ?? 0);
      if (forward && send.status !== SEND_STATUSES.FAILED) set.status = next;
      if (next === 'failed') {
        const error = status.errors?.[0] ?? {};
        set.error = {
          code: Number.isFinite(Number(error.code)) ? Number(error.code) : null,
          subcode: null,
          kind: 'delivery',
          title: String(error.title ?? error.message ?? 'Not delivered').slice(0, 300),
        };
      }
      await WhatsAppAutomationSend.updateOne({ _id: send._id }, { $set: set });
      // Meta reporting later that they turned marketing off (131050): an opt-out, once per message id
      // (the Audience module's dedupe; the chat's own status handling may record the same one).
      if (next === 'failed' && set.error.code === 131050 && send.brand && send.phoneHash) {
        await handleMarketingRefusal({
          brand: send.brand,
          phoneHash: send.phoneHash,
          code: 131050,
          waMessageId: send.waMessageId ?? waMessageId,
          ref: `automation:${send.automation}`,
          at,
        }).catch((error) => logger.error({ err: error }, 'Automation opt-out (late refusal) not saved'));
      }
      applied += 1;
    }
  }
  return applied;
}
