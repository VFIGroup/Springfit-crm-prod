/**
 * Every trigger an automation can start from, and whether the CRM really has what it needs.
 *
 * Checked against the code on 2026-12-27 (docs/whatsapp-automations.md → "Triggers"):
 *   - Shopify: the stores send ORDERS_CREATE and ORDERS_UPDATED webhooks (shopify.sync.js
 *     WEBHOOK_TOPICS), with the catch-up reading orders too. The app's scopes are read_orders,
 *     read_all_orders and read_customers (shopify.oauth.js). An order keeps: placed time, financial
 *     status, fulfilment status, cancelled time, total, items and the customer (order.model.js).
 *     It does NOT keep the payment method (COD) or tracking numbers. When a parcel was delivered is
 *     kept for the stores in SHOPIFY_DELIVERY_STORES (shopify.deliveries.js), if Shopify knows it.
 *   - Checkouts, carts and browsing: from integration/storefront, only for the stores and websites
 *     switched on in the server settings. Each brand's switching on is checked (readiness).
 *   - CRM: leads keep status, follow-up time and last activity (lead.model.js); incoming WhatsApp
 *     messages are stored once per message id. No date of birth or anniversary is stored anywhere.
 *
 * `availability`:
 *   available          the CRM sees this happen and can start a journey
 *   needs_integration  the event exists in Shopify (or a courier), but the CRM doesn't receive or
 *                      keep it yet; `needs` says what has to be built. Can't be switched on.
 *   no_data            the CRM has no such data. Can't be switched on.
 * Nothing here is ever simulated: an unavailable trigger never enrols anyone, in any mode.
 */
import { LEAD_STATUSES } from '#constants/leads.js';

export const TRIGGER_GROUPS = Object.freeze([
  { key: 'shopify', label: 'Shopify orders' },
  { key: 'shopping', label: 'Shopping on the website' },
  { key: 'crm', label: 'CRM' },
]);

export const AVAILABILITY = Object.freeze({
  AVAILABLE: 'available',
  NEEDS_INTEGRATION: 'needs_integration',
  NO_DATA: 'no_data',
});
const A = AVAILABILITY;

// Order statuses as Shopify reports them (lower case, shopify.mapper.js).
export const PAID_STATUSES = Object.freeze(['paid']);
export const REFUND_STATUSES = Object.freeze(['refunded', 'partially_refunded']);
export const SHIPPED_STATUSES = Object.freeze(['fulfilled', 'partial', 'partially_fulfilled']);

/**
 * subject: what a journey is about. 'order' (a Shopify order, sent to its customer), 'shopping' (a
 * checkout, cart or product view, sent to that person), 'lead' (a CRM lead) or 'message' (a lead's incoming WhatsApp message; the journey is about that lead).
 * categories: the template categories it may send. Order updates are utility; anything that
 * sells is marketing (needs valid marketing consent at every send).
 * config: the trigger's own settings (validated in automation.validation.js).
 */
