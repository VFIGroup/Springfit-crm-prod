/**
 * Online store orders as staff see them: on a customer's page, and as a "Bought online" note on
 * a lead with the same phone number. No contact details: those stay on the customer.
 */
import { ApiError } from '#utils/api-error.js';
import { Customer } from './customer.model.js';
import { Order } from './order.model.js';

/** "springfit-x.myshopify.com", "123" -> the order's page in Shopify admin. */
export const shopifyAdminUrl = (store, shopifyId) =>
  `https://admin.shopify.com/store/${String(store).replace(/\.myshopify\.com$/, '')}/orders/${shopifyId}`;

export function toOrderDTO(order) {
  return {
    id: String(order._id),
    number: order.number,
    brand: order.brand,
    store: order.store,
    customerId: order.customer ? String(order.customer._id ?? order.customer) : null,
    placedAt: order.placedAt,
    placedDay: order.placedDay,
    financialStatus: order.financialStatus,
    fulfillmentStatus: order.fulfillmentStatus,
    cancelled: Boolean(order.cancelledAt),
    total: order.total,
    currency: order.currency,
    flags: order.flags ?? [],
    adminUrl: shopifyAdminUrl(order.store, order.shopifyId),
    items: (order.items ?? []).map((item) => ({
      sku: item.sku,
      title: item.title,
      variant: item.variant,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      state: item.state,
      warranties: (item.warranties ?? []).map((warranty) =>
        warranty?.code
          ? { id: String(warranty._id), code: warranty.code }
          : { id: String(warranty), code: null },
      ),
    })),
  };
}

export async function customerOrders(_actor, customerId) {
  if (!(await Customer.exists({ _id: customerId }))) throw ApiError.notFound('Customer not found');
  const orders = await Order.find({ customer: customerId })
    .sort({ placedAt: -1 })
    .limit(200)
    .populate('items.warranties', 'code')
    .lean();
  return { orders: orders.map(toOrderDTO) };
}

/**
 * The online purchases of whoever has this phone (a lead's phoneHash): the last few orders of the
 * matching customer, as { number, day, brand, total, cancelled, customerId }. Empty when none.
 */
export async function purchasesForPhoneHash(phoneHash) {
  if (!phoneHash) return [];
  const customer = await Customer.findOne({ $or: [{ phoneHash }, { altPhoneHash: phoneHash }] })
    .select('_id')
    .lean();
  if (!customer) return [];
  const orders = await Order.find({ customer: customer._id })
    .select('number placedDay brand total cancelledAt')
    .sort({ placedAt: -1 })
    .limit(5)
    .lean();
  return orders.map((order) => ({
    number: order.number,
    day: order.placedDay,
    brand: order.brand,
    total: order.total,
    cancelled: Boolean(order.cancelledAt),
    customerId: String(customer._id),
  }));
}
