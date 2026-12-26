import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

// Made-up store, app credentials and buyers only.
const SHOP = 'demo-store.myshopify.com';
const SECRET = 'demo_secret_for_tests_only_1234567890';

let server;
let admin;
let cce;
let models;
let sync;
let fake;

let phoneCounter = 0;
const nextPhone = () => `+91 98765 6${String((phoneCounter += 1)).padStart(4, '0')}`;
let idCounter = 5000;
const nextId = () => (idCounter += 1);
let webhookCounter = 0;

// ---- A fake Shopify (Admin API) for the sync tests ----

function startFakeShopify() {
  const state = {
    orders: [],
    subscriptions: [],
    calls: [],
    throttleOnce: false,
    tokens: 0,
    products: [],
    variants: [],
    denyProducts: false,
    failOrders: false,
  };
  const httpServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const send = (status, json) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      state.calls.push(req.url);
      if (req.url === `/${SHOP}/admin/oauth/access_token`) {
        const form = new URLSearchParams(body);
        if (form.get('client_secret') !== SECRET) return send(400, { error: 'invalid_client' });
        state.tokens += 1;
        return send(200, {
          access_token: `token-${state.tokens}`,
          scope: 'read_orders,read_all_orders,read_customers',
          expires_in: 86399,
        });
      }
      if (req.url !== `/${SHOP}/admin/api/2026-10/graphql.json`) return send(404, {});
      const { query, variables } = JSON.parse(body);
      if (query.includes('webhookSubscriptionCreate')) {
        state.subscriptions.push({
          id: `gid://shopify/WebhookSubscription/${state.subscriptions.length + 1}`,
          topic: variables.topic,
          uri: variables.uri,
        });
        return send(200, {
          data: {
            webhookSubscriptionCreate: {
              webhookSubscription: { id: 'x', topic: variables.topic },
              userErrors: [],
            },
          },
        });
      }
      if (query.includes('webhookSubscriptions')) {
        return send(200, { data: { webhookSubscriptions: { nodes: state.subscriptions } } });
      }
      if (query.includes('productVariants(') || query.includes('products(')) {
        if (state.denyProducts)
          return send(200, {
            errors: [{ message: 'Access denied for products field.', extensions: { code: 'ACCESS_DENIED' } }],
            data: null,
          });
        const field = query.includes('productVariants(') ? 'productVariants' : 'products';
        const nodes = field === 'products' ? state.products : state.variants;
        return send(200, { data: { [field]: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } });
      }
      if (query.includes('order(id:')) {
        const node = state.orders.find((order) => order.id === variables.id) ?? null;
        return send(200, { data: { order: node } });
      }
      if (query.includes('orders(')) {
        // A Shopify error on the second page: the first page was read and applied.
        if (state.failOrders && variables.after)
          return send(200, {
            errors: [{ message: 'Access denied', extensions: { code: 'ACCESS_DENIED' } }],
            data: null,
          });
        if (state.throttleOnce) {
          state.throttleOnce = false;
          return send(200, {
            errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }],
            extensions: {
              cost: { requestedQueryCost: 60, throttleStatus: { currentlyAvailable: 50, restoreRate: 100 } },
            },
          });
        }
        const start = variables.after ? Number(variables.after) : 0;
        const nodes = state.orders.slice(start, start + variables.first);
        const end = start + nodes.length;
        return send(200, {
          data: {
            orders: { nodes, pageInfo: { hasNextPage: end < state.orders.length, endCursor: String(end) } },
          },
        });
      }
      return send(200, { data: {} });
    });
  });
  return new Promise((resolve) => {
    httpServer.listen(0, '127.0.0.1', () =>
      resolve({ state, httpServer, origin: `http://127.0.0.1:${httpServer.address().port}` }),
    );
  });
}

// ---- Webhook bodies (Shopify's REST order JSON) ----

function restOrder({
  id = nextId(),
  phone = nextPhone(),
  updatedAt = '2026-12-10T10:00:00+05:30',
  financial = 'paid',
  fulfillment = null,
  cancelledAt = null,
  email = 'buyer@example.com',
  lines,
} = {}) {
  return {
    id,
    name: `#${id}`,
    created_at: '2026-12-10T09:55:00+05:30',
    processed_at: '2026-12-10T09:55:00+05:30',
    updated_at: updatedAt,
    cancelled_at: cancelledAt,
    financial_status: financial,
    fulfillment_status: fulfillment,
    total_price: '24000.00',
    currency: 'INR',
    email,
    phone: null,
    billing_address: {
      name: 'Demo Buyer',
      address1: '1 Example Road',
      city: 'Pune',
      province: 'Maharashtra',
      zip: '411001',
      phone,
    },
    shipping_address: {
      name: 'Demo Buyer',
      address1: '1 Example Road',
      city: 'Pune',
      province: 'Maharashtra',
      zip: '411001',
      phone,
    },
    customer: { first_name: 'Demo', last_name: 'Buyer' },
    line_items: lines ?? [
      {
        id: id * 10 + 1,
        sku: 'SF-OP6',
        title: 'Ortho Plus',
        variant_title: '72x36x6',
        quantity: 2,
        current_quantity: 2,
        price: '12000.00',
      },
    ],
  };
}

function deliver(order, { topic = 'orders/create', webhookId, secret = SECRET, shop = SHOP } = {}) {
  const body = JSON.stringify(order);
  return request(server.app)
    .post(`${API}/webhooks/shopify`)
    .set('Content-Type', 'application/json')
    .set('X-Shopify-Shop-Domain', shop)
    .set('X-Shopify-Topic', topic)
    .set('X-Shopify-Webhook-Id', webhookId ?? `wh-${(webhookCounter += 1)}`)
    .set('X-Shopify-Hmac-Sha256', createHmac('sha256', secret).update(body).digest('base64'))
    .send(body);
}

