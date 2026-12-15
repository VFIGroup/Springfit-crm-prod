/**
 * Emails to customers about their tickets (and later claims). Sent only when all of these hold:
 *  - Service settings: customer emails switched on (off until a manager turns them on);
 *  - the server is production (or tests). Never from development, which runs on the live data;
 *  - the customer has an email that can receive mail, and hasn't turned service emails off.
 * Each email sent is written to the customer's timeline with the address masked. Never throws.
 */
import crypto from 'node:crypto';
import { config } from '#config/env.js';
import { logger } from '#config/logger.js';
import { LEAD_BRANDS } from '#constants/leads.js';
import { Customer } from '#modules/customer/customer.model.js';
import { canReceiveEmail, emailService } from '#services/email/email.service.js';
import { decryptField } from '#utils/field-encryption.js';
import { frontendLinks } from '#utils/frontend-links.js';
import { recordServiceEvent } from './service-event.model.js';
import { getServiceSettings } from './service-settings.model.js';

const brandName = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? 'VFI Group';

const signature = (customerId) =>
  crypto
    .createHmac('sha256', `${config.jwt.accessSecret}:customer-email`)
    .update(String(customerId))
    .digest('base64url')
    .slice(0, 32);

/** The token in a customer's unsubscribe link. It doesn't expire: old emails keep working. */
export const unsubscribeToken = (customerId) => `${customerId}.${signature(customerId)}`;

/** The customer id from a valid token, else null. */
export function readUnsubscribeToken(token) {
  const [id, sig] = String(token ?? '').split('.');
  if (!/^[a-f0-9]{24}$/.test(id ?? '') || !sig) return null;
  const expected = Buffer.from(signature(id));
  const given = Buffer.from(sig);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given) ? id : null;
}

const sendingAllowed = () => config.isProduction || config.isTest;

/**
 * Sends one customer email. `details` depend on the kind (number, topic, dueDay, message…).
 * @returns {Promise<boolean>} whether it went out
 */
export async function emailCustomer(customerOrId, kind, { brand, ticket = null, details = {} }) {
  try {
    if (!sendingAllowed()) return false;
    const settings = await getServiceSettings();
    if (!settings.customerEmails) return false;
    const customer =
      customerOrId?.emailEnc !== undefined ? customerOrId : await Customer.findById(customerOrId).lean();
    if (!customer?.emailEnc || !customer.emailUpdates || customer.emailOptOutAt) return false;
    const email = decryptField(customer.emailEnc);
    if (!canReceiveEmail(email)) return false;

    const sent = await emailService.sendCustomerEmail(
      { email, name: customer.name },
      {
        kind,
        brandName: brandName(brand),
        care: settings.careLines[brand] ?? null,
        unsubscribeLink: frontendLinks.page(`/email-preferences?token=${unsubscribeToken(customer._id)}`),
        reopenDays: settings.reopenWindowDays,
        ...details,
      },
    );
    if (sent === false) return false;
    await recordServiceEvent({
      customer: customer._id,
      ticket: ticket?._id ?? ticket,
      type: 'email_sent',
      actor: null,
      data: { kind, to: customer.emailMasked ?? null },
    });
    return true;
  } catch (error) {
    logger.error({ err: error, kind }, 'Customer email failed');
    return false;
  }
}

/** The public unsubscribe link: turns service emails off. Returns the brand-free first name. */
export async function unsubscribeCustomer(token) {
  const id = readUnsubscribeToken(token);
  if (!id) return null;
  const customer = await Customer.findById(id).select('name emailUpdates').lean();
  if (!customer) return null;
  if (customer.emailUpdates) {
    await Customer.updateOne({ _id: id }, { $set: { emailUpdates: false, emailOptOutAt: new Date() } });
    await recordServiceEvent({
      customer: id,
      type: 'email_preference',
      actor: null,
      data: { emailUpdates: false, via: 'link' },
    });
  }
  return { firstName: String(customer.name ?? '').split(' ')[0] };
}
