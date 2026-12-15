/**
 * The product catalog: what we sell and its warranty term. Changing a product only affects
 * warranties registered afterwards (each warranty keeps a snapshot of the term).
 */
import { PRODUCT_CATEGORY_KEYS } from '#constants/service.js';
import { ApiError } from '#utils/api-error.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { escapeRegex } from '#utils/string.js';
import { toProductDTO } from './customer.serializer.js';
import { nameKey, parseAmount, parseBrand, parseMonths } from './import.parse.js';
import { Product } from './product.model.js';

const codeKeyFor = (code) => (String(code ?? '').trim() ? nameKey(code) : null);

function codeTaken() {
  return ApiError.conflict('Another product of this brand already has this code', {
    code: 'PRODUCT_CODE_TAKEN',
    details: [{ field: 'code', message: 'Already used' }],
  });
}

function checkCover(warrantyMonths, fullCoverMonths) {
  if (warrantyMonths && fullCoverMonths && fullCoverMonths > warrantyMonths) {
    throw ApiError.badRequest('Validation failed', {
      code: 'VALIDATION_ERROR',
      details: [{ field: 'fullCoverMonths', message: "Can't be longer than the warranty" }],
    });
  }
}

export async function listProducts(_actor, query) {
  const filter = {};
  if (query.brand) filter.brand = query.brand;
  if (query.category) filter.category = query.category;
  if (query.active !== undefined) filter.active = query.active;
  if (query.term === 'missing') filter.warrantyMonths = null;
  else if (query.term === 'set') filter.warrantyMonths = { $ne: null };
  const q = query.q?.trim();
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ name: pattern }, { code: pattern }, { aliases: nameKey(q) }];
  }
  const [products, total] = await Promise.all([
    Product.find(filter).sort({ brand: 1, name: 1, size: 1 }).skip(skipFor(query)).limit(query.limit).lean(),
    Product.countDocuments(filter),
  ]);
  return { products: products.map(toProductDTO), pagination: paginationMeta(query, total) };
}

/** One product with its sizes (MRP and price of each). */
export async function getProduct(_actor, id) {
  const product = await Product.findById(id).lean();
  if (!product) throw ApiError.notFound('Product not found');
  return toProductDTO(product, { withSizes: true });
}

export async function createProduct(_actor, body) {
  const fullCoverMonths = body.fullCoverMonths ?? body.warrantyMonths;
  checkCover(body.warrantyMonths, fullCoverMonths);
  try {
    const product = await Product.create({
      ...body,
      code: body.code ?? '',
      codeKey: codeKeyFor(body.code),
      fullCoverMonths,
    });
    return toProductDTO(product);
  } catch (error) {
    if (error?.code === 11000) throw codeTaken();
    throw error;
  }
}

export async function updateProduct(_actor, id, updates) {
  const product = await Product.findById(id);
  if (!product) throw ApiError.notFound('Product not found');
  const termBefore = product.warrantyMonths;
  const next = { ...updates };
  if (updates.code !== undefined) next.codeKey = codeKeyFor(updates.code);
  if (updates.aliases) next.aliases = [...new Set(updates.aliases.map(nameKey).filter(Boolean))];
  product.set(next);
  // A shorter term pulls the free-replacement months down with it.
  if (updates.warrantyMonths !== undefined && updates.fullCoverMonths === undefined) {
    product.fullCoverMonths = Math.min(
      product.fullCoverMonths ?? product.warrantyMonths,
      product.warrantyMonths,
    );
  }
  checkCover(product.warrantyMonths, product.fullCoverMonths);
  try {
    await product.save();
  } catch (error) {
    if (error?.code === 11000) throw codeTaken();
    throw error;
  }
  // A product that just got its term: its online orders waiting for it get their warranties
  // (in the background). Imported lazily: the Shopify module itself uses the catalog.
  if (!termBefore && product.warrantyMonths) {
    const { applyResolvedSoon } = await import('#modules/integration/shopify/shopify.orders.js');
    const { forgetWaitingCount } = await import('#modules/integration/shopify/shopify.service.js');
    forgetWaitingCount();
    applyResolvedSoon();
  }
  return toProductDTO(product);
}

/**
 * Finds catalog products for names and codes in imported files. Loads the catalog once (it is
 * small) and matches by code, then "name size", then name, then remembered aliases.
 */
