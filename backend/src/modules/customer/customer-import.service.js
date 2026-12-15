/**
 * Importing customers (and the products they bought) from a spreadsheet.
 *
 * The browser reads the file, the person matches its columns to our fields, and the rows come
 * here in chunks of up to IMPORT_CHUNK_ROWS. Each chunk is checked first (nothing saved), then
 * applied. Applying is safe to repeat: a known phone number is the same customer, and the same
 * purchase (customer, brand, product, day, invoice, serial) is never added twice.
 *
 * Existing customers are never overwritten: only empty fields (email, address, city…) are filled.
 */
import { createHash } from 'node:crypto';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { recordServiceEvent } from '#modules/service/service-event.model.js';
import { Dealer } from '#modules/visit/dealer.model.js';
import { ApiError } from '#utils/api-error.js';
import { emailFields, phoneHashFor } from '#utils/contact.js';
import { istDay } from '#utils/days.js';
import { encryptField } from '#utils/field-encryption.js';
import { normalizePhone } from '#utils/phone.js';
import { CustomerImport } from './customer-import.model.js';
import { Customer } from './customer.model.js';
import { createCustomerRecord } from './customer.service.js';
import { nameKey, parseAmount, parseBrand, parseDay, parseMonths } from './import.parse.js';
import { addProductAlias, productMatcher } from './product.service.js';
import { Product } from './product.model.js';
import { Warranty, serialKeyFor } from './warranty.model.js';
import { saveWarranty } from './warranty.service.js';

const text = (value, max = 120) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, max);

const importKeyFor = (parts) => createHash('sha256').update(parts.join('|')).digest('hex');

/** Shops by code and by name (lower case), to link a purchase to a dealer when the name matches. */
async function dealerMatcher() {
  const dealers = await Dealer.find().select('name code city').lean();
  const byCode = new Map(dealers.map((dealer) => [nameKey(dealer.code), dealer]));
  const byName = new Map();
  for (const dealer of dealers) {
    const key = nameKey(dealer.name);
    // Two shops with the same name: don't guess.
    byName.set(key, byName.has(key) ? null : dealer);
  }
  return (value) => {
    const key = nameKey(value);
    if (!key) return null;
    return byCode.get(key) ?? byName.get(key) ?? null;
  };
}

function badRequest(message) {
  return ApiError.badRequest(message, { code: 'IMPORT_INVALID' });
}

/**
 * Reads one row into { customer, purchase } or { errors }. `purchase` is null when the row has
 * no product details (a customer-only row).
 */
function readRow(row, { defaultBrand, products, findDealer, today }) {
  const errors = [];
  const name = text(row.name);
  if (!name) errors.push('Name is missing');
  const phone = normalizePhone(text(row.phone, 32));
  if (!phone) errors.push(row.phone ? 'Phone number is not valid' : 'Phone number is missing');
  const altPhone = row.altPhone ? normalizePhone(text(row.altPhone, 32)) : null;
  const email = text(row.email, 200);
  const emailOk = !email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

  const customer = {
    name,
    phone,
    altPhone: altPhone && altPhone !== phone ? altPhone : null,
    email: emailOk ? email : '',
    address: text(row.address, 300),
    city: text(row.city, 80),
    state: text(row.state, 80),
    pincode: text(row.pincode, 10).replace(/\D/g, '').slice(0, 6),
  };
  const warnings = [];
  if (!emailOk) warnings.push('Email not valid, left out');
  if (row.altPhone && !altPhone) warnings.push('Second number not valid, left out');

  const wantsPurchase = ['product', 'productCode', 'serialNo', 'purchaseDate', 'invoiceNo'].some((key) =>
    text(row[key]),
  );
  const brand = parseBrand(row.brand) ?? defaultBrand ?? null;
  if (!wantsPurchase) return { errors, warnings, customer, brand, purchase: null };

  if (!brand) errors.push(row.brand ? `Brand "${text(row.brand, 40)}" not recognised` : 'Brand is missing');
  const purchaseDay = parseDay(row.purchaseDate);
  if (!purchaseDay)
    errors.push(row.purchaseDate ? 'Purchase date not understood' : 'Purchase date is missing');
  else if (purchaseDay > today) errors.push('Purchase date is in the future');

  const productName = text(row.product);
  const productCode = text(row.productCode, 40);
  const size = text(row.size, 40);
  let product = brand ? products.find(brand, { code: productCode, name: productName, size }) : null;
  let snapshot = null;
  let unknownProduct = null;
  if (product) {
    snapshot = {
      name: product.name,
      code: product.code ?? '',
      category: product.category,
      size: product.size ?? '',
      warrantyMonths: product.warrantyMonths,
      fullCoverMonths: product.fullCoverMonths ?? product.warrantyMonths,
      mrp: product.mrp ?? null,
    };
  } else {
    const months = parseMonths(row.warrantyMonths);
    if (months && (productName || productCode)) {
      // Not in the catalog, but the file says how long the warranty is.
      snapshot = {
        name: productName || productCode,
        code: productCode,
        category: 'other',
        size,
        warrantyMonths: months,
        fullCoverMonths: months,
        mrp: null,
      };
      product = null;
    } else if (brand && (productName || productCode)) {
      unknownProduct = { brand, name: productName || productCode };
      errors.push(`Product "${productName || productCode}" is not in the catalog`);
    } else if (brand) {
      errors.push('Product is missing');
    }
  }

  const dealer = findDealer(row.dealer);
  const serialNo = text(row.serialNo, 60);
  const invoiceNo = text(row.invoiceNo, 60);
  return {
    errors,
    warnings,
    customer,
    brand,
    unknownProduct,
    purchase: {
      product: product?._id ?? null,
      productSnapshot: snapshot,
      serialNo,
      serialKey: serialKeyFor(serialNo),
      invoiceNo,
      purchaseDay,
      startDay: purchaseDay,
      dealer: dealer?._id ?? null,
      purchasedFrom: dealer?.name ?? text(row.dealer),
      price: parseAmount(row.price),
    },
  };
}

