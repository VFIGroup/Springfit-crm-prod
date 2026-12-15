/**
 * Warranties: register, check a serial, list by state, edit, void (misuse) and cancel (mistake).
 * The term is copied from the product when registered and never changes with the catalog.
 */
import { WARRANTY_EXPIRING_DAYS, WARRANTY_STATUSES } from '#constants/service.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { recordServiceEvent } from '#modules/service/service-event.model.js';
import { attachServiceFiles, registerFileOwner } from '#modules/service/service-file.service.js';
import { formatCode, nextSequence } from '#modules/system/counter.model.js';
import { Dealer } from '#modules/visit/dealer.model.js';
import { ApiError } from '#utils/api-error.js';
import { addDays, istDay, termEndDay } from '#utils/days.js';
import { normalizePhone } from '#utils/phone.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { phoneHashFor } from '#utils/contact.js';
import { canManageCustomers, canReadCustomers } from './customer.access.js';
import { Customer } from './customer.model.js';
import { createCustomerRecord, findCustomerByPhone } from './customer.service.js';
import { toWarrantyDTO } from './customer.serializer.js';
import { Product } from './product.model.js';
import { Warranty, serialKeyFor } from './warranty.model.js';

const ACTIVE = WARRANTY_STATUSES.ACTIVE;

// Files on a warranty or customer (invoices) can be opened by anyone who can see customers.
registerFileOwner('warranty', async (actor) => canReadCustomers(actor));
registerFileOwner('customer', async (actor) => canReadCustomers(actor));

const invalid = (field, message) =>
  ApiError.badRequest('Validation failed', { code: 'VALIDATION_ERROR', details: [{ field, message }] });

const DETAIL_POPULATE = [
  { path: 'customer', select: 'code name city' },
  { path: 'product', select: 'name code' },
  { path: 'dealer', select: 'name code city' },
  { path: 'statusBy', select: 'name' },
  { path: 'createdBy', select: 'name' },
  { path: 'replaces', select: 'code' },
  { path: 'replacedBy', select: 'code' },
];

/** End days for a term starting on startDay. */
export function termDays(startDay, { warrantyMonths, fullCoverMonths }) {
  return {
    endDay: termEndDay(startDay, warrantyMonths),
    fullCoverEndDay: termEndDay(startDay, Math.min(fullCoverMonths ?? warrantyMonths, warrantyMonths)),
  };
}

/** A purchase day can't be in the future or before 1990; cover starts on or after it. */
export function checkDays(purchaseDay, startDay, today = istDay()) {
  if (purchaseDay > today) throw invalid('purchaseDay', "The purchase date can't be in the future");
  if (purchaseDay < '1990-01-01') throw invalid('purchaseDay', 'Check the purchase date');
  if (startDay < purchaseDay) throw invalid('startDay', "Cover can't start before the purchase");
  if (startDay > addDays(purchaseDay, 365))
    throw invalid('startDay', 'Cover must start within a year of purchase');
}

function serialTaken(warranty) {
  return ApiError.conflict(`This serial number is already registered (${warranty.code})`, {
    code: 'SERIAL_TAKEN',
    details: [
      {
        field: 'serialNo',
        message: `Already registered (${warranty.code})`,
        warrantyId: String(warranty._id),
      },
    ],
  });
}

/** Is this serial free for this brand? { available, warranty: { id, code, status } | null } */
export async function checkSerial(_actor, { brand, serial, exceptId }) {
  const serialKey = serialKeyFor(serial);
  if (!serialKey) return { available: true, warranty: null };
  const filter = { brand, serialKey };
  if (exceptId) filter._id = { $ne: exceptId };
  const warranty = await Warranty.findOne(filter).select('code status').lean();
  return {
    available: !warranty,
    warranty: warranty ? { id: String(warranty._id), code: warranty.code, status: warranty.status } : null,
  };
}

