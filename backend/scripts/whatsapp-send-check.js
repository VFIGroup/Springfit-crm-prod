/**
 * Which WhatsApp numbers the CRM can send from, asked from Meta without messaging anyone (the
 * check has no recipient, so nothing can be delivered). Run on the server after a card swap:
 *
 *   node --env-file=.env scripts/whatsapp-send-check.js
 *
 * See docs/whatsapp.md ("Sending and billing").
 */
import { checkAllNumbers } from '#modules/whatsapp/send-check.js';

const LABELS = {
  ok: 'can send',
  partner_billing: "blocked: paid by a partner's credit line (Kaleyra / ConvertWay)",
  no_access: 'blocked: WhatsApp refused access (check the system user and token)',
  unknown: 'unknown (Meta could not be reached or answered something new)',
};

for (const number of await checkAllNumbers()) {
  const detail = number.status === 'ok' || !number.detail ? '' : `  (${number.detail})`;
  console.log(`${number.brand.padEnd(10)} ${number.phoneNumberId}  ${LABELS[number.status]}${detail}`);
}
