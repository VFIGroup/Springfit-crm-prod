import { z } from 'zod';
import {
  IMPORT_CHUNK_ROWS,
  MAX_WARRANTY_MONTHS,
  PRODUCT_CATEGORY_KEYS,
  SERVICE_BRAND_KEYS,
  VOID_REASON_KEYS,
  WARRANTY_CHANNEL_KEYS,
} from '#constants/service.js';
import { atLeastOneField, idParams, objectId, paginationQuery } from '#utils/validation.js';

const text = (max) => z.string().trim().max(max, `Keep it under ${max} characters`);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-14');
const brand = z.enum(SERVICE_BRAND_KEYS);
const flag = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((value) => value === true || value === 'true' || value === '1');
const months = z.coerce.number().int().min(1).max(MAX_WARRANTY_MONTHS);
const amount = z.coerce.number().min(0).max(10_000_000);
const optionalEmail = z.union([z.literal(''), z.email('Enter a valid email').max(200)]);

export const customerIdSchema = { params: idParams('Customer id') };
export const productIdSchema = { params: idParams('Product id') };
export const warrantyIdSchema = { params: idParams('Warranty id') };

// ---- Customers ----

export const customerFields = {
  name: text(120).min(1, 'Name is required'),
  phone: text(32).min(1, 'Phone number is required'),
  altPhone: text(32).optional(),
  email: optionalEmail.optional(),
  address: text(300).optional(),
  city: text(80).optional(),
  state: text(80).optional(),
  pincode: z
    .string()
    .trim()
    .regex(/^(\d{6})?$/, 'Pincode has 6 digits')
    .optional(),
  brands: z.array(brand).max(10).optional(),
  notes: text(1000).optional(),
};

export const listCustomersSchema = {
  query: z.object({
    ...paginationQuery,
    q: text(120).optional(),
    brand: brand.optional(),
    city: text(80).optional(),
  }),
};

export const lookupSchema = { query: z.object({ phone: text(32).min(1, 'Enter a phone number') }) };

export const createCustomerSchema = {
  body: z.object({ ...customerFields, emailUpdates: z.boolean().optional() }),
};

export const updateCustomerSchema = {
  params: idParams('Customer id'),
  body: atLeastOneField(
    z.object({
      ...customerFields,
      name: customerFields.name.optional(),
      phone: customerFields.phone.optional(),
      altPhone: z.union([text(32), z.null()]).optional(),
      email: z.union([optionalEmail, z.null()]).optional(),
      address: z.union([text(300), z.null()]).optional(),
    }),
  ),
};

export const emailPreferenceSchema = {
  params: idParams('Customer id'),
  body: z.object({ emailUpdates: z.boolean() }),
};

export const timelineSchema = {
  params: idParams('Customer id'),
  query: z.object({ before: z.coerce.date().optional() }),
};

const importCell = z.union([z.string().max(500), z.number()]).optional();

export const importCustomersSchema = {
  body: z.object({
    apply: z.boolean().default(false),
    batchId: objectId('Import id').optional(),
    fileName: text(200).optional(),
    totalRows: z.number().int().min(1).max(100_000).optional(),
    startRow: z.number().int().min(1),
    finished: z.boolean().optional(),
    defaultBrand: brand.nullable().optional(),
    productAliases: z
      .array(z.object({ brand, name: text(120).min(1), productId: objectId('Product id') }))
      .max(500)
      .optional(),
    rows: z
      .array(
        z.object({
          rowNumber: z.number().int().min(1).optional(),
          name: importCell,
          phone: importCell,
          altPhone: importCell,
          email: importCell,
          address: importCell,
          city: importCell,
          state: importCell,
          pincode: importCell,
          brand: importCell,
          product: importCell,
          productCode: importCell,
          size: importCell,
          warrantyMonths: importCell,
          serialNo: importCell,
          invoiceNo: importCell,
          purchaseDate: importCell,
          dealer: importCell,
          price: importCell,
        }),
      )
      .min(1)
      .max(IMPORT_CHUNK_ROWS, `Send at most ${IMPORT_CHUNK_ROWS} rows at a time`),
  }),
};

// ---- Products ----

export const productFields = {
  brand,
  code: text(40).optional(),
  name: text(120).min(1, 'Name is required'),
  category: z.enum(PRODUCT_CATEGORY_KEYS).default('mattress'),
  size: text(40).optional(),
  warrantyMonths: months,
  fullCoverMonths: months.optional(),
  mrp: amount.nullable().optional(),
  active: z.boolean().optional(),
};