export const TRIGGERS = Object.freeze([
  // ---- Shopify ----
  {
    key: 'order_created',
    group: 'shopify',
    subject: 'order',
    label: 'Order confirmation',
    description: 'A new order arrives from the brand’s Shopify store.',
    availability: A.AVAILABLE,
    categories: ['UTILITY'],
    quietHoursDefault: false,
    config: {},
  },
  {
    key: 'order_paid',
    group: 'shopify',
    subject: 'order',
    label: 'Payment confirmation',
    description: 'An order’s payment status becomes Paid.',
    availability: A.AVAILABLE,
    categories: ['UTILITY'],
    quietHoursDefault: false,
    config: {},
  },
  {
    key: 'cod_confirmation',
    group: 'shopify',
    subject: 'order',
    label: 'COD confirmation',
    description: 'Ask a cash-on-delivery buyer to confirm their order.',
    availability: A.NEEDS_INTEGRATION,
    needs:
      'The CRM doesn’t keep an order’s payment method, so it can’t tell a COD order from an unpaid prepaid one. Needs: keep payment_gateway_names (webhook) and paymentGatewayNames (catch-up) on the order, and a way to record the buyer’s answer.',
    categories: ['UTILITY'],
    quietHoursDefault: false,
    config: {},
  },
  {
    key: 'order_shipped',
    group: 'shopify',
    subject: 'order',
    label: 'Order shipped',
    description: 'An order is marked fulfilled (or partly fulfilled) in Shopify.',
    availability: A.AVAILABLE,
    note: 'Tracking numbers and links aren’t kept by the CRM, so the message can’t include them.',
    categories: ['UTILITY'],
    quietHoursDefault: false,
    config: {},
  },
  {
    key: 'out_for_delivery',
    group: 'shopify',
    subject: 'order',
    label: 'Out for delivery',
    description: 'The courier has the parcel out for delivery today.',
    availability: A.NEEDS_INTEGRATION,
    needs:
      'Shopify only knows this when the courier or shipping app posts tracking events. Needs: the fulfillment events webhook (FULFILLMENT_EVENTS_CREATE) or a courier integration, stored per order.',
    categories: ['UTILITY'],
    quietHoursDefault: true,
    config: {},
  },
  {
    key: 'order_delivered',
    group: 'shopify',
    subject: 'order',
    label: 'Order delivered',
    description: 'Every parcel of the order is marked delivered in Shopify.',
    availability: A.AVAILABLE,
    note: 'Needs the store’s deliveries (SHOPIFY_DELIVERY_STORES on the server), and Shopify must know about them: it follows some couriers by itself, for the others someone presses “Mark as delivered” on the order. Until then nobody gets this message.',
    categories: ['UTILITY'],
    quietHoursDefault: true,
    config: {},
  },
  {
    key: 'order_cancelled',
    group: 'shopify',
    subject: 'order',
    label: 'Cancellation',
    description: 'An order is cancelled in Shopify.',
    availability: A.AVAILABLE,
    categories: ['UTILITY'],
    quietHoursDefault: false,
    config: {},
  },
  {
    key: 'order_refunded',
    group: 'shopify',
    subject: 'order',
    label: 'Refund',
    description: 'An order’s payment status becomes Refunded or Partly refunded.',
    availability: A.AVAILABLE,
    categories: ['UTILITY'],
    quietHoursDefault: false,
    config: {},
  },
  {
    key: 'post_purchase_feedback',
    group: 'shopify',
    subject: 'order',
    label: 'Post-purchase feedback',
    description: 'Ask for feedback a set number of days after the order ships.',
    availability: A.AVAILABLE,
    note: 'Counts from shipping, because the CRM isn’t told when the parcel is delivered.',
    categories: ['MARKETING', 'UTILITY'],
    quietHoursDefault: true,
    config: { delayDays: { min: 1, max: 60, default: 7 } },
  },
  {
    key: 'repeat_purchase',
    group: 'shopify',
    subject: 'order',
    label: 'Cross-sell and repeat purchase',
    description:
      'Suggest something new after a paid order, at once or a set number of days later, unless they ordered again.',
    availability: A.AVAILABLE,
    categories: ['MARKETING'],
    quietHoursDefault: true,
    config: { delayDays: { min: 0, max: 365, default: 30 } },
  },
  {
    key: 'win_back',
    group: 'shopify',
    subject: 'order',
    label: 'Win-back',
    description: 'A customer hasn’t ordered for a set number of days since their last paid order.',
    availability: A.AVAILABLE,
    note: 'Also reaches people who ordered before this was switched on, on the day they reach that number of days. Nobody who passed it earlier gets a message.',
    categories: ['MARKETING'],
    quietHoursDefault: true,
    config: { inactiveDays: { min: 7, max: 365, default: 60 } },
  },

  // ---- Shopping that hasn't become an order (automation.shopping.js) ----
  {
    key: 'abandoned_checkout',
    group: 'shopping',
    subject: 'shopping',
    label: 'Abandoned checkout recovery',
    description: 'Someone entered their details at the checkout and didn’t finish. Stops when they buy.',
    availability: A.AVAILABLE,
    note: 'Needs the store’s checkouts (WhatsApp → Automations → Shopping reminders shows whether they arrive). Giving a phone number at the checkout is not consent: people without WhatsApp marketing consent are skipped.',
    categories: ['MARKETING'],
    quietHoursDefault: true,
    config: { delayMinutes: { min: 10, max: 1440, default: 30 } },
  },
  {
    key: 'cart_reminder',
    group: 'shopping',
    subject: 'shopping',
    label: 'Add-to-cart reminder',
    description: 'Someone we know left products in their cart. Stops when they buy or empty it.',
    availability: A.AVAILABLE,
    note: 'Needs the shopping pixel on the website. Only people who are signed in, or used the checkout on that browser before, can be known; other visitors never get a message.',
    categories: ['MARKETING'],
    quietHoursDefault: true,
    config: { delayMinutes: { min: 5, max: 1440, default: 60 } },
  },
  {
    key: 'browse_reminder',
    group: 'shopping',
    subject: 'shopping',
    label: 'Product browsing reminder',
    description: 'Someone we know looked at a product and left without adding it. At most once a day.',
    availability: A.AVAILABLE,
    note: 'Needs the shopping pixel on the website. Only people who are signed in, or used the checkout on that browser before, can be known; other visitors never get a message.',
    categories: ['MARKETING'],
    quietHoursDefault: true,
    config: { delayMinutes: { min: 10, max: 1440, default: 120 } },
  },

  // ---- CRM ----
  {
    key: 'lead_created',
    group: 'crm',
    subject: 'lead',
    label: 'New lead',
    description: 'A new enquiry becomes a lead (not History imports).',
    availability: A.AVAILABLE,
    categories: ['UTILITY', 'MARKETING'],
    quietHoursDefault: true,
    config: {},
  },
  {
    key: 'lead_follow_up',
    group: 'crm',
    subject: 'lead',
    label: 'Lead follow-up',
    description:
      'Before a lead’s scheduled follow-up call. Cancelled if the follow-up moves or the lead closes.',
    availability: A.AVAILABLE,
    categories: ['UTILITY', 'MARKETING'],
    quietHoursDefault: true,
    config: { minutesBefore: { min: 0, max: 2880, default: 60 } },
  },
  {
    key: 'lead_status_changed',
    group: 'crm',
    subject: 'lead',
    label: 'Lead status change',
    description: 'A lead moves to one of the chosen statuses.',
    availability: A.AVAILABLE,
    categories: ['UTILITY', 'MARKETING'],
    quietHoursDefault: true,
    config: { toStatuses: { values: Object.values(LEAD_STATUSES) } },
  },
  {
    key: 'lead_inactive',
    group: 'crm',
    subject: 'lead',
    label: 'Inactive lead re-engagement',
    description: 'An open lead with no activity for a set number of days.',
    availability: A.AVAILABLE,
    categories: ['MARKETING'],
    quietHoursDefault: true,
    config: { inactiveDays: { min: 3, max: 180, default: 14 } },
  },
  {
    key: 'customer_birthday',
    group: 'crm',
    subject: 'lead',
    label: 'Customer birthday',
    description: 'On the customer’s birthday.',
    availability: A.NO_DATA,
    needs:
      'No date of birth is stored on leads, customers or audience contacts. Needs: a field captured with the customer’s agreement (website or store form) before this can work.',
    categories: ['MARKETING'],
    quietHoursDefault: true,
    config: {},
  },
  {
    key: 'customer_anniversary',
    group: 'crm',
    subject: 'lead',
    label: 'Customer anniversary',
    description: 'On the customer’s anniversary.',
    availability: A.NO_DATA,
    needs: 'No anniversary date is stored anywhere in the CRM. Needs the same as birthdays.',
    categories: ['MARKETING'],
    quietHoursDefault: true,
    config: {},
  },
  {
    key: 'whatsapp_keyword',
    group: 'crm',
    subject: 'message',
    label: 'Incoming WhatsApp keyword',
    description: 'A customer’s WhatsApp message matches a keyword (stop requests never count).',
    availability: A.AVAILABLE,
    categories: ['UTILITY', 'MARKETING'],
    quietHoursDefault: false,
    config: { keywords: { max: 20 }, match: { values: ['exact', 'contains'] } },
  },
]);

