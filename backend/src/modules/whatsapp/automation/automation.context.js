/**
 * What a journey knows about its person at the moment a step runs: the records (lead, or order and
 * customer), the values a template's blanks are filled from, the values conditions look at, the
 * consent check, and whether the trigger still applies (a shipped message for an order cancelled
 * meanwhile is never sent).
 *
 * Everything is read fresh from the CRM each time; nothing from the trigger is trusted later.
 * Consent and the do-not-contact list are the Audience module's (consent.service.js
 * marketing-consent.js): automations keep no consent records of their own.
 */
import { CROSS_SELL, SUGGESTING_TRIGGERS } from '#constants/cross-sell.js';
import { LEAD_BRANDS } from '#constants/leads.js';
import { UNNAMED_CUSTOMER } from '#constants/service.js';
import { checkMarketingConsent } from '#modules/audience/marketing-consent.js';
import { AudienceContact } from '#modules/audience/audience.model.js';
import { Customer } from '#modules/customer/customer.model.js';
import { Order } from '#modules/customer/order.model.js';
import { orderPhone } from '#modules/customer/order-phone.js';
import { Lead } from '#modules/lead/lead.model.js';
import { User } from '#modules/user/user.model.js';
import { WhatsAppConversation, WhatsAppMessage } from '../whatsapp.model.js';
import { SHOPPING_SOURCES, sourceValues, SUGGESTION_SOURCES, VARIABLE_SOURCES } from '../template-fields.js';
import {
  loadShoppingSubject,
  shoppingConditions,
  shoppingRecipient,
  shoppingValues,
} from './automation.shopping.js';
import { PAID_STATUSES, REFUND_STATUSES, SHIPPED_STATUSES } from './automation.triggers.js';

const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key ?? '';
const firstName = (name) =>
  String(name ?? '')
    .trim()
    .split(/\s+/)[0] ?? '';
const oneLine = (value, max = 300) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
const rupees = (amount) => (Number.isFinite(amount) ? `₹${Math.round(amount).toLocaleString('en-IN')}` : '');
const day = (date) =>
  date
    ? new Date(date).toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'Asia/Kolkata',
      })
    : '';

/**
 * The fields a blank can be filled from (the Template service's, without the person sending), and
 * the journeys each makes sense for.
 */
export const AUTOMATION_VARIABLE_SOURCES = Object.freeze([
  ...VARIABLE_SOURCES.filter((source) => !source.key.startsWith('sender.')).map((source) => ({
    ...source,
    subjects:
      source.group === 'Order' || source.key === 'lead.interest'
        ? ['lead', 'order', 'message']
        : ['lead', 'order', 'message', 'shopping'],
    // For order journeys, order.* is the order that started the journey.
    ...(source.group === 'Order' &&
      source.key.startsWith('order.') && {
        orderLabel: source.label.replace('Latest order', 'This order’s'),
      }),
  })),
  ...SHOPPING_SOURCES.map((source) => ({ ...source, subjects: ['shopping'] })),
  // Only these triggers and brands (automation.suggest.js).
  ...SUGGESTION_SOURCES.map((source) => ({
    ...source,
    subjects: ['order'],
    triggers: SUGGESTING_TRIGGERS,
    brands: Object.keys(CROSS_SELL),
  })),
]);

const LEAD_FIELDS =
  'name brand phoneEnc phoneHash phoneMasked city pincode interest status isOpen isHistory source leadType assignedTo nextFollowUpAt lastActivityAt statusChangedAt receivedAt sale customer';

/**
 * The journey's records, or null when they're gone: { kind, brand, lead?, order?, customer? }.
 * For an order journey the person is the order's customer; a shopping journey's is automation.shopping.js.
 */