/** Fills a known customer's empty fields from the file; never replaces what's there. */
function blanksToFill(existing, customer, brand) {
  const set = {};
  if (!existing.emailEnc && customer.email) Object.assign(set, emailFields(customer.email));
  if (!existing.addressEnc && customer.address) set.addressEnc = encryptField(customer.address);
  for (const field of ['city', 'state', 'pincode']) {
    if (!existing[field] && customer[field]) set[field] = customer[field];
  }
  const update = { $set: { ...set, lastActivityAt: new Date() } };
  if (brand) update.$addToSet = { brands: brand };
  return update;
}

async function startBatch(actor, { fileName, totalRows }, requestInfo) {
  const batch = await CustomerImport.create({ createdBy: actor.id, fileName: fileName ?? '', totalRows });
  // Logged before anything is written.
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.CUSTOMER_IMPORT,
    target: { type: 'customer_import', id: batch._id },
    changes: { fileName: fileName ?? '', totalRows },
    requestInfo,
  });
  return batch;
}

/**
 * Checks (apply false) or applies one chunk of rows.
 *   rows            [{ name, phone, altPhone, email, address, city, state, pincode, brand, product,
 *                      productCode, size, warrantyMonths, serialNo, invoiceNo, purchaseDate,
 *                      dealer, price }]
 *   startRow        the spreadsheet row number of rows[0], so errors name the right row (a row's
 *                   own rowNumber wins: the app skips empty rows)
 *   defaultBrand    brand for rows without one
 *   productAliases  [{ brand, name, productId }]: names in this file that mean a catalog product
 *                   (remembered for next time when applied)
 *   batchId         the import this chunk belongs to (from the first applied chunk)
 */
