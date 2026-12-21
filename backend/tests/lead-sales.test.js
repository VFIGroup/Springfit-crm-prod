import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let ingestLead;
let Product;
let Customer;
let ServiceEvent;
let admin;
let teamLead;
let exec;
let otherExec;
let outsider;
let product;

let phoneCounter = 0;
const nextPhone = () => `+91 96${String(++phoneCounter).padStart(8, '0')}`;

async function leadFor(owner, team, overrides = {}) {
  const { lead } = await ingestLead(
    { name: 'Sale Lead', phone: nextPhone(), brand: 'springfit', source: 'meta', ...overrides },
    { placement: { assignedTo: owner.user._id, team: team?._id ?? null, region: null } },
  );
  return String(lead._id);
}

const markSale = (person, id, sale) =>
  person.api.post(`/leads/${id}/status`, { note: 'Bought in store', status: 'sale', sale });

before(async () => {
  server = await startTestServer();
  ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
  ({ Product } = await import('#modules/customer/product.model.js'));
  ({ Customer } = await import('#modules/customer/customer.model.js'));
  ({ ServiceEvent } = await import('#modules/service/service-event.model.js'));
  const region = await server.createRegion('West');
  const team = await server.createTeam('Sales West', region);
  admin = await server.signedIn({ role: 'admin' });
  teamLead = await server.signedIn({ role: 'team-lead', team, name: 'Tara Lead' });
  exec = await server.signedIn({ role: 'sales-exec', team, name: 'Ravi Seller' });
  otherExec = await server.signedIn({ role: 'sales-exec', team, name: 'Sana Seller' });
  outsider = await server.signedIn({ role: 'sales-exec', name: 'Olu Outside' });
  exec.team = team;
  otherExec.team = team;
  product = await Product.create({
    brand: 'springfit',
    name: 'Cloud Comfort Mattress',
    sizes: [{ size: '72x36x6', price: 18500 }],
  });
});

after(async () => {
  await server?.stop();
});

