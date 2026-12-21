/**
 * Sales: marking a lead "Sale" records what was sold (products from the catalogue or typed,
 * quantity, price each, total), the buyer becomes a Customer (or is linked to the one with the same
 * number), and "My customers" lists the sales a person can see: a sales executive their own, a
 * manager their team's or region's, with totals.
 */
import { logger } from '#config/logger.js';
import { LEAD_STATUSES } from '#constants/leads.js';
import { PRODUCT_CATEGORIES } from '#constants/service.js';
import { Customer } from '#modules/customer/customer.model.js';
import {
  createCustomerRecord,
  fillBlanksUpdate,
  findCustomerByPhone,
} from '#modules/customer/customer.service.js';
import { Product } from '#modules/customer/product.model.js';
import { recordServiceEvent } from '#modules/service/service-event.model.js';
import { ApiError } from '#utils/api-error.js';
import { decryptField } from '#utils/field-encryption.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { escapeRegex } from '#utils/string.js';
import { LEAD_LIST_POPULATE, leadScopeFilter } from './lead.access.js';
import { Lead } from './lead.model.js';
import { toLeadDTO } from './lead.serializer.js';

const CATEGORY_LABELS = new Map(PRODUCT_CATEGORIES.map((item) => [item.key, item.label]));
const round = (value) => Math.round(value * 100) / 100;

/**
 * Checks the sale from the form against the catalogue: a chosen product must exist (its catalogue
 * name is used); a typed product is kept as typed. Returns { items, total } ready to save.
 */
export async function resolveSale(sale) {
  if (!sale?.items?.length) return null;
  const ids = sale.items.map((item) => item.productId).filter(Boolean);
  const products = ids.length
    ? await Product.find({ _id: { $in: ids } })
        .select('name')
        .lean()
    : [];
  const byId = new Map(products.map((product) => [String(product._id), product]));
  const items = sale.items.map((item) => {
    const product = item.productId ? byId.get(String(item.productId)) : null;
    if (item.productId && !product) {
      throw ApiError.badRequest('That product is no longer in the catalogue. Choose it again.', {
        code: 'PRODUCT_NOT_FOUND',
      });
    }
    return {
      product: product?._id ?? null,
      name: product?.name ?? item.name,
      size: item.size ?? '',
      quantity: item.quantity ?? 1,
      unitPrice: round(item.unitPrice),
    };
  });
  return { items, total: round(items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0)) };
}

/** True when two sales list the same products, quantities and prices. */
export const sameSale = (a, b) =>
  JSON.stringify(
    (a?.items ?? []).map(({ product, name, size, quantity, unitPrice }) => [
      String(product ?? ''),
      name,
      size,
      quantity,
      unitPrice,
    ]),
  ) ===
  JSON.stringify(
    (b?.items ?? []).map(({ product, name, size, quantity, unitPrice }) => [
      String(product ?? ''),
      name,
      size,
      quantity,
      unitPrice,
    ]),
  );

/** The sale as the lead's activity shows it. */
export const saleActivity = (sale) => ({
  items: sale.items.map(({ name, size, quantity, unitPrice }) => ({ name, size, quantity, unitPrice })),
  total: sale.total,
});

/**
 * After a lead is marked Sale: the buyer becomes a Customer (source "lead"), or the customer with
 * the same number gets this brand and any missing city/pincode/email. The purchase goes on their
 * timeline. Never throws: the sale is already saved, and a failure here is only logged.
 */
export async function linkSaleCustomer(actor, leadId) {
  try {
    const lead = await Lead.findById(leadId);
    if (!lead || lead.status !== LEAD_STATUSES.SALE || !lead.sale) return null;
    const phone = decryptField(lead.phoneEnc);
    const email = lead.emailEnc ? decryptField(lead.emailEnc) : null;
    let customer = await findCustomerByPhone(phone);
    let created = false;
    if (customer) {
      await Customer.updateOne(
        { _id: customer._id },
        fillBlanksUpdate(customer, { email, city: lead.city, pincode: lead.pincode }, lead.brand),
      );
    } else {
      try {
        customer = await createCustomerRecord(
          actor,
          {
            name: lead.name,
            phone,
            email,
            city: lead.city,
            pincode: lead.pincode,
            brands: lead.brand ? [lead.brand] : [],
            leadId: lead._id,
          },
          { source: 'lead' },
        );
        created = true;
      } catch (error) {
        // Someone added the same number a moment ago: use theirs.
        if (error.code !== 'CUSTOMER_EXISTS') throw error;
        customer = await findCustomerByPhone(phone);
      }
    }
    if (!customer) return null;
    if (created)
      await recordServiceEvent({
        customer: customer._id,
        type: 'customer_created',
        actor,
        data: { via: 'lead' },
      });
    await recordServiceEvent({
      customer: customer._id,
      type: 'lead_sale',
      actor,
      data: { leadId: String(lead._id), brand: lead.brand, ...saleActivity(lead.sale) },
    });
    await Lead.updateOne({ _id: lead._id }, { $set: { customer: customer._id } });
    return customer._id;
  } catch (error) {
    logger.warn({ err: error, leadId: String(leadId) }, 'linking a sale to a customer failed');
    return null;
  }
}