export async function importCustomers(actor, body, requestInfo) {
  const { rows, startRow, apply, defaultBrand = null, productAliases = [] } = body;
  const today = istDay();
  const products = await productMatcher();
  for (const alias of productAliases) {
    const product = await Product.findOne({ _id: alias.productId, brand: alias.brand, active: true }).lean();
    if (!product) throw badRequest(`The product picked for "${alias.name}" was not found`);
    products.alias(alias.brand, alias.name, product);
  }
  const findDealer = await dealerMatcher();

  let batch = null;
  if (apply) {
    if (body.batchId) {
      batch = await CustomerImport.findOne({ _id: body.batchId, createdBy: actor.id });
      if (!batch) throw badRequest('That import was not found. Start it again.');
    } else {
      batch = await startBatch(
        actor,
        { fileName: body.fileName, totalRows: body.totalRows ?? rows.length },
        requestInfo,
      );
    }
    for (const alias of productAliases) await addProductAlias(alias.productId, alias.brand, alias.name);
  }

  const totals = {
    customersCreated: 0,
    customersMatched: 0,
    warrantiesCreated: 0,
    warrantiesExisting: 0,
    errors: 0,
  };
  const results = [];
  const seenInChunk = new Map(); // phone hash -> customer (check mode: rows earlier in this chunk)

  for (const [index, row] of rows.entries()) {
    const rowNumber = row.rowNumber ?? startRow + index;
    const read = readRow(row, { defaultBrand, products, findDealer, today });
    if (read.errors.length) {
      totals.errors += 1;
      results.push({
        row: rowNumber,
        outcome: 'error',
        errors: read.errors,
        unknownProduct: read.unknownProduct ?? null,
      });
      continue;
    }
    const { customer: input, brand, purchase, warnings } = read;
    const hash = phoneHashFor(input.phone);

    let existing =
      seenInChunk.get(hash) ??
      (await Customer.findOne({ $or: [{ phoneHash: hash }, { altPhoneHash: hash }] }).lean());
    let customerOutcome = existing ? 'matched' : 'new';

    // Does this purchase already exist (same serial, or same import key)?
    let warrantyOutcome = purchase ? 'new' : 'none';
    let importKey = null;
    if (purchase) {
      importKey = importKeyFor([
        hash,
        brand,
        nameKey(purchase.productSnapshot.name),
        purchase.purchaseDay,
        nameKey(purchase.invoiceNo),
        purchase.serialKey ?? '',
      ]);
      const serialOwner = purchase.serialKey
        ? await Warranty.findOne({ brand, serialKey: purchase.serialKey }).select('code customer').lean()
        : null;
      if (serialOwner && (!existing || String(serialOwner.customer) !== String(existing._id))) {
        totals.errors += 1;
        results.push({
          row: rowNumber,
          outcome: 'error',
          errors: [`Serial number already registered to someone else (${serialOwner.code})`],
        });
        continue;
      }
      if (serialOwner || (await Warranty.exists({ importKey }))) warrantyOutcome = 'exists';
    }

    if (apply) {
      if (existing) {
        await Customer.updateOne({ _id: existing._id }, blanksToFill(existing, input, brand));
      } else {
        try {
          existing = await createCustomerRecord(
            actor,
            { ...input, brands: brand ? [brand] : [] },
            { source: 'import', importBatch: batch._id },
          );
          await recordServiceEvent({
            customer: existing._id,
            type: 'customer_imported',
            actor,
            data: { batch: String(batch._id), row: rowNumber },
          });
        } catch (error) {
          if (error?.code !== 'CUSTOMER_EXISTS') throw error;
          existing = await Customer.findOne({ $or: [{ phoneHash: hash }, { altPhoneHash: hash }] }).lean();
          customerOutcome = 'matched';
        }
      }
      if (warrantyOutcome === 'new') {
        try {
          const warranty = await saveWarranty(actor, {
            customer: existing._id,
            brand,
            ...purchase,
            registeredVia: 'import',
            importKey,
            importBatch: batch._id,
          });
          await recordServiceEvent({
            customer: existing._id,
            warranty: warranty._id,
            type: 'warranty_registered',
            actor,
            data: { code: warranty.code, product: warranty.productSnapshot.name, imported: true },
          });
        } catch (error) {
          // Added by an earlier run (or a second copy of the row): nothing to do.
          if (error?.code === 11000 || error?.code === 'SERIAL_TAKEN') warrantyOutcome = 'exists';
          else throw error;
        }
      }
    }
    if (!existing) seenInChunk.set(hash, { _id: null, pending: true });
    else seenInChunk.set(hash, existing);

    totals[customerOutcome === 'new' ? 'customersCreated' : 'customersMatched'] += 1;
    if (warrantyOutcome === 'new') totals.warrantiesCreated += 1;
    if (warrantyOutcome === 'exists') totals.warrantiesExisting += 1;
    results.push({
      row: rowNumber,
      outcome: customerOutcome,
      warranty: warrantyOutcome,
      customerCode: existing?.code ?? null,
      warnings,
      errors: [],
    });
  }

  if (batch) {
    const lastRow = (rows.at(-1).rowNumber ?? startRow + rows.length - 1) + 1;
    await CustomerImport.updateOne(
      { _id: batch._id },
      {
        $inc: Object.fromEntries(Object.entries(totals).map(([key, value]) => [`totals.${key}`, value])),
        $max: { nextRow: lastRow },
        ...(body.finished ? { $set: { finishedAt: new Date() } } : {}),
      },
    );
  }
  return { batchId: batch ? String(batch._id) : null, applied: Boolean(apply), results, totals };
}

/** The person's recent imports, newest first, to carry on one that stopped half-way. */
export async function recentImports(actor) {
  const batches = await CustomerImport.find({ createdBy: actor.id }).sort({ createdAt: -1 }).limit(10).lean();
  return batches.map((batch) => ({
    id: String(batch._id),
    fileName: batch.fileName,
    totalRows: batch.totalRows,
    nextRow: batch.nextRow,
    totals: batch.totals,
    finishedAt: batch.finishedAt,
    createdAt: batch.createdAt,
  }));
}