describe('Marking a lead Sale', () => {
  it('needs what was sold and the price', async () => {
    const id = await leadFor(exec, exec.team);
    const res = await exec.api.post(`/leads/${id}/status`, { note: 'Bought', status: 'sale' });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'SALE_DETAILS_REQUIRED');
    assert.equal((await markSale(exec, id, { items: [] })).status, 400);
    assert.equal((await markSale(exec, id, { items: [{ name: 'Bed' }] })).status, 400, 'price needed');
    assert.equal((await markSale(exec, id, { items: [{ name: 'Bed', unitPrice: 0 }] })).status, 400);
  });

  it('records the products and the total, using the catalogue name', async () => {
    const id = await leadFor(exec, exec.team);
    const res = await markSale(exec, id, {
      items: [
        {
          productId: String(product._id),
          name: 'typed differently',
          size: '72x36x6',
          quantity: 2,
          unitPrice: 18500,
        },
        { name: 'Pillow', quantity: 3, unitPrice: 999.5 },
      ],
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { sale } = res.body.data.lead;
    assert.equal(sale.items[0].name, 'Cloud Comfort Mattress');
    assert.equal(sale.items[0].productId, String(product._id));
    assert.equal(sale.items[1].productId, null);
    assert.equal(sale.total, 2 * 18500 + 3 * 999.5);
    assert.ok(sale.at);

    const timeline = await exec.api.get(`/leads/${id}/activity`);
    const change = timeline.body.data.activities.find((activity) => activity.type === 'status_changed');
    assert.equal(change.data.sale.total, sale.total);
  });

  it('refuses a product that is not in the catalogue', async () => {
    const id = await leadFor(exec, exec.team);
    const res = await markSale(exec, id, {
      items: [{ productId: '64b000000000000000000000', name: 'Ghost', unitPrice: 100 }],
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'PRODUCT_NOT_FOUND');
  });

  it('makes the buyer a customer, or links the one with the same number', async () => {
    const phone = nextPhone();
    const id = await leadFor(exec, exec.team, { phone, name: 'Meera Buyer', city: 'Pune' });
    const res = await markSale(exec, id, { items: [{ name: 'Sofa bed', unitPrice: 42000 }] });
    assert.equal(res.status, 200);
    const customerId = res.body.data.lead.customerId;
    assert.ok(customerId, 'linked to a customer');
    const customer = await Customer.findById(customerId).lean();
    assert.equal(customer.name, 'Meera Buyer');
    assert.equal(customer.source, 'lead');
    const events = await ServiceEvent.find({ customer: customerId }).lean();
    assert.deepEqual(events.map((event) => event.type).sort(), ['customer_created', 'lead_sale']);
    assert.equal(events.find((event) => event.type === 'lead_sale').data.total, 42000);

    // The same person buys again later (a new enquiry): the same customer, one more sale event.
    const again = await leadFor(otherExec, otherExec.team, { phone, brand: 'serta' });
    const second = await markSale(otherExec, again, { items: [{ name: 'Pillow', unitPrice: 1500 }] });
    assert.equal(second.body.data.lead.customerId, customerId);
    assert.equal(await Customer.countDocuments({ phoneHash: customer.phoneHash }), 1);
    const updated = await Customer.findById(customerId).lean();
    assert.ok(updated.brands.includes('serta'));
    assert.equal(await ServiceEvent.countDocuments({ customer: customerId, type: 'lead_sale' }), 2);
  });

  it('a manager can correct the sale; the sale date stays and no second customer event is added', async () => {
    const id = await leadFor(exec, exec.team);
    const first = await markSale(exec, id, { items: [{ name: 'Bed', unitPrice: 30000 }] });
    const { at } = first.body.data.lead.sale;
    const customerId = first.body.data.lead.customerId;

    // The seller can fix a typo the same day; a day later only a manager can.
    const typo = await markSale(exec, id, { items: [{ name: 'Bed', unitPrice: 31000 }] });
    assert.equal(typo.status, 200, JSON.stringify(typo.body));
    assert.equal(typo.body.data.lead.sale.at, at);
    const { Lead } = await import('#modules/lead/lead.model.js');
    await Lead.updateOne({ _id: id }, { $set: { 'sale.at': new Date(Date.now() - 25 * 60 * 60 * 1000) } });
    const late = await markSale(exec, id, { items: [{ name: 'Bed', unitPrice: 1 }] });
    assert.equal(late.status, 403);
    assert.equal(late.body.code, 'SALE_LOCKED');
    const fixed = await markSale(admin, id, { items: [{ name: 'Bed', quantity: 1, unitPrice: 28000 }] });
    assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
    assert.equal(fixed.body.data.lead.sale.total, 28000);
    assert.ok(new Date(fixed.body.data.lead.sale.at) < new Date(at), 'keeps the day it was sold');
    assert.equal(await ServiceEvent.countDocuments({ customer: customerId, type: 'lead_sale' }), 1);

    const same = await markSale(admin, id, { items: [{ name: 'Bed', quantity: 1, unitPrice: 28000 }] });
    assert.equal(same.status, 200, 'saving the same details again only adds the note');
    assert.equal(same.body.data.lead.sale.total, 28000);
  });

  it('a call that ends in a sale takes the details too', async () => {
    const id = await leadFor(exec, exec.team);
    const missing = await exec.api.post(`/leads/${id}/calls`, {
      outcome: 'connected',
      status: 'sale',
      note: 'Buying today',
    });
    assert.equal(missing.status, 400);
    const res = await exec.api.post(`/leads/${id}/calls`, {
      outcome: 'connected',
      status: 'sale',
      note: 'Bought the recliner',
      sale: { items: [{ name: 'Recliner', quantity: 1, unitPrice: 55000 }] },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.lead.sale.total, 55000);
  });

  it('moving a sold lead back to open clears the sale', async () => {
    const id = await leadFor(exec, exec.team);
    await markSale(exec, id, { items: [{ name: 'Bed', unitPrice: 30000 }] });
    const reopened = await admin.api.post(`/leads/${id}/status`, { note: 'Returned', status: 'interested' });
    assert.equal(reopened.status, 200);
    assert.equal(reopened.body.data.lead.sale, null);
  });
});

describe('My customers (sales list)', () => {
  it('a sales exec sees their own sales; their team lead sees the team’s, with totals', async () => {
    const before = (await exec.api.get('/leads/sales')).body.data.totals;
    const mine = await leadFor(exec, exec.team, { name: 'Kabir Mine' });
    await markSale(exec, mine, { items: [{ name: 'Topper', quantity: 2, unitPrice: 5000 }] });
    const theirs = await leadFor(otherExec, otherExec.team, { name: 'Zoya Theirs' });
    await markSale(otherExec, theirs, { items: [{ name: 'Topper', unitPrice: 5000 }] });
    const far = await leadFor(outsider, null, { name: 'Far Away' });
    await markSale(outsider, far, { items: [{ name: 'Topper', unitPrice: 5000 }] });

    const res = await exec.api.get('/leads/sales');
    assert.equal(res.status, 200);
    const names = res.body.data.sales.map((sale) => sale.name);
    assert.ok(names.includes('Kabir Mine'));
    assert.ok(!names.includes('Zoya Theirs') && !names.includes('Far Away'));
    assert.equal(res.body.data.totals.count, before.count + 1);
    assert.equal(res.body.data.totals.amount, before.amount + 10000);
    assert.equal(res.body.data.totals.pieces, before.pieces + 2);
    assert.ok(res.body.data.sales[0].customerCode, 'the customer code is shown');
    assert.match(res.body.data.sales[0].phone, /X/, 'the phone is masked');

    const team = (await teamLead.api.get('/leads/sales?limit=100')).body.data.sales.map((sale) => sale.name);
    assert.ok(team.includes('Kabir Mine') && team.includes('Zoya Theirs') && !team.includes('Far Away'));

    const searched = await teamLead.api.get('/leads/sales?search=zoya');
    assert.deepEqual(
      searched.body.data.sales.map((sale) => sale.name),
      ['Zoya Theirs'],
    );
    const future = new Date(Date.now() + 86_400_000).toISOString();
    assert.equal((await exec.api.get(`/leads/sales?from=${future}`)).body.data.totals.count, 0);
  });

  it('the Sale form finds catalogue products for the lead’s brand', async () => {
    const res = await exec.api.get('/leads/sale-products?search=cloud&brand=springfit');
    assert.equal(res.status, 200);
    const [found] = res.body.data.products;
    assert.equal(found.name, 'Cloud Comfort Mattress');
    assert.deepEqual(found.sizes, [{ size: '72x36x6', price: 18500 }]);
    assert.equal(
      (await exec.api.get('/leads/sale-products?brand=serta&search=cloud')).body.data.products.length,
      0,
    );
  });
});

describe('Sales Exec role (since 2026-12-21)', () => {
  it('can’t add leads or open Tickets, Customers and Warranties', async () => {
    assert.equal(
      (await exec.api.post('/leads', { name: 'X', phone: nextPhone(), brand: 'serta' })).status,
      403,
    );
    assert.equal((await exec.api.get('/customers')).status, 403);
    assert.equal((await exec.api.get('/tickets')).status, 403);
  });
});