/** Delivers and waits until the worker has applied it. */
async function deliverAndApply(order, options = {}) {
  const webhookId = options.webhookId ?? `wh-${(webhookCounter += 1)}`;
  const res = await deliver(order, { ...options, webhookId });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { ShopifyEvent } = models;
  let event;
  for (let i = 0; i < 100; i += 1) {
    event = await ShopifyEvent.findOne({ webhookId }).lean();
    if (event && ['done', 'ignored', 'failed'].includes(event.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.ok(event && event.status !== 'failed', `delivery not applied: ${JSON.stringify(event?.error)}`);
  return event;
}

const orderOf = (id) => models.Order.findOne({ store: SHOP, shopifyId: String(id) }).lean();

before(async () => {
  fake = await startFakeShopify();
  server = await startTestServer({
    env: {
      SHOPIFY_STORES: `${SHOP}=springfit`,
      SHOPIFY_CLIENT_IDS: `${SHOP}=democlientid000000000001`,
      SHOPIFY_CLIENT_SECRETS: `${SHOP}=${SECRET}`,
      SHOPIFY_API_ORIGIN: fake.origin,
      SHOPIFY_WEBHOOK_URL: 'https://crm.demo.test/api/v1/webhooks/shopify',
    },
  });
  admin = await server.signedIn({ role: 'admin' });
  cce = await server.signedIn({ role: 'cce' });
  const { Order } = await import('#modules/customer/order.model.js');
  const { Customer } = await import('#modules/customer/customer.model.js');
  const { Warranty } = await import('#modules/customer/warranty.model.js');
  const { ServiceEvent } = await import('#modules/service/service-event.model.js');
  const { ShopifyEvent, ShopifySku, ShopifyStoreState } =
    await import('#modules/integration/shopify/shopify.models.js');
  models = { Order, Customer, Warranty, ServiceEvent, ShopifyEvent, ShopifySku, ShopifyStoreState };
  sync = await import('#modules/integration/shopify/shopify.sync.js');
  const res = await admin.api.post('/products', {
    brand: 'springfit',
    code: 'SF-OP6',
    name: 'Ortho Plus',
    size: '72x36x6',
    category: 'mattress',
    warrantyMonths: 120,
    fullCoverMonths: 24,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
});

after(async () => {
  await server?.stop();
  fake?.httpServer.close();
});

describe('Shopify webhook', () => {
  it('refuses a wrong signature or an unknown store, and saves nothing', async () => {
    const order = restOrder();
    const bad = await deliver(order, { secret: 'not-the-secret-0000000000000000' });
    assert.equal(bad.status, 401);
    const unknown = await deliver(order, { shop: 'someone-else.myshopify.com' });
    assert.equal(unknown.status, 401);
    assert.equal(await orderOf(order.id), null);
    assert.equal(await models.ShopifyEvent.countDocuments({ store: { $ne: SHOP } }), 0);
  });

  it('a paid order makes the customer, the order and one warranty per unit', async () => {
    const phone = nextPhone();
    const order = restOrder({ phone });
    const event = await deliverAndApply(order);
    assert.equal(event.outcome, 'created');
    assert.equal(event.payloadEnc, null, 'the buyer details are not kept once applied');

    const saved = await orderOf(order.id);
    assert.equal(saved.number, `#${order.id}`);
    assert.equal(saved.placedDay, '2026-12-10');
    assert.equal(saved.items[0].state, 'warranty');
    assert.equal(saved.items[0].warranties.length, 2);

    const customer = await models.Customer.findById(saved.customer).lean();
    assert.equal(customer.source, 'shopify');
    assert.equal(customer.name, 'Demo Buyer');
    assert.equal(customer.city, 'Pune');
    assert.deepEqual(customer.brands, ['springfit']);
    assert.ok(!JSON.stringify(customer).includes('98765'), 'phone stored encrypted only');

    const warranties = await models.Warranty.find({ customer: customer._id }).lean();
    assert.equal(warranties.length, 2);
    assert.ok(warranties.every((w) => w.registeredVia === 'shopify' && w.invoiceNo === `#${order.id}`));
    assert.equal(warranties[0].startDay, '2026-12-10');
    assert.equal(warranties[0].endDay, '2036-12-09');
  });

  it('a repeated delivery is saved once, and replaying the same version adds nothing', async () => {
    const order = restOrder();
    await deliverAndApply(order, { webhookId: 'same-delivery' });
    const again = await deliver(order, { webhookId: 'same-delivery' });
    assert.equal(again.status, 200);
    assert.equal(await models.ShopifyEvent.countDocuments({ webhookId: 'same-delivery' }), 1);
    const replay = await deliverAndApply(order);
    assert.equal(replay.outcome, 'stale');
    const saved = await orderOf(order.id);
    assert.equal(await models.Warranty.countDocuments({ customer: saved.customer }), 2);
  });

  it('a known customer is found by phone and only empty fields are filled', async () => {
    const phone = nextPhone();
    const created = await admin.api.post('/customers', { name: 'Original Name', phone });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const order = restOrder({ phone, email: 'filled@example.com' });
    await deliverAndApply(order);
    const customer = await models.Customer.findById(created.body.data.customer.id).lean();
    assert.equal(customer.name, 'Original Name');
    assert.ok(customer.emailEnc, 'email filled in');
    assert.equal(customer.city, 'Pune');
    assert.equal(String((await orderOf(order.id)).customer), String(customer._id));
  });

  it('an update that arrives before the order itself still ends in the latest state', async () => {
    const id = nextId();
    const phone = nextPhone();
    await deliverAndApply(
      restOrder({ id, phone, updatedAt: '2026-12-11T10:00:00+05:30', fulfillment: 'fulfilled' }),
      {
        topic: 'orders/updated',
      },
    );
    const late = await deliverAndApply(
      restOrder({ id, phone, updatedAt: '2026-12-10T10:00:00+05:30', financial: 'pending' }),
    );
    assert.equal(late.outcome, 'stale');
    const saved = await orderOf(id);
    assert.equal(saved.fulfillmentStatus, 'fulfilled');
    assert.equal(saved.financialStatus, 'paid');
  });

  it('an unpaid cash-on-delivery order waits, and gets its warranties once paid', async () => {
    const id = nextId();
    const phone = nextPhone();
    await deliverAndApply(restOrder({ id, phone, financial: 'pending' }));
    let saved = await orderOf(id);
    assert.equal(saved.items[0].state, 'unpaid');
    assert.equal(saved.items[0].warranties.length, 0);
    await deliverAndApply(
      restOrder({ id, phone, financial: 'paid', updatedAt: '2026-12-12T10:00:00+05:30' }),
      {
        topic: 'orders/paid',
      },
    );
    saved = await orderOf(id);
    assert.equal(saved.items[0].state, 'warranty');
    assert.equal(saved.items[0].warranties.length, 2);
    const events = await models.ServiceEvent.find({ customer: saved.customer }).lean();
    assert.ok(events.some((e) => e.type === 'order_received'));
    assert.ok(events.some((e) => e.type === 'order_updated'));
  });

  it('cancelling cancels the warranties, except one a ticket or claim uses (then it is flagged)', async () => {
    const id = nextId();
    const phone = nextPhone();
    await deliverAndApply(restOrder({ id, phone }));
    const saved = await orderOf(id);
    const [first, second] = saved.items[0].warranties;
    await models.Warranty.updateOne({ _id: first }, { $set: { openClaim: saved._id } }); // "in use"
    await deliverAndApply(
      restOrder({
        id,
        phone,
        cancelledAt: '2026-12-13T10:00:00+05:30',
        financial: 'refunded',
        updatedAt: '2026-12-13T10:00:00+05:30',
      }),
      { topic: 'orders/cancelled' },
    );
    const after = await orderOf(id);
    assert.equal(after.items[0].state, 'cancelled');
    assert.deepEqual(after.flags, ['check_warranty']);
    assert.equal((await models.Warranty.findById(first).lean()).status, 'active');
    assert.equal((await models.Warranty.findById(second).lean()).status, 'cancelled');
  });
});

describe('Item codes (Products -> Shopify items)', () => {
  it('an unknown code waits; linking it to a product registers the warranties', async () => {
    const id = nextId();
    await deliverAndApply(
      restOrder({
        id,
        lines: [
          {
            id: id * 10 + 1,
            sku: 'SF-NEW1',
            title: 'Cloud Pillow',
            variant_title: '',
            quantity: 1,
            price: '1800.00',
          },
          {
            id: id * 10 + 2,
            sku: 'GIFT-WRAP',
            title: 'Gift wrap',
            variant_title: '',
            quantity: 1,
            price: '99.00',
          },
        ],
      }),
    );
    let saved = await orderOf(id);
    assert.deepEqual(
      saved.items.map((item) => item.state),
      ['pending', 'pending'],
    );

    const list = await admin.api.get('/shopify/skus?state=waiting');
    assert.equal(list.status, 200);
    const pillow = list.body.data.skus.find((sku) => sku.sku === 'SF-NEW1');
    const wrap = list.body.data.skus.find((sku) => sku.sku === 'GIFT-WRAP');
    assert.ok(pillow && wrap);
    const counts = await admin.api.get('/service/counts');
    assert.ok(counts.body.data.shopifySkus >= 2);

    const made = await admin.api.post(`/shopify/skus/${pillow.id}/product`, {
      name: 'Cloud Pillow',
      category: 'pillow',
      warrantyMonths: 12,
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.data.sku.product.warrantyMonths, 12);
    const none = await admin.api.patch(`/shopify/skus/${wrap.id}`, { noWarranty: true });
    assert.equal(none.status, 200);

    saved = await orderOf(id);
    assert.deepEqual(
      saved.items.map((item) => item.state),
      ['warranty', 'no_warranty'],
    );
    assert.equal(saved.items[0].warranties.length, 1);
  });

  it('a CCE can see the list but not change it', async () => {
    assert.equal((await cce.api.get('/shopify/skus')).status, 200);
    const entry = await models.ShopifySku.findOne().lean();
    assert.equal((await cce.api.patch(`/shopify/skus/${entry._id}`, { noWarranty: true })).status, 403);
  });
});

describe('Item codes by product (all sizes together)', () => {
  const line = (id, n, sku, title, variant = '') => ({
    id: id * 10 + n,
    sku,
    title,
    variant_title: variant,
    quantity: 1,
    price: '9000.00',
  });
  const groupsOf = async (query = 'state=waiting&brand=springfit') =>
    (await admin.api.get(`/shopify/groups?${query}`)).body.data;
  const settled = async () => {
    const { applyResolvedSoon } = await import('#modules/integration/shopify/shopify.orders.js');
    await applyResolvedSoon();
  };

  it('a name loses its size, units and brand, so every size lands in one group', async () => {
    const { groupKeyOf, productNameOf, categoryOf } =
      await import('#modules/integration/shopify/shopify.groups.js');
    const names = [
      'Springfit Cloud Mattress · King - 78x72 IN / 198.12x182.88 CM / 6 IN / 15.24 CM',
      'Cloud Mattress · Queen - 78x60 IN',
      'Springfit Cloud Mattress, 74.8x69.6x8 Inch',
      'Cloud Mattress 72*69*5',
      'Cloud Mattresses (custom size) 6 inch',
    ];
    assert.deepEqual(new Set(names.map(groupKeyOf)).size, 1);
    assert.equal(productNameOf(names[2]), 'Cloud Mattress');
    assert.equal(groupKeyOf('Advance Protector'), groupKeyOf('Advanced Protectors'));
    assert.notEqual(groupKeyOf('Cloud Mattress'), groupKeyOf('Cloud Pillow'));
    assert.equal(categoryOf('Advanced Mattress Protector'), 'protector');
    assert.equal(categoryOf('Siliconised Cushion'), 'pillow');
  });

  it('one row per product; setting its warranty links every size and registers all its orders', async () => {
    const ids = [nextId(), nextId(), nextId()];
    await deliverAndApply(
      restOrder({
        id: ids[0],
        lines: [line(ids[0], 1, 'SF-CLD-K6', 'Cloud Mattress', 'King - 78x72 IN / 6 IN')],
      }),
    );
    await deliverAndApply(
      restOrder({
        id: ids[1],
        lines: [line(ids[1], 1, 'SF-CLD-Q6', 'Cloud Mattress', 'Queen - 78x60 IN / 6 IN')],
      }),
    );
    // A custom size: no code, the size typed into the name.
    await deliverAndApply(
      restOrder({ id: ids[2], lines: [line(ids[2], 1, '', 'Springfit Cloud Mattress, 74.8x69.6x8 Inch')] }),
    );

    const before = await groupsOf();
    const cloud = before.groups.find((group) => group.name === 'Cloud Mattress');
    assert.ok(cloud, JSON.stringify(before.groups.map((group) => group.name)));
    assert.equal(cloud.waitingCodes, 3);
    assert.equal(cloud.waitingOrders, 3);
    assert.equal(cloud.category, 'mattress');
    const badge = (await admin.api.get('/service/counts')).body.data.shopifySkus;

    const res = await admin.api.post('/shopify/groups/resolve', {
      brand: 'springfit',
      keys: [cloud.key],
      action: 'product',
      product: { name: 'Cloud Mattress', category: 'mattress', warrantyMonths: 72 },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.codes, 3);
    assert.equal(res.body.data.product.warrantyMonths, 72);
    await settled();

    for (const id of ids) {
      const saved = await orderOf(id);
      assert.equal(saved.items[0].state, 'warranty', `order ${id}`);
      assert.equal(saved.items[0].warranties.length, 1);
    }
    const warranty = await models.Warranty.findById((await orderOf(ids[2])).items[0].warranties[0]).lean();
    assert.equal(warranty.productSnapshot.warrantyMonths, 72);
    assert.equal(warranty.purchaseDay, '2026-12-10');

    const after = await groupsOf();
    assert.ok(!after.groups.some((group) => group.key === cloud.key));
    assert.equal(after.applying, 0);
    const linked = await groupsOf('state=linked&brand=springfit&q=cloud');
    assert.equal(linked.groups.find((group) => group.key === cloud.key)?.products[0].name, 'Cloud Mattress');
    assert.equal((await admin.api.get('/service/counts')).body.data.shopifySkus, badge - 1);
  });

  it('ticked rows (spelling variants) go to one existing product; a code linked by hand is kept', async () => {
    const ids = [nextId(), nextId(), nextId()];
    await deliverAndApply(
      restOrder({ id: ids[0], lines: [line(ids[0], 1, 'SF-BRZ-K', 'Breeze Topper', 'King')] }),
    );
    await deliverAndApply(restOrder({ id: ids[1], lines: [line(ids[1], 1, '', 'Breez Toper 72x60')] }));
    await deliverAndApply(
      restOrder({ id: ids[2], lines: [line(ids[2], 1, 'SF-BRZ-Q', 'Breeze Topper', 'Queen')] }),
    );
    // Made after the orders came in, so nothing links by name on its own.
    const product = await admin.api.post('/products', {
      brand: 'springfit',
      name: 'Breeze Topper',
      category: 'topper',
      warrantyMonths: 24,
    });
    const other = await admin.api.post('/products', {
      brand: 'springfit',
      name: 'Breeze Topper Plus',
      category: 'topper',
      warrantyMonths: 36,
    });
    const queen = await models.ShopifySku.findOne({ brand: 'springfit', sku: 'SF-BRZ-Q' }).lean();
    await admin.api.patch(`/shopify/skus/${queen._id}`, { productId: other.body.data.product.id });

    const groups = (await groupsOf('state=waiting&brand=springfit&q=bree')).groups;
    const keys = groups.map((group) => group.key);
    assert.equal(keys.length, 2, JSON.stringify(groups.map((group) => group.name)));
    const res = await admin.api.post('/shopify/groups/resolve', {
      brand: 'springfit',
      keys,
      action: 'product',
      productId: product.body.data.product.id,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.codes, 2);
    await settled();
    const snapshot = async (id) =>
      (await models.Warranty.findById((await orderOf(id)).items[0].warranties[0]).lean()).productSnapshot;
    assert.equal((await snapshot(ids[0])).name, 'Breeze Topper');
    assert.equal((await snapshot(ids[1])).name, 'Breeze Topper');
    assert.equal((await snapshot(ids[2])).name, 'Breeze Topper Plus', 'the hand-made link stays');

    const again = await admin.api.post('/shopify/groups/resolve', {
      brand: 'springfit',
      keys,
      action: 'no_warranty',
    });
    assert.equal(again.status, 409, 'nothing in them waits any more');
  });

  it('"No warranty" for a whole group, and back', async () => {
    const id = nextId();
    await deliverAndApply(restOrder({ id, lines: [line(id, 1, 'SF-BAG-1', 'Carry Bag', 'Large')] }));
    const bag = (await groupsOf('state=waiting&brand=springfit&q=carry')).groups[0];
    let res = await admin.api.post('/shopify/groups/resolve', {
      brand: 'springfit',
      keys: [bag.key],
      action: 'no_warranty',
    });
    assert.equal(res.status, 200);
    await settled();
    assert.equal((await orderOf(id)).items[0].state, 'no_warranty');
    assert.equal((await groupsOf('state=no_warranty&brand=springfit&q=carry')).groups.length, 1);

    res = await admin.api.post('/shopify/groups/resolve', {
      brand: 'springfit',
      keys: [bag.key],
      action: 'undo_no_warranty',
    });
    assert.equal(res.status, 200);
    assert.equal((await groupsOf('state=waiting&brand=springfit&q=carry')).groups.length, 1);
  });

  it('needs a product or a new product’s warranty, and only managers can set it', async () => {
    const bad = await admin.api.post('/shopify/groups/resolve', {
      brand: 'springfit',
      keys: ['x'],
      action: 'product',
    });
    assert.equal(bad.status, 400);
    assert.equal((await cce.api.get('/shopify/groups')).status, 200);
    const denied = await cce.api.post('/shopify/groups/resolve', {
      brand: 'springfit',
      keys: ['x'],
      action: 'no_warranty',
    });
    assert.equal(denied.status, 403);
  });
});

describe('Orders without a phone', () => {
  it('are kept and flagged; adding the customer registers the warranties', async () => {
    const id = nextId();
    const order = restOrder({ id, phone: '' });
    order.billing_address.phone = null;
    order.shipping_address.phone = null;
    await deliverAndApply(order);
    let saved = await orderOf(id);
    assert.equal(saved.customer, null);
    assert.deepEqual(saved.flags, ['no_phone']);
    assert.equal(saved.items[0].state, 'no_customer');

    const list = await admin.api.get('/shopify/orders/no-customer');
    assert.ok(list.body.data.orders.some((o) => o.number === `#${id}`));
    const customer = await admin.api.post('/customers', { name: 'Walk In Buyer', phone: nextPhone() });
    const res = await admin.api.post(`/shopify/orders/${saved._id}/customer`, {
      customerId: customer.body.data.customer.id,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    saved = await orderOf(id);
    assert.deepEqual(saved.flags, []);
    assert.equal(saved.items[0].warranties.length, 2);
  });
});

describe('Placeholder phone numbers', () => {
  for (const phone of ['+91 99999 99999', '9999999999', '1234567890']) {
    it(`"${phone}" counts as no phone: the order is kept, with no customer`, async () => {
      const order = restOrder({ phone });
      await deliverAndApply(order);
      const saved = await orderOf(order.id);
      assert.equal(saved.customer, null);
      assert.deepEqual(saved.flags, ['no_phone']);
    });
  }

  it('the real number on the same order is used instead, and the placeholder is not kept', async () => {
    const order = restOrder();
    order.billing_address.phone = '9999999999';
    await deliverAndApply(order);
    const saved = await orderOf(order.id);
    assert.ok(saved.customer);
    const customer = await models.Customer.findById(saved.customer).lean();
    assert.equal(customer.altPhoneHash ?? null, null);
    assert.equal(saved.items[0].warranties.length, 2);
  });

  it('a failed delivery can be tried again, any number of times, without a second order', async () => {
    const order = restOrder({ phone: '9999999999' });
    const event = await deliverAndApply(order);
    const { encryptField } = await import('#utils/field-encryption.js');
    const worker = await import('#modules/integration/shopify/shopify.worker.js');
    await models.ShopifyEvent.updateOne(
      { _id: event._id },
      { $set: { status: 'failed', payloadEnc: encryptField(JSON.stringify(order)) } },
    );
    assert.equal(await worker.retryFailedShopifyEvents(), 1);
    await worker.drainShopifyEvents();
    const again = await models.ShopifyEvent.findById(event._id).lean();
    assert.deepEqual([again.status, again.outcome, again.payloadEnc], ['done', 'stale', null]);
    assert.equal(await models.Order.countDocuments({ shopifyId: String(order.id) }), 1);
  });
});

describe('Where orders show', () => {
  it("on the customer's page, without contact details", async () => {
    const phone = nextPhone();
    const order = restOrder({ phone });
    await deliverAndApply(order);
    const saved = await orderOf(order.id);
    const res = await cce.api.get(`/customers/${saved.customer}/orders`);
    assert.equal(res.status, 200);
    const [shown] = res.body.data.orders;
    assert.equal(shown.number, `#${order.id}`);
    assert.equal(shown.items[0].warranties.length, 2);
    assert.match(shown.items[0].warranties[0].code, /^W-\d{6}$/);
    assert.equal(shown.adminUrl, `https://admin.shopify.com/store/demo-store/orders/${order.id}`);
    const text = JSON.stringify(res.body);
    assert.ok(!text.includes('98765') && !text.includes('example.com') && !text.includes('Example Road'));
  });

  it('on a lead with the same phone, which keeps its status', async () => {
    const phone = nextPhone();
    const lead = await admin.api.post('/leads', { name: 'Online Shopper', phone, brand: 'springfit' });
    assert.equal(lead.status, 201, JSON.stringify(lead.body));
    const leadId = lead.body.data.lead.id;
    const statusBefore = lead.body.data.lead.status;
    const order = restOrder({ phone });
    await deliverAndApply(order);
    const res = await admin.api.get(`/leads/${leadId}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.lead.purchases.length, 1);
    assert.equal(res.body.data.lead.purchases[0].number, `#${order.id}`);
    assert.equal(res.body.data.lead.status, statusBefore);
  });

  it('the timeline names the order, never the buyer contact', async () => {
    const events = await models.ServiceEvent.find({
      type: { $in: ['order_received', 'order_updated', 'customer_created'] },
    }).lean();
    const text = JSON.stringify(events);
    assert.ok(events.length > 0);
    assert.ok(!text.includes('98765') && !text.includes('@example.com'));
  });
});

describe('Catch-up sync through the Admin API', () => {
  const gqlOrder = (id, phone) => ({
    id: `gid://shopify/Order/${id}`,
    legacyResourceId: String(id),
    name: `#${id}`,
    createdAt: '2026-12-01T05:00:00Z',
    processedAt: '2026-12-01T05:00:00Z',
    updatedAt: '2026-12-01T06:00:00Z',
    cancelledAt: null,
    displayFinancialStatus: 'PAID',
    displayFulfillmentStatus: 'FULFILLED',
    currentTotalPriceSet: { shopMoney: { amount: '12000.0', currencyCode: 'INR' } },
    phone: null,
    email: 'synced@example.com',
    customer: { displayName: 'Synced Buyer' },
    billingAddress: {
      name: 'Synced Buyer',
      address1: '2 Example Lane',
      city: 'Mumbai',
      province: 'Maharashtra',
      zip: '400050',
      phone,
    },
    shippingAddress: null,
    lineItems: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [
        {
          id: `gid://shopify/LineItem/${id}1`,
          sku: 'SF-OP6',
          title: 'Ortho Plus',
          variantTitle: '72x36x6',
          quantity: 1,
          currentQuantity: 1,
          originalUnitPriceSet: { shopMoney: { amount: '12000.0' } },
        },
      ],
    },
  });

  it('counts first without saving, then brings in every page once (waiting out a throttle)', async () => {
    fake.state.orders = Array.from({ length: 23 }, (_, i) => gqlOrder(900000 + i, nextPhone()));
    const store = {
      domain: SHOP,
      brand: 'springfit',
      clientId: 'democlientid000000000001',
      clientSecret: SECRET,
    };

    const counted = await sync.syncStore(store, { apply: false });
    assert.equal(counted.orders, 23);
    assert.equal(counted.created, 23);
    assert.equal(counted.newCustomers, 23);
    assert.equal(await models.Order.countDocuments({ shopifyId: /^9000/ }), 0, 'counting saves nothing');

    fake.state.throttleOnce = true;
    const applied = await sync.syncStore(store);
    assert.equal(applied.created, 23);
    const again = await sync.syncStore(store);
    assert.equal(again.unchanged, 23);
    assert.equal(await models.Order.countDocuments({ shopifyId: /^9000/ }), 23);
    assert.equal(await models.Warranty.countDocuments({ importKey: /:9000/ }), 23);
  });

  it('adds missing webhooks, and only runs a catch-up for a connected store that nobody else is running', async () => {
    const store = {
      domain: SHOP,
      brand: 'springfit',
      clientId: 'democlientid000000000001',
      clientSecret: SECRET,
    };
    const skipped = await sync.catchUpStore(store);
    assert.equal(skipped.skipped, 'not_connected');

    const created = await sync.ensureSubscriptions(store);
    assert.deepEqual(created, ['ORDERS_CREATE', 'ORDERS_UPDATED']);
    assert.deepEqual(await sync.ensureSubscriptions(store), []);
    assert.ok(
      fake.state.subscriptions.every((s) => s.uri === 'https://crm.demo.test/api/v1/webhooks/shopify'),
    );

    await sync.markConnected(SHOP, new Date(Date.now() - 60 * 60 * 1000));
    fake.state.subscriptions = []; // Shopify removed them after failed deliveries
    const result = await sync.catchUpStore(store);
    assert.equal(result.orders, 23);
    assert.equal(fake.state.subscriptions.length, 2, 'webhooks put back');

    await models.ShopifyStoreState.updateOne(
      { store: SHOP },
      { $set: { lockedUntil: new Date(Date.now() + 60_000) } },
    );
    assert.equal((await sync.catchUpStore(store)).skipped, 'locked');
  });

  // Numbers buyers type to get past the checkout. The phone library accepts them; customers don't.
  const PLACEHOLDER = '+91 99999 99999';
  const demoStore = {
    domain: SHOP,
    brand: 'springfit',
    clientId: 'democlientid000000000001',
    clientSecret: SECRET,
  };
  const stateOf = () => models.ShopifyStoreState.findOne({ store: SHOP }).lean();
  const readyForCatchUp = async (orders) => {
    const from = new Date(Date.now() - 60 * 60 * 1000);
    await models.ShopifyStoreState.updateOne(
      { store: SHOP },
      { $set: { lockedUntil: null, lastError: null, lastSyncedAt: from, failedOrders: [] } },
      { upsert: true },
    );
    fake.state.orders = orders;
    return from;
  };

  it('an order with a placeholder phone is kept without a customer and does not stop the catch-up', async () => {
    const bad = gqlOrder(910001, PLACEHOLDER);
    bad.cancelledAt = '2026-12-01T05:30:00Z';
    const from = await readyForCatchUp([gqlOrder(910000, nextPhone()), bad, gqlOrder(910002, nextPhone())]);

    const result = await sync.catchUpStore(demoStore);
    assert.deepEqual([result.orders, result.created, result.failed], [3, 3, 0]);
    const saved = await orderOf(910001);
    assert.equal(saved.customer, null);
    assert.deepEqual(saved.flags, ['no_phone']);
    assert.equal(saved.items[0].state, 'cancelled');
    assert.equal(await models.Warranty.countDocuments({ importKey: /:910001:/ }), 0);
    const state = await stateOf();
    assert.ok(state.lastSyncedAt > from, 'the sync point moved on');
    assert.equal(state.lastError, null);
  });

  it('sets aside an order the CRM refuses, applies the rest, and takes it once it fits', async () => {
    const refused = gqlOrder(920001, nextPhone());
    refused.name = ''; // the CRM needs an order number
    const from = await readyForCatchUp([
      gqlOrder(920000, nextPhone()),
      refused,
      gqlOrder(920002, nextPhone()),
    ]);

    const first = await sync.catchUpStore(demoStore);
    assert.deepEqual([first.created, first.failed, first.recovered], [2, 1, 0]);
    let state = await stateOf();
    assert.ok(state.lastSyncedAt > from);
    assert.equal(state.lastError, null);
    assert.equal(state.failedOrders.length, 1);
    const [entry] = state.failedOrders;
    assert.equal(entry.shopifyId, '920001');
    assert.equal(entry.message, 'Validation failed: number');
    assert.equal(entry.attempts, 1);
    const kept = JSON.stringify(state.failedOrders);
    assert.ok(!kept.includes('98765') && !kept.includes('example.com') && !kept.includes('Synced Buyer'));

    const developer = await server.signedIn({ role: 'developer' });
    const [shown] = (await developer.api.get('/integrations/shopify')).body.data.stores;
    assert.deepEqual(
      shown.failedOrders.map(({ number, message }) => [number, message]),
      [['id 920001', 'Validation failed: number']],
    );

    // Still refused: one entry, one more attempt.
    await sync.retryFailedOrders(demoStore);
    state = await stateOf();
    assert.deepEqual(
      state.failedOrders.map((order) => order.attempts),
      [2],
    );

    refused.name = '#920001';
    assert.equal(await sync.retryFailedOrders(demoStore), 1);
    assert.deepEqual((await stateOf()).failedOrders, []);
    assert.equal((await orderOf(920001)).items[0].warranties.length, 1);
    assert.equal((await sync.catchUpStore(demoStore)).unchanged, 3, 'nothing is added twice');
    assert.equal(await models.Order.countDocuments({ shopifyId: /^9200/ }), 3);
    assert.equal(await models.Warranty.countDocuments({ importKey: /:9200/ }), 3);
  });

  it('a catch-up leaves its own refusals for the next run; a retry on its own tries every set-aside order', async () => {
    const refused = gqlOrder(922000, nextPhone());
    refused.name = '';
    await readyForCatchUp([refused]);
    assert.equal((await sync.catchUpStore(demoStore)).failed, 1);
    const [{ lastAt }] = (await stateOf()).failedOrders;
    refused.name = '#922000';

    // Refused at or after the run's start: not read again in that run, whatever the clock says.
    assert.equal(await sync.retryFailedOrders(demoStore, lastAt), 0);
    assert.deepEqual(
      (await stateOf()).failedOrders.map((order) => order.attempts),
      [1],
    );
    // No run in progress: tried even in the same millisecond as the refusal.
    assert.equal(await sync.retryFailedOrders(demoStore), 1);
    assert.deepEqual((await stateOf()).failedOrders, []);
  });

  it('forgets a set-aside order that is gone from the store', async () => {
    const refused = gqlOrder(921000, nextPhone());
    refused.name = '';
    await readyForCatchUp([refused]);
    assert.equal((await sync.catchUpStore(demoStore)).failed, 1);
    fake.state.orders = [];
    assert.equal(await sync.retryFailedOrders(demoStore), 0);
    assert.deepEqual((await stateOf()).failedOrders, []);
  });

  it('stops without moving on when too many orders are refused', async () => {
    const orders = Array.from({ length: sync.MAX_FAILED_ORDERS + 1 }, (_, i) => {
      const order = gqlOrder(930000 + i, null);
      order.name = '';
      return order;
    });
    const from = await readyForCatchUp(orders);
    await assert.rejects(sync.catchUpStore(demoStore), { code: 'TOO_MANY_FAILED_ORDERS' });
    const state = await stateOf();
    assert.equal(state.lastSyncedAt.getTime(), from.getTime());
    assert.equal(state.lastError.code, 'TOO_MANY_FAILED_ORDERS');
    assert.equal(state.failedOrders.length, sync.MAX_FAILED_ORDERS);
  });

  it('a Shopify error still stops the catch-up without moving on, and the next run adds nothing twice', async () => {
    const from = await readyForCatchUp(
      Array.from({ length: 22 }, (_, i) => gqlOrder(940000 + i, nextPhone())),
    );
    fake.state.failOrders = true;
    await assert.rejects(sync.catchUpStore(demoStore));
    fake.state.failOrders = false;
    let state = await stateOf();
    assert.equal(state.lastSyncedAt.getTime(), from.getTime());
    assert.ok(state.lastError);
    assert.deepEqual(state.failedOrders, []);

    const again = await sync.catchUpStore(demoStore);
    assert.deepEqual([again.unchanged, again.created], [20, 2]);
    assert.equal(await models.Order.countDocuments({ shopifyId: /^9400/ }), 22);
    state = await stateOf();
    assert.ok(state.lastSyncedAt > from);
  });

  it('a database error stops the catch-up, and the next run finishes the half-applied order', async (t) => {
    const from = await readyForCatchUp([gqlOrder(950000, nextPhone())]);
    const down = t.mock.method(models.Warranty, 'create', async () => {
      throw new Error('connection lost');
    });
    await assert.rejects(sync.catchUpStore(demoStore), /connection lost/);
    assert.equal((await stateOf()).lastSyncedAt.getTime(), from.getTime());
    assert.equal((await orderOf(950000)).items[0].warranties.length, 0);
    down.mock.restore();

    assert.equal((await sync.catchUpStore(demoStore)).unchanged, 1);
    const saved = await orderOf(950000);
    assert.equal(saved.items[0].warranties.length, 1);
    assert.equal(saved.reconcilePending, false);
    assert.equal(await models.Warranty.countDocuments({ importKey: /:950000:/ }), 1);
  });

  it('the webhook and the catch-up bringing the same order at once make one order', async () => {
    const id = 960000;
    const phone = nextPhone();
    const node = gqlOrder(id, phone);
    await readyForCatchUp([node]);
    const webhook = restOrder({ id, phone, updatedAt: node.updatedAt });
    webhook.line_items[0].id = Number(`${id}1`);
    webhook.line_items[0].quantity = 1;
    webhook.line_items[0].current_quantity = 1;
    await Promise.all([deliverAndApply(webhook), sync.catchUpStore(demoStore)]);
    await deliverAndApply(webhook, { topic: 'orders/updated' });
    assert.equal(await models.Order.countDocuments({ shopifyId: String(id) }), 1);
    assert.equal(await models.Warranty.countDocuments({ importKey: new RegExp(`:${id}:`) }), 1);
    const saved = await orderOf(id);
    assert.equal(saved.items[0].warranties.length, 1);
    assert.equal(await models.Order.countDocuments({ customer: saved.customer }), 1);
  });

  it('shows each store on Developer -> Integrations', async () => {
    await models.ShopifyStoreState.updateOne({ store: SHOP }, { $set: { lockedUntil: null } });
    const superAdmin = await server.signedIn({ role: 'developer' });
    const res = await superAdmin.api.get('/integrations/shopify');
    assert.equal(res.status, 200);
    const [store] = res.body.data.stores;
    assert.equal(store.domain, SHOP);
    assert.equal(store.connected, true);
    assert.ok(store.orders > 23);
    assert.ok(!JSON.stringify(res.body).includes(SECRET));
    assert.equal((await admin.api.get('/integrations/shopify')).status, 403);
  });
});

describe('Products from Shopify (rows by real product)', () => {
  const gid = (n) => `gid://shopify/Product/${n}`;
  const line = (id, sku, title, variant = '') => [
    { id: id * 10 + 1, sku, title, variant_title: variant, quantity: 1, price: '15000.00' },
  ];

  it('treats a typo, a short form or a fitting subset as the same name, nothing looser', async () => {
    const { sameWord, buildProductIndex, rowOf } =
      await import('#modules/integration/shopify/shopify.products.js');
    assert.ok(sameWord('orginal', 'original'));
    assert.ok(sameWord('orignal', 'original'));
    assert.ok(sameWord('ortho', 'orthopedic'));
    assert.ok(!sameWord('soft', 'sofa'));
    assert.ok(!sameWord('firm', 'form'));
    const index = buildProductIndex([
      {
        brand: 'durfi',
        title: 'Durfi Original Ortho Memory Foam Mattress',
        productType: 'Mattress',
        status: 'draft',
        skuKeys: ['dfi-1'],
      },
      {
        brand: 'durfi',
        title: 'Original Ortho Memory Foam Mattress',
        productType: 'Mattress',
        status: 'active',
        skuKeys: [],
      },
      {
        brand: 'durfi',
        title: 'Natural Latex Ortho Mattress',
        productType: 'Mattress',
        status: 'active',
        skuKeys: [],
      },
      {
        brand: 'durfi',
        title: 'Advanced Mattress Protector',
        productType: 'Mattress Protector',
        status: 'active',
        skuKeys: [],
      },
    ]);
    const row = (title, skuKey = 'none') => rowOf(index, { brand: 'durfi', title, skuKey, sku: '' });
    assert.equal(
      row('Old name · King', 'dfi-1').name,
      'Original Ortho Memory Foam Mattress',
      'by SKU, live name',
    );
    assert.equal(
      row('Durfi Orginal Orthopedic Memory Foam Mattress, 72*69*5 Inch').name,
      'Original Ortho Memory Foam Mattress',
    );
    assert.equal(row('Advance Protector 83x75x7').name, 'Advanced Mattress Protector');
    assert.equal(row('Advance Protector 83x75x7').category, 'protector');
    const unsure = row('Orthopedic mattress 72x36');
    assert.equal(unsure.shopify, false, 'fits two products: keeps its own row');
    assert.equal(row('Silk Pillow · 17x27').shopify, false);
  });

  it('copies Shopify products into the catalog without a warranty; setting it registers their orders', async () => {
    fake.state.products = [
      { id: gid(1), title: 'Springfit Nimbus Ortho Mattress', productType: 'Mattress', status: 'ACTIVE' },
      { id: gid(2), title: 'Nimbus Ortho Mattress', productType: 'Mattress', status: 'DRAFT' },
      { id: gid(3), title: 'Nimbus Soft Mattress', productType: 'Mattress', status: 'ACTIVE' },
      { id: gid(4), title: 'Springfit Happy Day Gift Card', productType: 'Gift Card', status: 'ACTIVE' },
      // Drafts nobody ever ordered (a test, a copy) stay out of the catalog.
      { id: gid(5), title: 'Copy of Mattress Sample', productType: 'Mattress', status: 'DRAFT' },
    ];
    fake.state.variants = [
      {
        sku: 'SF-NB-K',
        title: 'King / 6 inch',
        price: '27000.00',
        compareAtPrice: '30000.00',
        product: { id: gid(1) },
      },
      {
        sku: 'SF-NB-Q',
        title: 'Queen / 6 inch',
        price: '22500.00',
        compareAtPrice: '25000.00',
        product: { id: gid(2) },
      },
      { sku: 'SF-NS-K', title: 'King', price: '18000.00', compareAtPrice: null, product: { id: gid(3) } },
      {
        sku: 'SF-GIFT',
        title: 'Default Title',
        price: '1000.00',
        compareAtPrice: null,
        product: { id: gid(4) },
      },
      {
        sku: 'SF-COPY',
        title: 'Default Title',
        price: '1.00',
        compareAtPrice: null,
        product: { id: gid(5) },
      },
    ];
    const ids = [nextId(), nextId(), nextId(), nextId(), nextId()];
    await deliverAndApply(
      restOrder({ id: ids[0], lines: line(ids[0], 'SF-NB-K', 'Nimbus Ortho Mattress', 'King') }),
    );
    // An old name for the queen size: its SKU still says which product it is.
    await deliverAndApply(
      restOrder({ id: ids[1], lines: line(ids[1], 'SF-NB-Q', 'Nimbus Orthopaedic Bed', 'Queen') }),
    );
    await deliverAndApply(
      restOrder({ id: ids[2], lines: line(ids[2], '', 'Springfit Nimbus Orthopedic Matress, 74x60x6 Inch') }),
    );
    await deliverAndApply(restOrder({ id: ids[3], lines: line(ids[3], '', 'Nimbus Mattress 72x36') }));

    const { syncProducts } = await import('#modules/integration/shopify/shopify.products.js');
    const { storeFor } = await import('#modules/integration/shopify/shopify.client.js');
    const result = await syncProducts(storeFor(SHOP));
    assert.deepEqual(result, { products: 5, variants: 5, added: 2, removed: 0, linked: 3 });

    const catalog = (await admin.api.get('/products?q=nimbus&term=missing')).body.data.products;
    assert.deepEqual(catalog.map((product) => product.name).sort(), [
      'Nimbus Ortho Mattress',
      'Nimbus Soft Mattress',
    ]);
    assert.ok(catalog.every((product) => product.source === 'shopify' && product.warrantyMonths === null));
    assert.equal(
      (await admin.api.get('/products?q=gift')).body.data.products.length,
      0,
      'gift cards stay out',
    );
    assert.equal(
      (await admin.api.get('/products?q=copy')).body.data.products.length,
      0,
      'unused drafts stay out',
    );
    const ortho = catalog.find((product) => product.name === 'Nimbus Ortho Mattress');
    assert.equal(ortho.sizeCount, 2, 'the live and the draft copy’s sizes');
    assert.deepEqual(ortho.mrpRange, { min: 25000, max: 30000 });
    assert.deepEqual(ortho.priceRange, { min: 22500, max: 27000 });
    const detail = (await admin.api.get(`/products/${ortho.id}`)).body.data.product;
    assert.deepEqual(detail.sizes[0], { sku: 'SF-NB-K', size: 'King / 6 inch', mrp: 30000, price: 27000 });

    // A new order of a known size links straight away and waits for the term.
    await deliverAndApply(
      restOrder({ id: ids[4], lines: line(ids[4], 'SF-NB-K', 'Nimbus Ortho Mattress', 'King') }),
    );
    assert.equal((await orderOf(ids[4])).items[0].state, 'no_term');

    const rows = (await admin.api.get('/shopify/groups?state=waiting&brand=springfit&q=nimbus')).body.data;
    const row = rows.groups.find((group) => group.name === 'Nimbus Ortho Mattress');
    assert.ok(row, JSON.stringify(rows.groups.map((group) => group.name)));
    assert.equal(row.shopify, true);
    assert.equal(row.waitingCodes, 3, 'two sizes by SKU (live and draft copy) and the typed custom size');
    assert.equal(row.unlinkedCodes, 0);
    assert.equal(row.typed, 1);
    assert.equal(row.products[0].warrantyMonths, null);
    const unsure = rows.groups.find((group) => group.name === 'Nimbus Mattress');
    assert.equal(unsure?.shopify, false, 'could be either product: its own row');

    // No warranty can be registered by hand for it yet.
    const early = await admin.api.post('/warranties', {
      brand: 'springfit',
      purchaseDay: '2026-12-01',
      productId: ortho.id,
      customer: { name: 'Demo Walkin', phone: nextPhone() },
    });
    assert.equal(early.status, 400);
    assert.match(JSON.stringify(early.body), /no warranty set yet/);

    const set = await admin.api.patch(`/products/${ortho.id}`, { warrantyMonths: 96 });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    const { applyResolvedSoon } = await import('#modules/integration/shopify/shopify.orders.js');
    await applyResolvedSoon();
    for (const id of [ids[0], ids[1], ids[2], ids[4]])
      assert.equal((await orderOf(id)).items[0].state, 'warranty', `order ${id}`);
    assert.equal((await orderOf(ids[3])).items[0].state, 'pending');
    const king = await models.Warranty.findById((await orderOf(ids[0])).items[0].warranties[0]).lean();
    assert.equal(king.productSnapshot.mrp, 30000, 'the MRP of the size bought');
    assert.equal(king.productSnapshot.size, 'King / 6 inch');
    assert.equal(king.productSnapshot.code, 'SF-NB-K');
    const linked = (await admin.api.get('/shopify/groups?state=linked&brand=springfit&q=nimbus')).body.data;
    assert.equal(
      linked.groups.find((group) => group.name === 'Nimbus Ortho Mattress')?.products[0].warrantyMonths,
      96,
    );

    // A second read adds nothing and keeps the term staff set.
    assert.deepEqual(await syncProducts(storeFor(SHOP)), {
      products: 5,
      variants: 5,
      added: 0,
      removed: 0,
      linked: 0,
    });
    assert.equal(
      (await admin.api.get(`/products?q=nimbus%20ortho`)).body.data.products[0].warrantyMonths,
      96,
    );
  });

  it('a row linked to a product without a term can still go to another product or "No warranty"', async () => {
    const rows = (await admin.api.get('/shopify/groups?state=waiting&brand=springfit&q=nimbus soft')).body
      .data;
    assert.equal(rows.groups.length, 0, 'nothing of it was ordered');
    const id = nextId();
    await deliverAndApply(restOrder({ id, lines: line(id, 'SF-NS-K', 'Nimbus Soft Mattress', 'King') }));
    assert.equal((await orderOf(id)).items[0].state, 'no_term');
    const soft = (await admin.api.get('/shopify/groups?state=waiting&brand=springfit&q=nimbus soft')).body
      .data.groups[0];
    const res = await admin.api.post('/shopify/groups/resolve', {
      brand: 'springfit',
      keys: [soft.key],
      action: 'no_warranty',
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { applyResolvedSoon } = await import('#modules/integration/shopify/shopify.orders.js');
    await applyResolvedSoon();
    assert.equal((await orderOf(id)).items[0].state, 'no_warranty');
  });

  it('a store whose app may not read products keeps the name-only rows', async () => {
    const { syncProducts } = await import('#modules/integration/shopify/shopify.products.js');
    const { storeFor } = await import('#modules/integration/shopify/shopify.client.js');
    fake.state.denyProducts = true;
    try {
      assert.deepEqual(await syncProducts(storeFor(SHOP)), { skipped: true });
    } finally {
      fake.state.denyProducts = false;
    }
    const { ShopifyProduct } = await import('#modules/integration/shopify/shopify.models.js');
    assert.equal(await ShopifyProduct.countDocuments({ store: SHOP }), 5, 'a refused read removes nothing');
  });

  it('a product added before that became an unused draft leaves the catalog; one in use stays', async () => {
    const { syncProducts } = await import('#modules/integration/shopify/shopify.products.js');
    const { storeFor } = await import('#modules/integration/shopify/shopify.client.js');
    fake.state.products.find((product) => product.id === gid(3)).status = 'DRAFT';
    fake.state.products.push({ id: gid(6), title: 'Lonely Pillow', productType: 'Pillow', status: 'ACTIVE' });
    await syncProducts(storeFor(SHOP));
    assert.equal((await admin.api.get('/products?q=lonely')).body.data.products.length, 1);
    fake.state.products.find((product) => product.id === gid(6)).status = 'ARCHIVED';
    const result = await syncProducts(storeFor(SHOP));
    assert.equal(result.removed, 1);
    assert.equal((await admin.api.get('/products?q=lonely')).body.data.products.length, 0);
    assert.equal(
      (await admin.api.get('/products?q=nimbus%20soft')).body.data.products.length,
      1,
      'a draft that was ordered stays',
    );
  });

  it('reads a Shopify product export file for a store without API access', async () => {
    const { parseCsv } = await import('#utils/csv.js');
    const { productsFromExport, saveStoreProducts, syncCatalog } =
      await import('#modules/integration/shopify/shopify.products.js');
    const csv = [
      '﻿Handle,Title,Type,Status,Option1 Value,Option2 Value,Variant SKU,Variant Price,Variant Compare At Price',
      'dream-latex,"Demo Dream Latex Mattress, Firm",Mattress,active,King,6 inch,DL-K6,9000,20000',
      'dream-latex,,,,Queen,6 inch,DL-Q6,8000,18000',
      'dream-pillow,Demo Dream Pillow,Pillow,draft,Default Title,,DP-1,500,',
    ].join('\r\n');
    const products = productsFromExport(parseCsv(csv));
    assert.equal(products.length, 2);
    assert.equal(products[0].title, 'Demo Dream Latex Mattress, Firm');
    assert.deepEqual(products[0].variants[1], {
      skuKey: 'dl-q6',
      sku: 'DL-Q6',
      size: 'Queen / 6 inch',
      price: 8000,
      mrp: 18000,
    });
    await saveStoreProducts('file:durfi', 'durfi', products);
    const result = await syncCatalog('durfi');
    assert.equal(result.added, 1, 'the unused draft pillow stays out');
    const [latex] = (await admin.api.get('/products?brand=durfi&q=dream')).body.data.products;
    assert.deepEqual(latex.mrpRange, { min: 18000, max: 20000 });
  });
});
