/**
 * Turns a Shopify order, from a webhook (REST JSON, snake_case) or the Admin API (GraphQL),
 * into one plain shape that shopify.orders.js applies:
 *
 *   { shopifyId, number, placedAt, updatedAt, cancelledAt, financialStatus, fulfillmentStatus,
 *     total, currency, contact: { name, phone, altPhone, email, address, city, state, pincode },
 *     items: [{ lineId, sku, title, variant, quantity, unitPrice }] }
 *
 * Phones: the first Indian number among billing, shipping, order and customer phone is the main
 * one (any valid number if none is Indian); a second, different number becomes the alternate.
 * It must be the same check createCustomerRecord makes: placeholders typed at the checkout (one
 * digit ten times) count as no phone, or the order would be refused instead of kept.
 */
import { normalizeEmail } from '#utils/contact.js';
import { normalizeCustomerPhone } from '#utils/phone.js';
import { buyerOf, isForSomeoneElse, isTheirs } from './shopify.buyer.js';

const text = (value, max) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, max);

const amount = (value) => {
  const number = Number.parseFloat(value);
  return Number.isFinite(number) && number >= 0 ? Math.round(number * 100) / 100 : null;
};

const date = (value) => {
  const parsed = value ? new Date(value) : null;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : null;
};

/** "gid://shopify/LineItem/123" or 123 -> "123". */
const numericId = (value) => {
  const match = String(value ?? '').match(/(\d+)$/);
  return match ? match[1] : String(value ?? '');
};

const lower = (value, fallback) => (value ? String(value).toLowerCase() : fallback);

