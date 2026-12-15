/**
 * What the API sends for customers, products and warranties. Whitelists only: encrypted fields
 * and hashes never leave the server, and contacts are masked unless the viewer may see them.
 */
import { WARRANTY_EXPIRING_DAYS, WARRANTY_STATUSES } from '#constants/service.js';
import { addDays, istDay } from '#utils/days.js';
import { decryptField } from '#utils/field-encryption.js';
import { formatPhone } from '#utils/phone.js';
import { canSeeFullContact } from './customer.access.js';

const idOf = (value) => {
  const id = value?._id ?? value;
  return id ? String(id) : null;
};
const ref = (value, fields = ['name']) => {
  if (!value) return null;
  if (!value._id) return { id: String(value) };
  return Object.fromEntries([
    ['id', String(value._id)],
    ...fields.map((field) => [field, value[field] ?? null]),
  ]);
};

/**
 * The customer's contact details in full: { phone, phoneDial, altPhone, altPhoneDial, email, address }.
 * Only for people allowed to see them (or after an audited reveal).
 */
export function customerContact(customer) {
  const phone = decryptField(customer.phoneEnc);
  const altPhone = customer.altPhoneEnc ? decryptField(customer.altPhoneEnc) : null;
  return {
    phone: formatPhone(phone),
    phoneDial: phone,
    altPhone: altPhone ? formatPhone(altPhone) : null,
    altPhoneDial: altPhone,
    email: customer.emailEnc ? decryptField(customer.emailEnc) : null,
    address: customer.addressEnc ? decryptField(customer.addressEnc) : null,
  };
}

export function toCustomerDTO(customer, viewer) {
  const full = canSeeFullContact(viewer);
  const contact = full
    ? customerContact(customer)
    : {
        phone: customer.phoneMasked,
        phoneDial: null,
        altPhone: customer.altPhoneMasked ?? null,
        altPhoneDial: null,
        email: customer.emailMasked ?? null,
        address: null,
      };
  return {
    id: idOf(customer),
    code: customer.code,
    name: customer.name,
    ...contact,
    hasAddress: Boolean(customer.addressEnc),
    contactMasked: !full,
    city: customer.city ?? '',
    state: customer.state ?? '',
    pincode: customer.pincode ?? '',
    brands: customer.brands ?? [],
    emailUpdates: customer.emailUpdates !== false,
    source: customer.source,
    notes: customer.notes ?? '',
    createdAt: customer.createdAt,
    lastActivityAt: customer.lastActivityAt ?? customer.createdAt,
  };
}

/** A customer as shown inside a warranty, ticket or claim: no contact details at all. */
export const customerRef = (customer) =>
  customer?._id
    ? { id: String(customer._id), code: customer.code, name: customer.name, city: customer.city ?? '' }
    : null;

const range = (values) => {
  const list = values.filter((value) => value > 0);
  return list.length ? { min: Math.min(...list), max: Math.max(...list) } : null;
};

/** A catalog product. The sizes themselves only with `withSizes` (a product can have 80). */
export function toProductDTO(product, { withSizes = false } = {}) {
  const sizes = product.sizes ?? [];
  return {
    id: idOf(product),
    brand: product.brand,
    code: product.code ?? '',
    name: product.name,
    category: product.category,
    size: product.size ?? '',
    warrantyMonths: product.warrantyMonths,
    fullCoverMonths: product.fullCoverMonths,
    mrp: product.mrp ?? null,
    active: product.active !== false,
    aliases: product.aliases ?? [],
    source: product.source ?? 'manual',
    shopifyStatus: product.shopifyStatus ?? null,
    sizeCount: sizes.length,
    mrpRange: range(sizes.map((size) => size.mrp)),
    priceRange: range(sizes.map((size) => size.price)),
    ...(withSizes
      ? {
          sizes: sizes.map(({ sku, size, mrp, price }) => ({
            sku: sku ?? '',
            size: size ?? '',
            mrp: mrp ?? null,
            price: price ?? null,
          })),
        }
      : {}),
  };
}

/**
 * What a warranty shows as today: its stored status, or for an active one "expired" (past its
 * end day) or "expiring" (ends within WARRANTY_EXPIRING_DAYS).
 */
export function warrantyState(warranty, today = istDay()) {
  if (warranty.status !== WARRANTY_STATUSES.ACTIVE) return warranty.status;
  if (warranty.endDay < today) return 'expired';
  if (warranty.endDay <= addDays(today, WARRANTY_EXPIRING_DAYS)) return 'expiring';
  return 'active';
}

export function toWarrantyDTO(warranty, { today = istDay() } = {}) {
  return {
    id: idOf(warranty),
    code: warranty.code,
    customer: customerRef(warranty.customer) ?? { id: idOf(warranty.customer) },
    brand: warranty.brand,
    product: warranty.product ? ref(warranty.product, ['name', 'code']) : null,
    productSnapshot: { ...(warranty.productSnapshot?.toObject?.() ?? warranty.productSnapshot) },
    serialNo: warranty.serialNo ?? '',
    invoiceNo: warranty.invoiceNo ?? '',
    purchaseDay: warranty.purchaseDay,
    startDay: warranty.startDay,
    endDay: warranty.endDay,
    fullCoverEndDay: warranty.fullCoverEndDay,
    dealer: ref(warranty.dealer, ['name', 'code', 'city']),
    purchasedFrom: warranty.purchasedFrom ?? '',
    price: warranty.price ?? null,
    invoiceFile: warranty.invoiceFile ? String(warranty.invoiceFile) : null,
    status: warranty.status,
    state: warrantyState(warranty, today),
    statusNote: warranty.statusNote ?? '',
    statusAt: warranty.statusAt ?? null,
    statusBy: ref(warranty.statusBy),
    voidReasons: warranty.voidReasons ?? [],
    replaces: ref(warranty.replaces, ['code']),
    replacedBy: ref(warranty.replacedBy, ['code']),
    openClaim: warranty.openClaim ? String(warranty.openClaim) : null,
    registeredVia: warranty.registeredVia,
    notes: warranty.notes ?? '',
    createdBy: ref(warranty.createdBy),
    createdAt: warranty.createdAt,
  };
}