/** The product's term as a snapshot (catalog product), or a one-off product with its own term. */
async function productFor(brand, { productId, product }) {
  if (productId) {
    const found = await Product.findById(productId).lean();
    if (!found || found.brand !== brand) throw invalid('productId', 'Pick a product of this brand');
    if (!found.warrantyMonths)
      throw invalid('productId', `${found.name} has no warranty set yet. Set it under Products first.`);
    return {
      product: found._id,
      productSnapshot: {
        name: found.name,
        code: found.code ?? '',
        category: found.category,
        size: found.size ?? '',
        warrantyMonths: found.warrantyMonths,
        fullCoverMonths: found.fullCoverMonths ?? found.warrantyMonths,
        mrp: found.mrp ?? null,
      },
    };
  }
  if (!product?.name || !product.warrantyMonths) throw invalid('productId', 'Pick a product');
  return {
    product: null,
    productSnapshot: {
      name: product.name,
      code: product.code ?? '',
      category: product.category ?? 'other',
      size: product.size ?? '',
      warrantyMonths: product.warrantyMonths,
      fullCoverMonths: Math.min(product.fullCoverMonths ?? product.warrantyMonths, product.warrantyMonths),
      mrp: null,
    },
  };
}

async function dealerFor({ dealerId, purchasedFrom }) {
  if (!dealerId) return { dealer: null, purchasedFrom: purchasedFrom ?? '' };
  const dealer = await Dealer.findById(dealerId).select('name').lean();
  if (!dealer) throw invalid('dealerId', 'That shop was not found');
  return { dealer: dealer._id, purchasedFrom: dealer.name };
}

/** The customer for a new warranty: given by id, found by phone, or added now. */
async function customerFor(actor, body) {
  if (body.customerId) {
    const customer = await Customer.findById(body.customerId);
    if (!customer) throw invalid('customerId', 'Customer not found');
    return { customer, created: false };
  }
  const phone = normalizePhone(body.customer?.phone);
  if (!phone) throw invalid('customer.phone', 'Enter a valid phone number');
  const existing = await findCustomerByPhone(phone);
  if (existing) return { customer: existing, created: false };
  const customer = await createCustomerRecord(actor, body.customer, { source: 'warranty' });
  return { customer, created: true };
}

/**
 * Builds and saves a warranty. Shared by registration, imports and claim replacements.
 * `fields` already has customer, brand, product/productSnapshot, days and dealer resolved.
 */
export async function saveWarranty(actor, fields) {
  const serialKey = serialKeyFor(fields.serialNo);
  if (serialKey) {
    const taken = await Warranty.findOne({ brand: fields.brand, serialKey }).select('code').lean();
    if (taken) throw serialTaken(taken);
  }
  const code = formatCode('W', await nextSequence('warranty'));
  try {
    return await Warranty.create({
      ...fields,
      code,
      serialNo: fields.serialNo ?? '',
      serialKey,
      ...termDays(fields.startDay, fields.productSnapshot),
      createdBy: actor?.id ?? null,
    });
  } catch (error) {
    if (error?.code === 11000 && error.keyPattern?.serialKey) {
      throw serialTaken((await Warranty.findOne({ brand: fields.brand, serialKey }).lean()) ?? { code: '' });
    }
    throw error;
  }
}

export async function registerWarranty(actor, body) {
  const startDay = body.startDay ?? body.purchaseDay;
  checkDays(body.purchaseDay, startDay);
  const product = await productFor(body.brand, body);
  const shop = await dealerFor(body);
  const { customer, created } = await customerFor(actor, body);

  const warranty = await saveWarranty(actor, {
    customer: customer._id,
    brand: body.brand,
    ...product,
    serialNo: body.serialNo,
    invoiceNo: body.invoiceNo ?? '',
    purchaseDay: body.purchaseDay,
    startDay,
    ...shop,
    price: body.price ?? null,
    registeredVia: body.registeredVia ?? 'manual',
    notes: body.notes ?? '',
  });
  if (body.invoiceFileId) {
    await attachServiceFiles(actor, [body.invoiceFileId], { type: 'warranty', id: warranty._id });
    warranty.invoiceFile = body.invoiceFileId;
    await warranty.save();
  }
  await Customer.updateOne(
    { _id: customer._id },
    { $addToSet: { brands: body.brand }, $set: { lastActivityAt: new Date() } },
  );
  if (created) await recordServiceEvent({ customer: customer._id, type: 'customer_created', actor });
  await recordServiceEvent({
    customer: customer._id,
    warranty: warranty._id,
    type: 'warranty_registered',
    actor,
    data: { code: warranty.code, product: warranty.productSnapshot.name },
  });
  return getWarranty(actor, warranty._id);
}