function pickPhones(candidates) {
  const valid = [];
  for (const raw of candidates) {
    const e164 = raw ? normalizeCustomerPhone(String(raw).replace(/^'+/, '')) : null;
    if (e164 && !valid.includes(e164)) valid.push(e164);
  }
  const indian = valid.filter((phone) => phone.startsWith('+91'));
  const ordered = [...indian, ...valid.filter((phone) => !phone.startsWith('+91'))];
  return { phone: ordered[0] ?? null, altPhone: ordered[1] ?? null };
}

function addressOf(address) {
  if (!address) return {};
  const line = [address.address1, address.address2]
    .map((part) => text(part, 150))
    .filter(Boolean)
    .join(', ');
  const pincode = String(address.zip ?? '')
    .replace(/\D/g, '')
    .slice(0, 6);
  return {
    name: text(
      address.name ??
        [address.first_name ?? address.firstName, address.last_name ?? address.lastName]
          .filter(Boolean)
          .join(' '),
      120,
    ),
    address: text(line, 300),
    city: text(address.city, 80),
    state: text(address.province, 80),
    pincode: pincode.length === 6 ? pincode : '',
  };
}

function contactOf({ billing, shipping, phones, emails, customerName }) {
  const bill = addressOf(billing);
  const ship = addressOf(shipping);
  const where = bill.address || bill.city ? bill : ship;
  const email = emails
    .map((value) => normalizeEmail(value ?? ''))
    .find((value) => value && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
  return {
    name: bill.name || ship.name || text(customerName, 120) || '',
    ...pickPhones(phones),
    email: email ?? '',
    address: where.address ?? '',
    city: where.city ?? '',
    state: where.state ?? '',
    pincode: where.pincode ?? '',
  };
}

/** A webhook body (orders/create, orders/updated, orders/paid, orders/cancelled…). */
export function fromWebhook(order) {
  const customer = order.customer ?? {};
  return {
    shopifyId: numericId(order.id),
    number: text(order.name || `#${order.order_number ?? order.id}`, 40),
    placedAt: date(order.processed_at) ?? date(order.created_at) ?? new Date(),
    updatedAt: date(order.updated_at) ?? date(order.created_at) ?? new Date(),
    cancelledAt: date(order.cancelled_at),
    financialStatus: lower(order.financial_status, 'pending'),
    fulfillmentStatus: lower(order.fulfillment_status, 'unfulfilled'),
    total: amount(order.current_total_price ?? order.total_price) ?? 0,
    currency: text(order.currency || 'INR', 3),
    contact: contactOf({
      billing: order.billing_address,
      shipping: order.shipping_address,
      phones: [
        order.billing_address?.phone,
        order.shipping_address?.phone,
        order.phone,
        customer.phone,
        customer.default_address?.phone,
      ],
      emails: [order.email, order.contact_email, customer.email],
      customerName: [customer.first_name, customer.last_name].filter(Boolean).join(' '),
    }),
    buyer: buyerOf({
      orderPhone: order.phone,
      customerPhone: customer.phone,
      customerName: [customer.first_name, customer.last_name].filter(Boolean).join(' '),
      billing: { name: addressOf(order.billing_address).name, phone: order.billing_address?.phone },
      delivery: { name: addressOf(order.shipping_address).name, phone: order.shipping_address?.phone },
    }),
    items: (order.line_items ?? []).map((line) => ({
      lineId: numericId(line.id),
      sku: text(line.sku, 80),
      title: text(line.title || line.name, 250),
      variant: text(line.variant_title, 120),
      quantity: Math.max(0, Number(line.current_quantity ?? line.quantity) || 0),
      unitPrice: amount(line.price),
    })),
  };
}

/** The fields shopify.sync.js asks for; fromGraphql reads exactly these. */
export const ORDER_FIELDS = `
  id legacyResourceId name createdAt processedAt updatedAt cancelledAt
  displayFinancialStatus displayFulfillmentStatus
  currentTotalPriceSet { shopMoney { amount currencyCode } }
  phone email
  customer { displayName }
  billingAddress { name firstName lastName address1 address2 city province zip phone }
  shippingAddress { name firstName lastName address1 address2 city province zip phone }
  lineItems(first: 30) {
    pageInfo { hasNextPage endCursor }
    nodes { id sku title name variantTitle quantity currentQuantity originalUnitPriceSet { shopMoney { amount } } }
  }
`;

export function fromGraphqlLine(line) {
  return {
    lineId: numericId(line.id),
    sku: text(line.sku, 80),
    title: text(line.title || line.name, 250),
    variant: text(line.variantTitle, 120),
    quantity: Math.max(0, Number(line.currentQuantity ?? line.quantity) || 0),
    unitPrice: amount(line.originalUnitPriceSet?.shopMoney?.amount),
  };
}

/** An order node from the Admin API (GraphQL). */
export function fromGraphql(order) {
  const money = order.currentTotalPriceSet?.shopMoney ?? {};
  return {
    shopifyId: String(order.legacyResourceId ?? numericId(order.id)),
    number: text(order.name, 40),
    placedAt: date(order.processedAt) ?? date(order.createdAt) ?? new Date(),
    updatedAt: date(order.updatedAt) ?? date(order.createdAt) ?? new Date(),
    cancelledAt: date(order.cancelledAt),
    financialStatus: lower(order.displayFinancialStatus, 'pending'),
    fulfillmentStatus: lower(order.displayFulfillmentStatus, 'unfulfilled'),
    total: amount(money.amount) ?? 0,
    currency: text(money.currencyCode || 'INR', 3),
    contact: contactOf({
      billing: order.billingAddress,
      shipping: order.shippingAddress,
      phones: [order.billingAddress?.phone, order.shippingAddress?.phone, order.phone],
      emails: [order.email],
      customerName: order.customer?.displayName,
    }),
    buyer: buyerOf({
      orderPhone: order.phone,
      customerName: order.customer?.displayName,
      billing: { name: addressOf(order.billingAddress).name, phone: order.billingAddress?.phone },
      delivery: { name: addressOf(order.shippingAddress).name, phone: order.shippingAddress?.phone },
    }),
    items: (order.lineItems?.nodes ?? []).map(fromGraphqlLine),
  };
}

// ---- Checkouts (shopping reminders, ../storefront) ----

/** "gid://shopify/Product/1" or 1 -> "1"; null when there is none (a custom line). */
const idOrNull = (value) => String(value ?? '').match(/(\d+)$/)?.[1] ?? null;

/** The token in a recovery link (".../checkouts/ac/<token>/recover?key=…"), or null. */
const linkToken = (link) => String(link ?? '').match(/\/checkouts\/(?:ac\/)?([^/?#]+)\/recover/)?.[1] ?? null;

/** A cart token without the key Shopify may add to it ("<token>?key=…"), or null. */
export const cartTokenOf = (value) => text(value, 200).split('?')[0] || null;

/**
 * A checkouts/create or checkouts/update body. `buyer.phone` is null until it is surely the buyer's.
 * Since API 2026-04 it has no id (`shopifyId` is null then): only its token names it. `cartToken` is
 * what the Admin API's copy (no token) and the order have too: both links, and the order, carry it.
 */
export function checkoutFromWebhook(checkout) {
  const customer = checkout.customer ?? {};
  const startedAt = date(checkout.created_at) ?? new Date();
  // The contact is a phone number or an email address: with both, Shopify may have added the number.
  const contactTyped = Boolean(checkout.phone) && !checkout.email;
  const buyer = buyerOf({
    orderPhone: checkout.phone,
    contactTyped,
    customerPhone: customer.phone,
    customerName: [customer.first_name, customer.last_name].filter(Boolean).join(' '),
    billing: { name: addressOf(checkout.billing_address).name, phone: checkout.billing_address?.phone },
    delivery: { name: addressOf(checkout.shipping_address).name, phone: checkout.shipping_address?.phone },
  });
  return {
    shopifyId: idOrNull(checkout.id),
    token: text(checkout.token, 200) || null,
    cartToken: linkToken(checkout.abandoned_checkout_url) ?? cartTokenOf(checkout.cart_token),
    customerId: idOrNull(customer.id),
    startedAt,
    activityAt: date(checkout.updated_at) ?? startedAt,
    completedAt: date(checkout.completed_at),
    total: amount(checkout.total_price) ?? 0,
    currency: text(checkout.currency || checkout.presentment_currency || 'INR', 3),
    recoveryUrl: checkout.abandoned_checkout_url ?? null,
    buyer,
    byContact: contactTyped && isTheirs(buyer, checkout.phone),
    items: (checkout.line_items ?? []).slice(0, 30).map((line) => ({
      productId: idOrNull(line.product_id),
      variantId: idOrNull(line.variant_id),
      title: text(line.title || line.name, 250),
      variant: text(line.variant_title, 120),
      quantity: Math.max(1, Number(line.quantity) || 1),
      price: amount(line.price),
    })),
  };
}

const ADDRESS = 'name firstName lastName phone';
/** The fields the catch-up asks for. `withLink` needs all four protected customer fields approved. */
export const checkoutFields = (withLink) => `
  id createdAt updatedAt completedAt ${withLink ? 'abandonedCheckoutUrl' : ''}
  totalPriceSet { shopMoney { amount currencyCode } }
  customer { id firstName lastName defaultPhoneNumber { phoneNumber } }
  billingAddress { ${ADDRESS} }
  shippingAddress { ${ADDRESS} }
  lineItems(first: 30) {
    nodes { title variantTitle quantity originalUnitPriceSet { shopMoney { amount } } product { id } variant { id } }
  }
`;

/**
 * An abandonedCheckouts node from the Admin API (it has no token: the webhook brings that). Its
 * createdAt is when Shopify listed the checkout, which can be after it began.
 */
export function checkoutFromGraphql(node) {
  const customer = node.customer ?? {};
  const startedAt = date(node.createdAt) ?? new Date();
  const people = {
    customerPhone: customer.defaultPhoneNumber?.phoneNumber,
    customerName: [customer.firstName, customer.lastName].filter(Boolean).join(' '),
    billing: { name: addressOf(node.billingAddress).name, phone: node.billingAddress?.phone },
    delivery: { name: addressOf(node.shippingAddress).name, phone: node.shippingAddress?.phone },
  };
  const buyer = buyerOf(people);
  return {
    shopifyId: numericId(node.id),
    token: null,
    cartToken: linkToken(node.abandonedCheckoutUrl),
    customerId: idOrNull(customer.id),
    startedAt,
    activityAt: date(node.updatedAt) ?? startedAt,
    completedAt: date(node.completedAt),
    total: amount(node.totalPriceSet?.shopMoney?.amount) ?? 0,
    currency: text(node.totalPriceSet?.shopMoney?.currencyCode || 'INR', 3),
    recoveryUrl: node.abandonedCheckoutUrl ?? null,
    buyer,
    // The list can't show what was typed as the contact. What it can prove either way:
    customersOwn: isTheirs(buyer, people.customerPhone),
    forSomeoneElse: isForSomeoneElse(people),
    items: (node.lineItems?.nodes ?? []).map((line) => ({
      productId: idOrNull(line.product?.id),
      variantId: idOrNull(line.variant?.id),
      title: text(line.title, 250),
      variant: text(line.variantTitle, 120),
      quantity: Math.max(1, Number(line.quantity) || 1),
      price: amount(line.originalUnitPriceSet?.shopMoney?.amount),
    })),
  };
}