/**
 * Products for the Sale form: active ones of the lead's brand (all brands if it has none), matching
 * what was typed. Without a search the whole brand list comes back (for a dropdown).
 */
export async function saleProducts({ search, brand }) {
  const filter = { active: true };
  if (search) {
    const pattern = new RegExp(escapeRegex(search.trim()), 'i');
    filter.$or = [{ name: pattern }, { code: pattern }, { aliases: pattern }];
  }
  if (brand) filter.brand = brand;
  const products = await Product.find(filter)
    .select('name brand category size mrp sizes')
    .sort({ name: 1 })
    .limit(search ? 25 : 400)
    .lean();
  return {
    products: products.map((product) => ({
      id: String(product._id),
      name: product.name,
      brand: product.brand,
      category: CATEGORY_LABELS.get(product.category) ?? '',
      size: product.size || '',
      mrp: product.mrp ?? null,
      sizes: (product.sizes ?? [])
        .filter((item) => item.size)
        .map((item) => ({ size: item.size, price: item.price ?? item.mrp ?? null })),
    })),
  };
}

/**
 * My customers: sales the person can see (their scope, the fresh start's rules included), newest
 * first, with how many and how much in the chosen period.
 */
function salesFilter(actor, { search, from, to, ownerId }) {
  const and = [leadScopeFilter(actor), { status: LEAD_STATUSES.SALE }];
  if (from || to) {
    const range = {};
    if (from) range.$gte = from;
    if (to) range.$lte = to;
    and.push({ $or: [{ 'sale.at': range }, { sale: null, closedAt: range }] });
  }
  if (ownerId) and.push({ assignedTo: ownerId });
  if (search?.trim()) {
    const pattern = new RegExp(escapeRegex(search.trim()), 'i');
    and.push({ $or: [{ name: pattern }, { 'sale.items.name': pattern }, { city: pattern }] });
  }
  return { $and: and };
}

export async function listSales(actor, { search, from, to, ownerId, page = 1, limit = 25 }) {
  const filter = salesFilter(actor, { search, from, to, ownerId });
  const [leads, total, sums] = await Promise.all([
    Lead.find(filter)
      .sort({ 'sale.at': -1, closedAt: -1 })
      .skip(skipFor({ page, limit }))
      .limit(limit)
      .populate([...LEAD_LIST_POPULATE, { path: 'customer', select: 'code' }])
      .lean(),
    Lead.countDocuments(filter),
    Lead.aggregate([
      // aggregate() doesn't cast ids and dates the way find() does.
      { $match: Lead.find().cast(Lead, salesFilter(actor, { search, from, to, ownerId })) },
      {
        $group: {
          _id: null,
          amount: { $sum: { $ifNull: ['$sale.total', 0] } },
          pieces: { $sum: { $sum: { $ifNull: ['$sale.items.quantity', []] } } },
          withoutDetails: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$sale', null] }, null] }, 1, 0] } },
        },
      },
    ]),
  ]);
  const totals = sums[0] ?? { amount: 0, pieces: 0, withoutDetails: 0 };
  return {
    sales: leads.map((lead) => ({
      ...toLeadDTO(lead, actor),
      customerCode: lead.customer?.code ?? null,
      closedAt: lead.closedAt ?? null,
    })),
    totals: {
      count: total,
      amount: round(totals.amount),
      pieces: totals.pieces,
      withoutDetails: totals.withoutDetails,
    },
    meta: paginationMeta({ page, limit }, total),
  };
}
