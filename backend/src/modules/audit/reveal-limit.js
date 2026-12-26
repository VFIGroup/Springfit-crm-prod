/**
 * One daily limit for seeing contact details one at a time, shared by lead phone numbers,
 * customer contacts and WhatsApp audience contacts: a CCE who works both gets one allowance, not two.
 */
import { config } from '#config/env.js';
import { ApiError } from '#utils/api-error.js';
import { AUDIT_ACTIONS, AuditLog } from './audit-log.model.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const REVEAL_ACTIONS = [
  AUDIT_ACTIONS.LEAD_PHONE_REVEAL,
  AUDIT_ACTIONS.CUSTOMER_CONTACT_REVEAL,
  AUDIT_ACTIONS.AUDIENCE_CONTACT_REVEAL,
];

/**
 * Checks the actor may reveal one more record's contact details today. Revealing the same record
 * again doesn't count twice. Returns { remaining, limit }; throws 429 when the limit is used up.
 */
export async function checkRevealLimit(actor, targetId) {
  const limit = config.leads.phoneRevealDailyLimit;
  const revealedIds = await AuditLog.distinct('targetId', {
    actor: actor.id,
    action: { $in: REVEAL_ACTIONS },
    createdAt: { $gte: new Date(Date.now() - DAY_MS) },
  });
  const alreadyRevealed = revealedIds.some((id) => String(id) === String(targetId));
  const used = revealedIds.length + (alreadyRevealed ? 0 : 1);
  if (used > limit) {
    throw ApiError.tooManyRequests(
      `You've revealed ${limit} phone numbers in the last 24 hours, the most allowed. Ask a manager if you need more.`,
      { code: 'REVEAL_LIMIT_REACHED' },
    );
  }
  return { remaining: limit - used, limit };
}