async function findWarranty(id) {
  const warranty = await Warranty.findById(id);
  if (!warranty) throw ApiError.notFound('Warranty not found');
  return warranty;
}

export async function getWarranty(_actor, id) {
  const warranty = await Warranty.findById(id).populate(DETAIL_POPULATE).lean();
  if (!warranty) throw ApiError.notFound('Warranty not found');
  return toWarrantyDTO(warranty);
}

/** Mongo conditions for a state tab, worked out from today. */
export function stateFilter(state, today = istDay()) {
  const soon = addDays(today, WARRANTY_EXPIRING_DAYS);
  switch (state) {
    case 'active': // still covered, including those expiring soon
      return { status: ACTIVE, endDay: { $gte: today } };
    case 'expiring':
      return { status: ACTIVE, endDay: { $gte: today, $lte: soon } };
    case 'expired':
      return { status: ACTIVE, endDay: { $lt: today } };
    case 'replaced':
    case 'void':
    case 'cancelled':
      return { status: state };
    default:
      return {};
  }
}

const WARRANTY_TABS = ['all', 'active', 'expiring', 'expired', 'void', 'replaced', 'cancelled'];

async function searchFilter(q) {
  const text = String(q ?? '').trim();
  if (!text) return {};
  const code = text.match(/^w-?(\d{1,9})$/i);
  if (code) return { code: formatCode('W', Number(code[1])) };
  if (/^[\d\s+()-]{7,}$/.test(text)) {
    const e164 = normalizePhone(text);
    if (e164) {
      const hash = phoneHashFor(e164);
      const customers = await Customer.find({ $or: [{ phoneHash: hash }, { altPhoneHash: hash }] })
        .select('_id')
        .lean();
      if (customers.length) return { customer: { $in: customers.map((customer) => customer._id) } };
    }
  }
  const serialKey = serialKeyFor(text);
  const or = [{ invoiceNo: text }];
  if (serialKey) or.push({ serialKey });
  return { $or: or };
}

export async function listWarranties(_actor, query) {
  const base = [await searchFilter(query.q)];
  if (query.brand) base.push({ brand: query.brand });
  if (query.product) base.push({ product: query.product });
  if (query.dealer) base.push({ dealer: query.dealer });
  if (query.customer) base.push({ customer: query.customer });
  const today = istDay();
  const filter = { $and: [...base, stateFilter(query.state, today)] };

  const [warranties, total, ...tabCounts] = await Promise.all([
    Warranty.find(filter)
      .sort({ createdAt: -1 })
      .skip(skipFor(query))
      .limit(query.limit)
      .populate([
        { path: 'customer', select: 'code name city' },
        { path: 'dealer', select: 'name code city' },
      ])
      .lean(),
    Warranty.countDocuments(filter),
    ...WARRANTY_TABS.map((tab) => Warranty.countDocuments({ $and: [...base, stateFilter(tab, today)] })),
  ]);
  return {
    warranties: warranties.map((warranty) => toWarrantyDTO(warranty, { today })),
    counts: Object.fromEntries(WARRANTY_TABS.map((tab, index) => [tab, tabCounts[index]])),
    pagination: paginationMeta(query, total),
  };
}

function assertEditable(warranty) {
  if (warranty.openClaim) {
    throw ApiError.conflict('This warranty has an open claim. Change it after the claim closes.', {
      code: 'WARRANTY_LOCKED',
    });
  }
  if (warranty.status !== ACTIVE) {
    throw ApiError.conflict('Only active warranties can be changed', { code: 'WARRANTY_NOT_ACTIVE' });
  }
}