export async function loadSubject(run) {
  if (run.subject === 'lead') {
    const lead = run.lead ? await Lead.findById(run.lead).select(LEAD_FIELDS).lean() : null;
    return lead ? { kind: 'lead', brand: lead.brand, lead } : null;
  }
  if (run.subject === 'shopping') return loadShoppingSubject(run);
  const order = run.order ? await Order.findById(run.order).lean() : null;
  if (!order) return null;
  const customer = order.customer
    ? await Customer.findById(order.customer)
        .select(
          'name phoneEnc phoneHash phoneMasked altPhoneEnc altPhoneHash altPhoneMasked city pincode lead brands',
        )
        .lean()
    : null;
  return { kind: 'order', brand: order.brand, order, customer };
}

/** Who gets the message: { brand, phoneHash, phoneEnc, phoneMasked, leadId, customerId, name } or null. */
export function recipientOf(subject) {
  if (!subject) return null;
  if (subject.kind === 'lead') {
    const { lead } = subject;
    if (!lead.phoneEnc || !lead.phoneHash) return null;
    return {
      brand: lead.brand,
      phoneHash: lead.phoneHash,
      phoneEnc: lead.phoneEnc,
      phoneMasked: lead.phoneMasked,
      leadId: lead._id,
      customerId: lead.customer ?? null,
      name: lead.name,
    };
  }
  if (subject.kind === 'shopping') return shoppingRecipient(subject);
  const { customer, order } = subject;
  const phone = orderPhone(order, customer);
  if (phone.issue) return null;
  return {
    brand: order.brand,
    phoneHash: phone.phoneHash,
    phoneEnc: phone.phoneEnc,
    phoneMasked: phone.phoneMasked,
    // The buyer may be another person than the customer the order was filed under.
    leadId: phone.main && phone.named ? (customer.lead ?? null) : null,
    customerId: customer._id,
    name: phone.named ? customer.name : '',
  };
}

/** Why recipientOf() found nobody (a skip reason). */
export const noRecipientReason = (subject) =>
  (subject?.kind === 'order' && orderPhone(subject.order, subject.customer).issue) || 'no_phone';

/** Values for the template's blanks (the same keys as the Template service's fields). */
export async function templateSources(subject) {
  if (subject.kind === 'lead') return sourceValues(subject.lead, null);
  const { order, customer } = subject;
  const known = customer?.name === UNNAMED_CUSTOMER ? '' : customer?.name;
  // An order's buyer may be another person than its customer: no name or city rather than a wrong one.
  const theirs = subject.kind !== 'order' || Boolean(orderPhone(order, customer).named);
  const name = theirs ? known || subject.record?.name : '';
  const owner = customer?.lead ? await Lead.findById(customer.lead).select('assignedTo sale').lean() : null;
  const staff = owner?.assignedTo ? await User.findById(owner.assignedTo).select('name').lean() : null;
  const person = {
    'lead.name': oneLine(name, 100),
    'lead.first_name': oneLine(firstName(name), 60),
    'lead.city': theirs ? oneLine(customer?.city, 60) : '',
    'lead.pincode': theirs ? oneLine(customer?.pincode, 10) : '',
    'lead.interest': '',
    'brand.name': brandLabel(subject.brand),
    'staff.name': oneLine(staff?.name, 100),
    'staff.first_name': oneLine(firstName(staff?.name), 60),
  };
  if (subject.kind === 'shopping') {
    const { 'shop.link': link, ...values } = shoppingValues(subject);
    return {
      ...person,
      ...Object.fromEntries(Object.entries(values).map(([key, value]) => [key, oneLine(value)])),
      'shop.link': link,
    };
  }
  const items = (order.items ?? [])
    .filter((item) => item.quantity > 0)
    .map((item) => `${item.title}${item.quantity > 1 ? ` x${item.quantity}` : ''}`);
  return {
    ...person,
    'order.number': oneLine(order.number, 40),
    'order.total': rupees(order.total),
    'order.items': oneLine(items.join(', ')),
    'order.date': day(order.placedAt),
    'sale.total': owner?.sale ? rupees(owner.sale.total) : '',
    'sale.items': '',
  };
}