export const listProductsSchema = {
  query: z.object({
    ...paginationQuery,
    limit: z.coerce.number().int().min(1).max(500).default(100),
    q: text(120).optional(),
    brand: brand.optional(),
    category: z.enum(PRODUCT_CATEGORY_KEYS).optional(),
    active: flag.optional(),
    term: z.enum(['set', 'missing']).optional(),
  }),
};

export const createProductSchema = { body: z.object(productFields) };

export const updateProductSchema = {
  params: idParams('Product id'),
  body: atLeastOneField(
    z.object({
      code: productFields.code,
      name: productFields.name.optional(),
      category: z.enum(PRODUCT_CATEGORY_KEYS).optional(),
      size: productFields.size,
      warrantyMonths: months.optional(),
      fullCoverMonths: months.optional(),
      mrp: productFields.mrp,
      active: z.boolean().optional(),
      aliases: z.array(text(120)).max(50).optional(),
    }),
  ),
};

export const importProductsSchema = {
  body: z.object({
    apply: z.boolean().default(false),
    rows: z
      .array(
        z.object({
          rowNumber: z.number().int().min(1).optional(),
          brand: importCell,
          code: importCell,
          name: importCell,
          category: importCell,
          size: importCell,
          warrantyMonths: importCell,
          fullCoverMonths: importCell,
          mrp: importCell,
        }),
      )
      .min(1)
      .max(2000),
  }),
};

// ---- Warranties ----

const WARRANTY_STATE_KEYS = ['all', 'active', 'expiring', 'expired', 'void', 'replaced', 'cancelled'];

export const listWarrantiesSchema = {
  query: z.object({
    ...paginationQuery,
    state: z.enum(WARRANTY_STATE_KEYS).default('all'),
    q: text(120).optional(),
    brand: brand.optional(),
    product: objectId('Product id').optional(),
    dealer: objectId('Dealer id').optional(),
    customer: objectId('Customer id').optional(),
  }),
};

export const checkSerialSchema = {
  query: z.object({
    brand,
    serial: text(60).min(1, 'Enter a serial number'),
    except: objectId('Warranty id').optional(),
  }),
};

const oneOffProduct = z.object({
  name: text(120).min(1, 'Product name is required'),
  code: text(40).optional(),
  category: z.enum(PRODUCT_CATEGORY_KEYS).optional(),
  size: text(40).optional(),
  warrantyMonths: months,
  fullCoverMonths: months.optional(),
});

export const registerWarrantySchema = {
  body: z
    .object({
      customerId: objectId('Customer id').optional(),
      customer: z.object(customerFields).optional(),
      brand,
      productId: objectId('Product id').optional(),
      product: oneOffProduct.optional(),
      serialNo: text(60).optional(),
      invoiceNo: text(60).optional(),
      purchaseDay: day,
      startDay: day.optional(),
      dealerId: objectId('Dealer id').optional(),
      purchasedFrom: text(120).optional(),
      price: amount.nullable().optional(),
      invoiceFileId: objectId('File id').optional(),
      registeredVia: z.enum(WARRANTY_CHANNEL_KEYS.filter((key) => key !== 'replacement')).optional(),
      notes: text(1000).optional(),
    })
    .refine((body) => body.customerId || body.customer, {
      message: 'Pick a customer or enter their details',
      path: ['customerId'],
    })
    .refine((body) => body.productId || body.product, { message: 'Pick a product', path: ['productId'] }),
};

export const updateWarrantySchema = {
  params: idParams('Warranty id'),
  body: atLeastOneField(
    z.object({
      productId: objectId('Product id').optional(),
      product: oneOffProduct.optional(),
      serialNo: text(60).optional(),
      invoiceNo: text(60).optional(),
      purchaseDay: day.optional(),
      startDay: day.optional(),
      dealerId: objectId('Dealer id').nullable().optional(),
      purchasedFrom: text(120).optional(),
      price: amount.nullable().optional(),
      invoiceFileId: objectId('File id').optional(),
      notes: text(1000).optional(),
    }),
  ),
};

export const voidWarrantySchema = {
  params: idParams('Warranty id'),
  body: z.object({
    reasons: z
      .array(z.enum(VOID_REASON_KEYS))
      .min(1, 'Pick at least one reason')
      .max(VOID_REASON_KEYS.length),
    note: text(500).min(3, 'Say what was found'),
  }),
};

export const cancelWarrantySchema = {
  params: idParams('Warranty id'),
  body: z.object({ note: text(500).min(3, 'Say why it is cancelled') }),
};