export async function productMatcher() {
  const products = await Product.find({ active: true }).lean();
  const byKey = new Map();
  const add = (brand, key, product) => {
    if (key && !byKey.has(`${brand}|${key}`)) byKey.set(`${brand}|${key}`, product);
  };
  for (const product of products) add(product.brand, `code:${product.codeKey}`, product);
  for (const product of products)
    add(product.brand, `name:${nameKey(`${product.name} ${product.size}`)}`, product);
  for (const product of products) add(product.brand, `name:${nameKey(product.name)}`, product);
  for (const product of products) {
    for (const alias of product.aliases ?? []) add(product.brand, `name:${alias}`, product);
  }
  return {
    find(brand, { code, name, size }) {
      if (code && byKey.has(`${brand}|code:${nameKey(code)}`))
        return byKey.get(`${brand}|code:${nameKey(code)}`);
      if (name && size) {
        const withSize = byKey.get(`${brand}|name:${nameKey(`${name} ${size}`)}`);
        if (withSize) return withSize;
      }
      return name ? (byKey.get(`${brand}|name:${nameKey(name)}`) ?? null) : null;
    },
    /** Remember (for this run) that `name` means `product`. */
    alias(brand, name, product) {
      byKey.set(`${brand}|name:${nameKey(name)}`, product);
    },
  };
}

/** Remembers that a name in imported files means this product. */
export async function addProductAlias(productId, brand, name) {
  const key = nameKey(name);
  if (!key) return null;
  return Product.findOneAndUpdate(
    { _id: productId, brand },
    { $addToSet: { aliases: key } },
    { returnDocument: 'after' },
  ).lean();
}

/**
 * Adds or updates catalog products from a spreadsheet. Rows match existing products by brand and
 * code, or brand, name and size. With apply false nothing is saved.
 */
export async function importProducts(_actor, { rows, apply }) {
  const products = await Product.find().lean();
  const find = (brand, code, name, size) =>
    products.find(
      (product) =>
        product.brand === brand &&
        ((code && product.codeKey === codeKeyFor(code)) ||
          (!code && nameKey(product.name) === nameKey(name) && nameKey(product.size) === nameKey(size))),
    );

  const results = [];
  const totals = { created: 0, updated: 0, errors: 0 };
  for (const [index, row] of rows.entries()) {
    const errors = [];
    const brand = parseBrand(row.brand);
    if (!brand) errors.push('Brand not recognised');
    const name = String(row.name ?? '')
      .trim()
      .slice(0, 120);
    if (!name) errors.push('Name is missing');
    const warrantyMonths = parseMonths(row.warrantyMonths);
    if (!warrantyMonths) errors.push('Warranty months missing or not understood');
    const fullCoverMonths = row.fullCoverMonths ? parseMonths(row.fullCoverMonths) : warrantyMonths;
    if (row.fullCoverMonths && !fullCoverMonths) errors.push('Free replacement months not understood');
    if (warrantyMonths && fullCoverMonths > warrantyMonths)
      errors.push('Free replacement is longer than the warranty');
    const category = String(row.category ?? '')
      .trim()
      .toLowerCase();
    const fields = {
      brand,
      code: String(row.code ?? '')
        .trim()
        .slice(0, 40),
      name,
      size: String(row.size ?? '')
        .trim()
        .slice(0, 40),
      category: PRODUCT_CATEGORY_KEYS.includes(category) ? category : 'mattress',
      warrantyMonths,
      fullCoverMonths,
      mrp: parseAmount(row.mrp),
    };
    const rowNumber = (row.rowNumber ?? index + 2) | 0;
    if (errors.length) {
      totals.errors += 1;
      results.push({ row: rowNumber, outcome: 'error', errors });
      continue;
    }
    const existing = find(brand, fields.code, name, fields.size);
    if (apply) {
      if (existing) {
        await Product.updateOne(
          { _id: existing._id },
          { $set: { ...fields, codeKey: codeKeyFor(fields.code) } },
        );
      } else {
        const created = await Product.create({ ...fields, codeKey: codeKeyFor(fields.code) });
        products.push(created.toObject());
      }
    }
    totals[existing ? 'updated' : 'created'] += 1;
    results.push({ row: rowNumber, outcome: existing ? 'updated' : 'created', errors: [] });
  }
  return { results, totals, applied: Boolean(apply) };
}