export const TRIGGER_KEYS = Object.freeze(TRIGGERS.map((trigger) => trigger.key));
export const triggerInfo = (key) => TRIGGERS.find((trigger) => trigger.key === key) ?? null;
export const isAvailable = (key) => triggerInfo(key)?.availability === A.AVAILABLE;

/** The trigger's config with its defaults filled in (unknown keys dropped). */
export function triggerConfig(key, config = {}) {
  const info = triggerInfo(key);
  const out = {};
  for (const [name, spec] of Object.entries(info?.config ?? {})) {
    const value = config?.[name];
    if ('default' in spec) {
      const number = value === null || value === '' ? NaN : Number(value);
      out[name] = Number.isFinite(number)
        ? Math.min(spec.max, Math.max(spec.min, Math.round(number)))
        : spec.default;
    } else if (name === 'keywords') {
      out.keywords = [
        ...new Set(
          (Array.isArray(value) ? value : [])
            .map((word) => String(word).trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 60))
            .filter(Boolean),
        ),
      ].slice(0, spec.max);
    } else if (spec.values) {
      if (Array.isArray(value)) out[name] = value.filter((item) => spec.values.includes(item));
      else out[name] = spec.values.includes(value) ? value : spec.values[0];
    }
  }
  return out;
}

/** The public catalog for the builder and the dashboard. */
export const triggerCatalog = () =>
  TRIGGERS.map(
    ({
      key,
      group,
      subject,
      label,
      description,
      availability,
      needs,
      note,
      categories,
      quietHoursDefault,
      config,
    }) => ({
      key,
      group,
      subject,
      label,
      description,
      availability,
      needs: needs ?? null,
      note: note ?? null,
      categories,
      quietHoursDefault,
      config,
    }),
  );