/** Has the person written to the brand on WhatsApp since `since`? */
async function repliedSince(brand, phoneHash, since) {
  if (!phoneHash) return false;
  const chats = await WhatsAppConversation.find({ brand, phoneHash }).select('_id lastInboundAt').lean();
  const recent = chats.filter((chat) => chat.lastInboundAt && chat.lastInboundAt > since);
  if (recent.length === 0) return false;
  return Boolean(
    await WhatsAppMessage.exists({
      conversation: { $in: recent.map((chat) => chat._id) },
      direction: 'in',
      at: { $gt: since },
    }),
  );
}

/** The values conditions compare (only those the condition needs are worked out). */
export async function conditionValues(subject, run, field) {
  const recipient = recipientOf(subject);
  if (field === 'contact.marketing_consent') {
    if (!recipient) return { [field]: false };
    return {
      [field]: (await checkMarketingConsent({ brand: recipient.brand, phoneHash: recipient.phoneHash }))
        .allowed,
    };
  }
  if (field === 'contact.replied') {
    return {
      [field]: await repliedSince(subject.brand, recipient?.phoneHash, run.createdAt ?? run.event?.at),
    };
  }
  if (subject.kind === 'shopping') return shoppingConditions(subject, field);
  if (subject.kind === 'lead') {
    const { lead } = subject;
    return {
      'lead.status': lead.status,
      'lead.source': lead.source,
      'lead.city': lead.city ?? '',
      'lead.lead_type': lead.leadType,
      'lead.assigned': Boolean(lead.assignedTo),
    };
  }
  const { order, customer } = subject;
  const values = {
    'order.total': order.total,
    'order.financial_status': order.financialStatus,
    'order.fulfillment_status': order.fulfillmentStatus,
    'order.cancelled': Boolean(order.cancelledAt),
    'order.items': (order.items ?? []).map((item) => item.title).join(', '),
    'customer.city': customer?.city ?? '',
  };
  if (field === 'customer.order_count') {
    values[field] = customer
      ? await Order.countDocuments({ customer: customer._id, brand: order.brand, cancelledAt: null })
      : 0;
  }
  if (field === 'customer.ordered_again') {
    values[field] = await orderedAgain(subject);
  }
  return values;
}

/**
 * May this brand send a template of this category to this number now? Null when it may, else a
 * skip reason. The do-not-contact list blocks everything; marketing also needs valid consent and
 * no opt-out (marketing-consent.js, the same rule as campaigns and staff sends).
 * Utility messages still go to people who stopped marketing (they asked for order updates).
 */
export async function eligibility({ brand, phoneHash, category }) {
  if (!phoneHash) return 'no_phone';
  const contact = await AudienceContact.findOne({ brand, phoneHash })
    .select('suppression.active whatsappCapable')
    .lean();
  if (contact?.suppression?.active) return 'suppressed';
  if (contact && contact.whatsappCapable === false) return 'not_whatsapp';
  if (String(category).toUpperCase() === 'MARKETING') return marketingSkip({ brand, phoneHash });
  return null;
}

/**
 * The Audience module's consent interface (marketing-consent.js, docs/whatsapp-audience.md →
 * "Consent for automations"), read fresh on every call. Null when marketing may go out now, else the
 * skip reason (suppressed, opted_out, no_consent, no_phone).
 */
export async function marketingSkip({ brand, phoneHash }) {
  const check = await checkMarketingConsent({ brand, phoneHash });
  if (check.allowed) return null;
  return check.reason === 'invalid_number' ? 'no_phone' : check.reason;
}

/** After these a sequence ends for the person (consent contract rule 5); no_consent only skips. */
export const ENDS_JOURNEY = Object.freeze(['opted_out', 'suppressed']);

/**
 * Does the trigger still apply when a message is due? Null when it does, else why not. E.g. a
 * shipped notice for an order cancelled since, a follow-up reminder whose call moved, a re-engagement
 * for a lead someone has worked since.
 */