export async function updateWarranty(actor, id, updates) {
  const warranty = await findWarranty(id);
  assertEditable(warranty);
  const changed = [];
  const set = (field, value) => {
    if (JSON.stringify(warranty[field] ?? null) === JSON.stringify(value ?? null)) return;
    warranty[field] = value;
    changed.push(field);
  };

  if (updates.productId !== undefined || updates.product !== undefined) {
    if (!canManageCustomers(actor)) throw ApiError.forbidden('Only customer managers can change the product');
    const product = await productFor(warranty.brand, updates);
    warranty.product = product.product;
    warranty.productSnapshot = product.productSnapshot;
    changed.push('product');
  }
  if (updates.purchaseDay !== undefined || updates.startDay !== undefined) {
    const purchaseDay = updates.purchaseDay ?? warranty.purchaseDay;
    const startDay = updates.startDay ?? (updates.purchaseDay ? purchaseDay : warranty.startDay);
    checkDays(purchaseDay, startDay);
    set('purchaseDay', purchaseDay);
    set('startDay', startDay);
  }
  if (updates.serialNo !== undefined) {
    const serialKey = serialKeyFor(updates.serialNo);
    if (serialKey !== warranty.serialKey) {
      const { available, warranty: other } = await checkSerial(actor, {
        brand: warranty.brand,
        serial: updates.serialNo,
        exceptId: warranty._id,
      });
      if (!available) throw serialTaken(other);
      warranty.serialKey = serialKey;
    }
    set('serialNo', updates.serialNo);
  }
  if (updates.dealerId !== undefined || updates.purchasedFrom !== undefined) {
    const shop = await dealerFor({
      dealerId: updates.dealerId === undefined ? warranty.dealer : updates.dealerId,
      purchasedFrom: updates.purchasedFrom ?? (updates.dealerId === null ? '' : warranty.purchasedFrom),
    });
    if (String(shop.dealer ?? '') !== String(warranty.dealer ?? '')) changed.push('dealer');
    warranty.dealer = shop.dealer;
    set('purchasedFrom', shop.purchasedFrom);
  }
  for (const field of ['invoiceNo', 'price', 'notes']) {
    if (updates[field] !== undefined) set(field, updates[field]);
  }
  if (updates.invoiceFileId) {
    await attachServiceFiles(actor, [updates.invoiceFileId], { type: 'warranty', id: warranty._id });
    warranty.invoiceFile = updates.invoiceFileId;
    changed.push('invoiceFile');
  }
  if (changed.length === 0) return getWarranty(actor, warranty._id);

  Object.assign(warranty, termDays(warranty.startDay, warranty.productSnapshot));
  await warranty.save();
  await recordServiceEvent({
    customer: warranty.customer,
    warranty: warranty._id,
    type: 'warranty_updated',
    actor,
    data: { fields: [...new Set(changed)] },
  });
  return getWarranty(actor, warranty._id);
}

/** Misuse found: the warranty stops covering the product. The serial stays blocked. */
export async function voidWarranty(actor, id, { reasons, note }, requestInfo) {
  const warranty = await findWarranty(id);
  assertEditable(warranty);
  return closeWarranty(actor, warranty, {
    status: WARRANTY_STATUSES.VOID,
    note,
    reasons,
    action: AUDIT_ACTIONS.WARRANTY_VOID,
    event: 'warranty_voided',
    requestInfo,
  });
}

/** Entered by mistake: the warranty no longer counts and its serial can be used again. */
export async function cancelWarranty(actor, id, { note }, requestInfo) {
  const warranty = await findWarranty(id);
  assertEditable(warranty);
  warranty.serialKey = null;
  return closeWarranty(actor, warranty, {
    status: WARRANTY_STATUSES.CANCELLED,
    note,
    reasons: [],
    action: AUDIT_ACTIONS.WARRANTY_CANCEL,
    event: 'warranty_cancelled',
    requestInfo,
  });
}

async function closeWarranty(actor, warranty, { status, note, reasons, action, event, requestInfo }) {
  await recordAudit({
    actor,
    action,
    target: { type: 'warranty', id: warranty._id },
    changes: { code: warranty.code, reasons, note },
    requestInfo,
  });
  Object.assign(warranty, {
    status,
    statusNote: note,
    voidReasons: reasons,
    statusAt: new Date(),
    statusBy: actor.id,
  });
  await warranty.save();
  await recordServiceEvent({
    customer: warranty.customer,
    warranty: warranty._id,
    type: event,
    actor,
    data: { code: warranty.code, reasons },
    note,
  });
  return getWarranty(actor, warranty._id);
}
