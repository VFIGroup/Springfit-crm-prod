import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

let server;
let admin; // Admin: customer.contact.view, customer.manage
let cce; // Sales Exec: customer.view + service.work, contacts masked
let otherCce;
let fieldExec;
let models;
let parse;
let days;

const phone = (n) => `+91 98765 4${String(n).padStart(4, '0')}`;
let phoneCounter = 0;
const nextPhone = () => phone((phoneCounter += 1));

async function addCustomer(body = {}, who = cce) {
  const res = await who.api.post('/customers', { name: 'Asha Verma', phone: nextPhone(), ...body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.customer;
}

async function addProduct(body = {}) {
  const res = await admin.api.post('/products', {
    brand: 'springfit',
    name: `Ortho Plus ${Math.random().toString(36).slice(2, 7)}`,
    category: 'mattress',
    size: '72x36',
    warrantyMonths: 60,
    fullCoverMonths: 12,
    mrp: 20000,
    ...body,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.product;
}

async function register(body, who = cce) {
  return who.api.post('/warranties', { brand: 'springfit', purchaseDay: days.istDay(), ...body });
}

before(async () => {
  const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'vfi-customers-'));
  server = await startTestServer({ env: { UPLOAD_DIR: uploadDir } });
  admin = await server.signedIn({ role: 'admin' });
  cce = await server.signedIn({ role: 'sales-exec' });
  otherCce = await server.signedIn({ role: 'sales-exec' });
  fieldExec = await server.signedIn({ role: 'field-exec' });
  const { Customer } = await import('#modules/customer/customer.model.js');
  const { Warranty } = await import('#modules/customer/warranty.model.js');
  const { Product } = await import('#modules/customer/product.model.js');
  const { ServiceEvent } = await import('#modules/service/service-event.model.js');
  models = { Customer, Warranty, Product, ServiceEvent };
  parse = await import('#modules/customer/import.parse.js');
  days = await import('#utils/days.js');
});

after(async () => {
  await server?.stop();
});

describe('Customers', () => {
  it('stores phone, email and address encrypted only', async () => {
    const customer = await addCustomer({
      phone: '+91 98765 49999',
      altPhone: '98765 48888',
      email: 'asha.verma@example.com',
      address: '12 Example Lane, Sector 9',
      city: 'Pune',
      pincode: '411001',
    });
    const raw = JSON.stringify(await models.Customer.findById(customer.id).lean());
    for (const secret of ['9876549999', '9876548888', 'asha.verma@example.com', 'Example Lane']) {
      assert.ok(!raw.includes(secret), `${secret} stored in plain text`);
    }
    assert.match(customer.code, /^C-\d{6}$/);
  });

  it('masks contacts for CCEs and shows them to people with customer.contact.view', async () => {
    const created = await addCustomer({ email: 'masked.buyer@example.com', address: '4 Demo Road' });
    const masked = (await cce.api.get(`/customers/${created.id}`)).body.data;
    assert.equal(masked.customer.contactMasked, true);
    assert.match(masked.customer.phone, /X/);
    assert.equal(masked.customer.phoneDial, null);
    assert.equal(masked.customer.address, null);
    assert.equal(masked.customer.hasAddress, true);
    assert.equal(masked.customer.email, 'ma•••@example.com');
    assert.equal(masked.canReveal, true);

    const full = (await admin.api.get(`/customers/${created.id}`)).body.data;
    assert.equal(full.customer.contactMasked, false);
    assert.match(full.customer.phoneDial, /^\+9198765/);
    assert.equal(full.customer.address, '4 Demo Road');
    assert.equal(full.customer.email, 'masked.buyer@example.com');
  });

  it('reveals contacts one customer at a time, logged, sharing the daily limit with lead phones (3 in tests)', async () => {
    const reveals = await server.signedIn({ role: 'sales-exec' });
    const customers = [await addCustomer(), await addCustomer(), await addCustomer()];
    // A lead phone revealed earlier today uses one of the three.
    await server.models.AuditLog.create({
      actor: reveals.user._id,
      action: 'lead.phone_reveal',
      targetType: 'lead',
      targetId: '6750a0000000000000000099',
    });
    const first = await reveals.api.post(`/customers/${customers[0].id}/reveal`);
    assert.equal(first.status, 200);
    assert.match(first.body.data.contact.phoneDial, /^\+91/);
    assert.equal(first.body.data.contact.remaining, 1);
    // The same customer again doesn't count twice.
    assert.equal(
      (await reveals.api.post(`/customers/${customers[0].id}/reveal`)).body.data.contact.remaining,
      1,
    );
    assert.equal((await reveals.api.post(`/customers/${customers[1].id}/reveal`)).status, 200);
    const blocked = await reveals.api.post(`/customers/${customers[2].id}/reveal`);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.code, 'REVEAL_LIMIT_REACHED');

    const logged = await server.models.AuditLog.countDocuments({
      actor: reveals.user._id,
      action: 'customer.contact_reveal',
    });
    assert.equal(logged, 3);
  });

  it('one customer per phone number (main or second number)', async () => {
    const existing = await addCustomer({ phone: '+91 98765 47777', altPhone: '+91 98765 47778' });
    const same = await cce.api.post('/customers', { name: 'Someone', phone: '098765 47777' });
    assert.equal(same.status, 409);
    assert.equal(same.body.code, 'CUSTOMER_EXISTS');
    assert.equal(same.body.details[0].customerId, existing.id);
    const second = await cce.api.post('/customers', { name: 'Someone', phone: '9876547778' });
    assert.equal(second.status, 409);
  });

  it('finds customers by phone, name, code, email and pincode', async () => {
    const customer = await addCustomer({
      name: 'Meera Kulkarni',
      phone: '+91 98765 46666',
      email: 'meera.k@example.com',
      pincode: '560001',
    });
    const find = async (q) =>
      (await cce.api.get(`/customers?q=${encodeURIComponent(q)}`)).body.data.customers;
    assert.ok((await find('98765 46666')).some((c) => c.id === customer.id));
    assert.ok((await find('kulk')).some((c) => c.id === customer.id));
    assert.ok((await find('meera kul')).some((c) => c.id === customer.id));
    assert.ok((await find(customer.code.toLowerCase())).some((c) => c.id === customer.id));
    assert.ok((await find('MEERA.K@example.com')).some((c) => c.id === customer.id));
    assert.ok((await find('560001')).some((c) => c.id === customer.id));
    assert.equal((await find('98765 40000')).length, 0);

    const lookup = await cce.api.get(`/customers/lookup?phone=${encodeURIComponent('+919876546666')}`);
    assert.equal(lookup.body.data.customer.id, customer.id);
    const none = await cce.api.get('/customers/lookup?phone=9876540001');
    assert.equal(none.body.data.customer, null);
  });

  it('edits keep contacts encrypted and log which fields changed, not their values', async () => {
    const customer = await addCustomer();
    const res = await cce.api.patch(`/customers/${customer.id}`, {
      email: 'new.address@example.com',
      city: 'Nashik',
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const entry = await server.models.AuditLog.findOne({
      action: 'customer.update',
      targetId: customer.id,
    }).lean();
    assert.deepEqual(entry.changes.fields.sort(), ['city', 'email']);
    assert.ok(!JSON.stringify(entry).includes('new.address'));
    // Taking another customer's number is refused.
    const other = await addCustomer();
    const otherPhone = (await admin.api.get(`/customers/${other.id}`)).body.data.customer.phoneDial;
    const clash = await cce.api.patch(`/customers/${customer.id}`, { phone: otherPhone });
    assert.equal(clash.status, 409);
    assert.equal(clash.body.code, 'CUSTOMER_EXISTS');
  });

  it('keeps field executives out', async () => {
    assert.equal((await fieldExec.api.get('/customers')).status, 403);
    assert.equal((await fieldExec.api.get('/warranties')).status, 403);
    assert.equal((await fieldExec.api.get('/products')).status, 403);
  });

  it('records a timeline and an email preference', async () => {
    const customer = await addCustomer();
    const off = await cce.api.post(`/customers/${customer.id}/email-preference`, { emailUpdates: false });
    assert.equal(off.body.data.customer.emailUpdates, false);
    const timeline = (await cce.api.get(`/customers/${customer.id}/timeline`)).body.data.events;
    assert.deepEqual(
      timeline.map((event) => event.type),
      ['email_preference', 'customer_created'],
    );
  });
});

describe('Products and warranties', () => {
  it('works out end days from the product term, including leap days and month ends', async () => {
    const product = await addProduct({ warrantyMonths: 12, fullCoverMonths: 6 });
    const customer = await addCustomer();
    const res = await register({ customerId: customer.id, productId: product.id, purchaseDay: '2024-02-29' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const { warranty } = res.body.data;
    assert.equal(warranty.endDay, '2025-02-28');
    assert.equal(warranty.fullCoverEndDay, '2024-08-28');
    assert.equal(warranty.state, 'expired');
    assert.match(warranty.code, /^W-\d{6}$/);
    assert.equal(warranty.customer.name, 'Asha Verma');
    assert.equal(warranty.customer.phone, undefined, 'no contacts inside a warranty');
  });

  it('keeps the term a warranty was registered with when the product changes', async () => {
    const product = await addProduct({ warrantyMonths: 60, fullCoverMonths: 12 });
    const customer = await addCustomer();
    const { warranty } = (await register({ customerId: customer.id, productId: product.id })).body.data;
    const edit = await admin.api.patch(`/products/${product.id}`, { warrantyMonths: 24 });
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    assert.equal(edit.body.data.product.fullCoverMonths, 12);
    const again = (await cce.api.get(`/warranties/${warranty.id}`)).body.data.warranty;
    assert.equal(again.productSnapshot.warrantyMonths, 60);
    assert.equal(again.endDay, warranty.endDay);
    // CCEs can't edit the catalog.
    assert.equal((await cce.api.patch(`/products/${product.id}`, { warrantyMonths: 6 })).status, 403);
  });

  it('a serial is unique per brand: cancelling frees it, voiding does not', async () => {
    const product = await addProduct();
    const customer = await addCustomer();
    const first = await register({
      customerId: customer.id,
      productId: product.id,
      serialNo: 'sf-2026 0001',
    });
    assert.equal(first.status, 201);
    const dup = await register({ customerId: customer.id, productId: product.id, serialNo: 'SF20260001' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.code, 'SERIAL_TAKEN');
    const check = await cce.api.get('/warranties/check?brand=springfit&serial=SF-2026-0001');
    assert.equal(check.body.data.available, false);
    // Another brand may use the same serial.
    const serta = await register({
      customerId: customer.id,
      brand: 'serta',
      product: { name: 'Serta Classic', warrantyMonths: 120 },
      serialNo: 'SF20260001',
    });
    assert.equal(serta.status, 201, JSON.stringify(serta.body));

    // Cancel (a mistake) frees the serial…
    const cancel = await admin.api.post(`/warranties/${first.body.data.warranty.id}/cancel`, {
      note: 'Typed twice',
    });
    assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
    assert.equal(cancel.body.data.warranty.state, 'cancelled');
    const reuse = await register({ customerId: customer.id, productId: product.id, serialNo: 'SF20260001' });
    assert.equal(reuse.status, 201);
    // …void (misuse) does not.
    const voided = await admin.api.post(`/warranties/${reuse.body.data.warranty.id}/void`, {
      reasons: ['water'],
      note: 'Water marks across the base',
    });
    assert.equal(voided.status, 200);
    assert.equal(voided.body.data.warranty.state, 'void');
    const blocked = await register({
      customerId: customer.id,
      productId: product.id,
      serialNo: 'SF20260001',
    });
    assert.equal(blocked.status, 409);
    // Only managers cancel; CCEs can't void.
    assert.equal(
      (await cce.api.post(`/warranties/${serta.body.data.warranty.id}/cancel`, { note: 'no' })).status,
      403,
    );
    assert.equal(
      (
        await cce.api.post(`/warranties/${serta.body.data.warranty.id}/void`, {
          reasons: ['burn'],
          note: 'Burnt',
        })
      ).status,
      403,
    );
    // A void warranty can't be edited.
    const edit = await cce.api.patch(`/warranties/${reuse.body.data.warranty.id}`, { invoiceNo: 'INV-1' });
    assert.equal(edit.status, 409);
  });

  it('registers for a new caller (creating the customer) or an existing one found by phone', async () => {
    const product = await addProduct();
    const phoneNumber = nextPhone();
    const first = await register({
      customer: { name: 'Rahul Demo', phone: phoneNumber, city: 'Indore' },
      productId: product.id,
    });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const second = await register({
      customer: { name: 'R. Demo', phone: phoneNumber },
      productId: product.id,
    });
    assert.equal(second.status, 201);
    assert.equal(second.body.data.warranty.customer.id, first.body.data.warranty.customer.id);
    const customer = await models.Customer.findById(first.body.data.warranty.customer.id).lean();
    assert.equal(customer.name, 'Rahul Demo', 'the existing customer is not renamed');
    assert.deepEqual(customer.brands, ['springfit']);
    assert.equal(customer.source, 'warranty');
  });

  it('refuses future purchase dates and products of another brand', async () => {
    const product = await addProduct();
    const customer = await addCustomer();
    const future = await register({
      customerId: customer.id,
      productId: product.id,
      purchaseDay: days.addDays(days.istDay(), 2),
    });
    assert.equal(future.status, 400);
    const wrongBrand = await register({ customerId: customer.id, productId: product.id, brand: 'durfi' });
    assert.equal(wrongBrand.status, 400);
  });

  it('lists warranties by state with counts', async () => {
    const product = await addProduct({ brand: 'amore', warrantyMonths: 12, fullCoverMonths: 12 });
    const customer = await addCustomer();
    const today = days.istDay();
    // Ends in about 10 days: expiring. Ended last year: expired. Fresh: active.
    await register({
      customerId: customer.id,
      brand: 'amore',
      productId: product.id,
      purchaseDay: days.addDays(days.addMonthsDay(today, -12), 11),
    });
    await register({
      customerId: customer.id,
      brand: 'amore',
      productId: product.id,
      purchaseDay: '2023-01-10',
    });
    await register({ customerId: customer.id, brand: 'amore', productId: product.id });
    const list = (await cce.api.get(`/warranties?brand=amore&customer=${customer.id}`)).body.data;
    assert.equal(list.counts.all, 3);
    assert.equal(list.counts.active, 2, 'active includes expiring');
    assert.equal(list.counts.expiring, 1);
    assert.equal(list.counts.expired, 1);
    const expiring = (await cce.api.get(`/warranties?brand=amore&customer=${customer.id}&state=expiring`))
      .body.data;
    assert.equal(expiring.warranties.length, 1);
    assert.equal(expiring.warranties[0].state, 'expiring');
  });

  it('an invoice attached to a warranty can be opened by other service staff', async () => {
    const product = await addProduct();
    const customer = await addCustomer();
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(500, 32)]);
    const upload = await request(server.app)
      .post(`${API}/service/files?kind=invoice`)
      .set('Authorization', `Bearer ${cce.accessToken}`)
      .set('Content-Type', 'application/pdf')
      .send(pdf);
    assert.equal(upload.status, 201);
    const fileId = upload.body.data.file.id;
    const res = await register({ customerId: customer.id, productId: product.id, invoiceFileId: fileId });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.warranty.invoiceFile, fileId);
    assert.equal((await otherCce.api.get(`/service/files/${fileId}`)).status, 200);
    assert.equal((await fieldExec.api.get(`/service/files/${fileId}`)).status, 403);
  });
});

describe('Importing customers', () => {
  let catalogProduct;
  const row = (overrides = {}) => ({
    name: 'Imported Buyer',
    phone: nextPhone(),
    email: 'imported@example.com',
    city: 'Jaipur',
    brand: 'Springfit',
    product: catalogProduct.name,
    purchaseDate: '15/03/2025',
    invoiceNo: 'INV-100',
    dealer: 'Some Shop',
    ...overrides,
  });

  before(async () => {
    catalogProduct = await addProduct({
      name: 'Dream Rest',
      size: '',
      warrantyMonths: 36,
      fullCoverMonths: 12,
    });
  });

  it('reads dates, brands, amounts and terms in common spreadsheet formats', () => {
    assert.equal(parse.parseDay('46000'), '2025-12-09');
    assert.equal(parse.parseDay('45658'), '2025-01-01');
    assert.equal(parse.parseDay('15/03/2025'), '2025-03-15');
    assert.equal(parse.parseDay('03/04/2025'), '2025-04-03', 'day first');
    assert.equal(parse.parseDay('04/23/2025'), '2025-04-23', 'unless it cannot be');
    assert.equal(parse.parseDay('15-Mar-25'), '2025-03-15');
    assert.equal(parse.parseDay('15 March 2025'), '2025-03-15');
    assert.equal(parse.parseDay('Mar 15, 2025'), '2025-03-15');
    assert.equal(parse.parseDay('2025-03-15 00:00:00'), '2025-03-15');
    assert.equal(parse.parseDay('31/02/2025'), null);
    assert.equal(parse.parseDay('soon'), null);
    assert.equal(parse.parseBrand('SIMMONS BEAUTYREST'), 'simmons');
    assert.equal(parse.parseBrand('Springfit Mattress'), 'springfit');
    assert.equal(parse.parseBrand('Acme'), null);
    assert.equal(parse.parseAmount('₹ 12,500.00'), 12500);
    assert.equal(parse.parseMonths('5 Years'), 60);
    assert.equal(parse.parseMonths('18'), 18);
  });

  it('checking saves nothing; applying adds customers and warranties; applying again adds nothing', async () => {
    const rows = [row(), row(), row({ product: '', purchaseDate: '', invoiceNo: '' })];
    const before = await models.Customer.countDocuments();
    const warrantiesBefore = await models.Warranty.countDocuments();

    const check = await admin.api.post('/customers/import', { rows, startRow: 2 });
    assert.equal(check.status, 200, JSON.stringify(check.body));
    assert.deepEqual(check.body.data.totals, {
      customersCreated: 3,
      customersMatched: 0,
      warrantiesCreated: 2,
      warrantiesExisting: 0,
      errors: 0,
    });
    assert.equal(await models.Customer.countDocuments(), before);

    const apply = await admin.api.post('/customers/import', {
      rows,
      startRow: 2,
      apply: true,
      fileName: 'customers.xlsx',
      totalRows: 3,
      finished: true,
    });
    assert.equal(apply.status, 200, JSON.stringify(apply.body));
    assert.equal(await models.Customer.countDocuments(), before + 3);
    assert.equal(await models.Warranty.countDocuments(), warrantiesBefore + 2);
    const warranty = await models.Warranty.findOne({ importBatch: apply.body.data.batchId }).lean();
    assert.equal(warranty.purchaseDay, '2025-03-15');
    assert.equal(warranty.endDay, '2028-03-14');
    assert.equal(warranty.purchasedFrom, 'Some Shop');
    assert.equal(warranty.registeredVia, 'import');

    const again = await admin.api.post('/customers/import', { rows, startRow: 2, apply: true });
    assert.equal(again.body.data.totals.customersMatched, 3);
    assert.equal(again.body.data.totals.warrantiesExisting, 2);
    assert.equal(await models.Customer.countDocuments(), before + 3);
    assert.equal(await models.Warranty.countDocuments(), warrantiesBefore + 2);

    const audit = await server.models.AuditLog.countDocuments({ action: 'customer.import' });
    assert.equal(audit, 2);
    const imports = (await admin.api.get('/customers/imports')).body.data.imports;
    assert.equal(imports[1].nextRow, 5);
    assert.ok(imports[1].finishedAt);
  });

  it('fills in a known customer’s blanks without overwriting them', async () => {
    const existing = await addCustomer({ name: 'Original Name', city: '' });
    const phoneNumber = (await admin.api.get(`/customers/${existing.id}`)).body.data.customer.phoneDial;
    await admin.api.post('/customers/import', {
      rows: [
        row({
          name: 'Different Name',
          phone: phoneNumber,
          city: 'Kota',
          product: '',
          purchaseDate: '',
          invoiceNo: '',
        }),
      ],
      startRow: 2,
      apply: true,
    });
    const after = await models.Customer.findById(existing.id).lean();
    assert.equal(after.name, 'Original Name');
    assert.equal(after.city, 'Kota');
    assert.ok(after.emailEnc);
  });

  it('a product whose warranty is not set yet (from Shopify) is an error, not a warranty', async () => {
    const { Product } = await import('#modules/customer/product.model.js');
    await Product.create({
      brand: 'springfit',
      name: 'Quiet Cloud',
      source: 'shopify',
      shopifyKey: 'quiet cloud',
    });
    const check = await admin.api.post('/customers/import', {
      rows: [row({ product: 'Quiet Cloud' })],
      startRow: 2,
    });
    assert.equal(check.status, 200, JSON.stringify(check.body));
    const [result] = check.body.data.results;
    assert.equal(result.outcome, 'error');
    assert.match(result.errors.join(' '), /no warranty set yet/);
  });

  it('names the right spreadsheet row in errors, across chunks', async () => {
    const res = await admin.api.post('/customers/import', {
      rows: [row(), row({ phone: '12' }), row({ purchaseDate: 'next week' }), row({ brand: 'Acme' })],
      startRow: 252,
    });
    const errors = res.body.data.results.filter((result) => result.outcome === 'error');
    assert.deepEqual(
      errors.map((error) => [error.row, error.errors[0]]),
      [
        [253, 'Phone number is not valid'],
        [254, 'Purchase date not understood'],
        [255, 'Brand "Acme" not recognised'],
      ],
    );
  });

  it('asks about unknown products, and remembers the answer', async () => {
    const unknown = row({ product: 'DR Mattress 6in' });
    const check = await admin.api.post('/customers/import', { rows: [unknown], startRow: 2 });
    const [result] = check.body.data.results;
    assert.equal(result.outcome, 'error');
    assert.deepEqual(result.unknownProduct, { brand: 'springfit', name: 'DR Mattress 6in' });

    const mapped = await admin.api.post('/customers/import', {
      rows: [unknown],
      startRow: 2,
      apply: true,
      productAliases: [{ brand: 'springfit', name: 'DR Mattress 6in', productId: catalogProduct.id }],
    });
    assert.equal(mapped.body.data.totals.warrantiesCreated, 1, JSON.stringify(mapped.body));
    const product = await models.Product.findById(catalogProduct.id).lean();
    assert.ok(product.aliases.includes('dr mattress 6in'));

    // The next file with that name matches by itself.
    const next = await admin.api.post('/customers/import', {
      rows: [row({ product: 'dr  mattress 6IN' })],
      startRow: 2,
    });
    assert.equal(next.body.data.totals.errors, 0);

    // A file that gives the term itself doesn't need the catalog.
    const ownTerm = await admin.api.post('/customers/import', {
      rows: [row({ product: 'Old Model X', warrantyMonths: '2 years' })],
      startRow: 2,
    });
    assert.equal(ownTerm.body.data.totals.errors, 0);
  });

  it('refuses a serial that belongs to another customer, and keeps the import for managers', async () => {
    await admin.api.post('/customers/import', {
      rows: [row({ serialNo: 'IMP-777' })],
      startRow: 2,
      apply: true,
    });
    const clash = await admin.api.post('/customers/import', {
      rows: [row({ serialNo: 'imp 777' })],
      startRow: 2,
    });
    assert.equal(clash.body.data.results[0].outcome, 'error');
    assert.match(clash.body.data.results[0].errors[0], /already registered/);
    assert.equal((await cce.api.post('/customers/import', { rows: [row()], startRow: 2 })).status, 403);
    // No contact details in the results.
    assert.ok(!JSON.stringify(clash.body).includes('98765'));
  });

  it('imports the product catalog (check, then apply; matching rows update)', async () => {
    const rows = [
      {
        brand: 'Durfi',
        code: 'DF-01',
        name: 'Durfi Comfort',
        size: 'Queen',
        warrantyMonths: '7 years',
        fullCoverMonths: '2 years',
        mrp: '₹ 18,000',
      },
      { brand: 'Durfi', code: 'DF-02', name: 'Durfi Air', warrantyMonths: '' },
    ];
    const check = await admin.api.post('/products/import', { rows });
    assert.equal(check.status, 200, JSON.stringify(check.body));
    assert.deepEqual(check.body.data.totals, { created: 1, updated: 0, errors: 1 });
    assert.equal(await models.Product.countDocuments({ brand: 'durfi' }), 0);
    await admin.api.post('/products/import', { rows, apply: true });
    const again = await admin.api.post('/products/import', {
      rows: [{ ...rows[0], mrp: '19000' }],
      apply: true,
    });
    assert.deepEqual(again.body.data.totals, { created: 0, updated: 1, errors: 0 });
    const product = await models.Product.findOne({ brand: 'durfi' }).lean();
    assert.equal(product.warrantyMonths, 84);
    assert.equal(product.fullCoverMonths, 24);
    assert.equal(product.mrp, 19000);
  });
});