export function stillApplies(run, subject) {
  if (!subject) return 'The lead, order or cart no longer exists.';
  if (subject.kind === 'shopping') return null; // needs queries: shoppingStops, in the runner
  const data = run.event?.data ?? {};
  if (subject.kind === 'order') {
    const { order } = subject;
    const cancelled = Boolean(order.cancelledAt);
    switch (run.trigger) {
      case 'order_created':
      case 'order_paid':
      case 'order_shipped':
      case 'post_purchase_feedback':
        if (cancelled) return 'The order was cancelled.';
        if (
          run.trigger === 'order_paid' &&
          !PAID_STATUSES.includes(order.financialStatus) &&
          !REFUND_STATUSES.includes(order.financialStatus)
        )
          return 'The order is no longer paid.';
        if (
          (run.trigger === 'order_shipped' || run.trigger === 'post_purchase_feedback') &&
          !SHIPPED_STATUSES.includes(order.fulfillmentStatus)
        )
          return 'The order is no longer marked shipped.';
        if (run.trigger === 'post_purchase_feedback' && REFUND_STATUSES.includes(order.financialStatus))
          return 'The order was refunded.';
        return null;
      case 'order_cancelled':
        return cancelled ? null : 'The order is no longer cancelled.';
      case 'order_refunded':
        return REFUND_STATUSES.includes(order.financialStatus) ? null : 'The order is no longer refunded.';
      case 'order_delivered':
        if (cancelled || order.financialStatus === 'refunded') return 'The order was cancelled or refunded.';
        return order.deliveredAt ? null : 'The order is no longer marked delivered.';
      case 'repeat_purchase':
      case 'win_back':
        if (cancelled || REFUND_STATUSES.includes(order.financialStatus))
          return 'The order was cancelled or refunded.';
        return null; // "ordered again" is checked in the runner (needs a query)
      default:
        return null;
    }
  }
  const { lead } = subject;
  if (lead.isHistory) return 'The lead was moved to History.';
  switch (run.trigger) {
    case 'lead_follow_up': {
      if (!lead.isOpen) return 'The lead is closed.';
      const planned = data.followUpAt ? new Date(data.followUpAt).getTime() : null;
      if (!lead.nextFollowUpAt || new Date(lead.nextFollowUpAt).getTime() !== planned)
        return 'The follow-up moved or was cleared.';
      return null;
    }
    case 'lead_status_changed':
      return lead.status === data.to ? null : 'The lead moved to another status.';
    case 'lead_inactive': {
      if (!lead.isOpen) return 'The lead is closed.';
      const anchor = lead.lastActivityAt ?? lead.statusChangedAt ?? lead.receivedAt;
      if (data.anchor && anchor && new Date(anchor).getTime() !== new Date(data.anchor).getTime())
        return 'Someone worked on the lead since.';
      return null;
    }
    default:
      return null;
  }
}

/** Triggers about "since that order": a new one ends the journey (checked before every message). */
export const ENDS_ON_NEW_ORDER = Object.freeze(['repeat_purchase', 'win_back']);
// A sale staff record soon after an online order is usually that same order.
const OTHER_SALE_AFTER_MS = 7 * 86_400_000;

/**
 * For cross-sell and win-back: did they buy from the brand again after this order? By the customer it
 * is filed under or the buyer's own number, or a sale recorded on their lead (a shop, a phone order).
 */
export async function orderedAgain(subject) {
  if (subject?.kind !== 'order' || !subject.customer) return false;
  const { order, customer } = subject;
  const buyer = order.buyer?.phoneHash;
  const [ordered, sold] = await Promise.all([
    Order.exists({
      $or: [{ customer: customer._id }, ...(buyer ? [{ 'buyer.phoneHash': buyer }] : [])],
      brand: order.brand,
      _id: { $ne: order._id },
      placedAt: { $gt: order.placedAt },
      cancelledAt: null,
    }),
    Lead.exists({
      phoneHash: buyer ?? customer.phoneHash,
      brand: order.brand,
      'sale.at': { $gte: new Date(order.placedAt.getTime() + OTHER_SALE_AFTER_MS) },
    }),
  ]);
  return Boolean(ordered || sold);
}
