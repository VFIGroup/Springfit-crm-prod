/**
 * A throwaway sandbox for WhatsApp → Automations (docs/whatsapp-automations.md → "Sandbox"): an
 * in-memory MongoDB with made-up people, leads, Shopify orders and automations in every state, and
 * a fake Meta. Nothing leaves this machine: every outgoing request to a host other than this
 * computer is refused, and the Graph API is answered here (delivery webhooks are posted back to the
 * sandbox itself). New made-up orders and leads keep arriving so journeys can be watched. A made-up
 * shop (automation-sandbox-store.js) on :5294 is for the shopping reminders.
 *
 *   node scripts/automation-sandbox.js                 # API on :5293 (dry run)
 *   SANDBOX_AUTOMATIONS_MODE=live node scripts/automation-sandbox.js   # "live" against the fake Meta
 *   API_PROXY_TARGET=http://localhost:5293 npx vite --port 5292 --strictPort   # in frontend/
 *
 * Never point it at a real database: it starts its own and refuses to run with a backend/.env
 * present (that file could hold real credentials). Every id, number, name and secret is made up.
 */
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { startSandboxStore } from './automation-sandbox-store.js';

const PORT = Number(process.env.SANDBOX_PORT ?? 5293);
const MODE = process.env.SANDBOX_AUTOMATIONS_MODE ?? 'dry_run'; // dry_run, live (fake Meta) or off
const ARRIVE_MS = Number(process.env.SANDBOX_ARRIVE_MS ?? 20_000);

if (existsSync(fileURLToPath(new URL('../.env', import.meta.url)))) {
  console.error('backend/.env exists here. The sandbox refuses to run next to real settings.');
  process.exit(1);
}

const APP_SECRET = 'sandbox-app-secret-not-real';
const SPRINGFIT = '1110001110001';
const DURFI = '2220002220002';
const SERTA = '4440004440004';
const DURFI_ACCOUNT = '7770007770007';
const SERTA_ACCOUNT = '7770007770008';
const SPRINGFIT_ACCOUNT = '7770007770009';

const SHOP_DOMAIN = 'durfi-sandbox.myshopify.com';
const SHOP_SECRET = 'sandbox-shop-secret-not-real-000000';
const SHOP_SITE = 'durfi.test';
const SHOP_PRODUCTS = [
  { id: 501, title: 'Durfi Ortho Queen', handle: 'durfi-ortho-queen', price: 14999 },
  { id: 502, title: 'Memory foam pillow', handle: 'memory-foam-pillow', price: 2499 },
];

const mongod = await MongoMemoryServer.create();
Object.assign(process.env, {
  NODE_ENV: 'development',
  PORT: String(PORT),
  MONGODB_URI: mongod.getUri(),
  JWT_ACCESS_SECRET: 'sandbox-only-secret-that-is-long-enough-1234567890',
  BCRYPT_SALT_ROUNDS: '4',
  LEAD_DATA_KEY: Buffer.alloc(32, 9).toString('base64'),
  CLIENT_URL: `http://localhost:${PORT - 1}`,
  META_APP_SECRET: APP_SECRET,
  META_VERIFY_TOKEN: 'sandbox-meta-verify-token-123',
  WHATSAPP_VERIFY_TOKEN: 'sandbox-whatsapp-verify-123',
  WHATSAPP_ACCESS_TOKEN: 'sandbox-main-token-000000',
  WHATSAPP_NUMBER_BRANDS: `${SPRINGFIT}=springfit,${DURFI}=durfi,${SERTA}=serta`,
  WHATSAPP_WABA_ID: '9990009990009',
  WHATSAPP_BRAND_TOKENS:
    'springfit=sandbox-springfit-token,durfi=sandbox-durfi-token-0000,serta=sandbox-serta-token-0000',
  WHATSAPP_BRAND_APP_SECRETS: `springfit=${APP_SECRET},durfi=${APP_SECRET},serta=${APP_SECRET}`,
  WHATSAPP_SENDING_MODES: 'springfit=independent,durfi=independent,serta=independent',
  WHATSAPP_OUTBOUND_NUMBERS: `springfit=${SPRINGFIT},durfi=${DURFI},serta=${SERTA}`,
  WHATSAPP_MESSAGING_ACCOUNTS: `springfit=${SPRINGFIT_ACCOUNT},durfi=${DURFI_ACCOUNT},serta=${SERTA_ACCOUNT}`,
  WHATSAPP_AUTOMATIONS_MODE: MODE,
  SHOPIFY_STORES: `${SHOP_DOMAIN}=durfi`,
  SHOPIFY_CLIENT_IDS: `${SHOP_DOMAIN}=sandboxclientid0001`,
  SHOPIFY_CLIENT_SECRETS: `${SHOP_DOMAIN}=${SHOP_SECRET}`,
  SHOPIFY_CHECKOUT_STORES: SHOP_DOMAIN,
  STOREFRONT_TRACKING_KEYS: 'durfi=sandbox-site-key-durfi-000000000001',
  WEBSITE_ORIGIN_BRANDS: `${SHOP_SITE}=durfi,www.springfit.com=springfit`, // only for the links in messages
});

// ---- The network guard and fake Meta ----

const realFetch = globalThis.fetch;
const local = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let counter = 0;
const pick = (n) => (counter * 2654435761) % n; // deterministic spread

const tpl = (id, name, category, text, examples, extra = {}) => ({
  id,
  name,
  language: 'en',
  category,
  status: 'APPROVED',
  quality_score: { score: 'GREEN' },
  components: [
    ...(extra.header ? [{ type: 'HEADER', format: 'TEXT', text: extra.header }] : []),
    { type: 'BODY', text, example: { body_text: [examples] } },
    ...(extra.footer ? [{ type: 'FOOTER', text: extra.footer }] : []),
    ...(extra.buttons ? [{ type: 'BUTTONS', buttons: extra.buttons }] : []),
  ],
});
const library = (prefix, brand) => [
  tpl(
    `${prefix}1`,
    'order_confirmed',
    'UTILITY',
    `Hi {{1}}, thank you for your ${brand} order {{2}} of {{3}}. We’ll message you when it ships.`,
    ['Asha', '#1001', '₹14,999'],
    { header: 'Order confirmed', footer: `${brand} Sleep` },
  ),
  tpl(`${prefix}2`, 'order_on_the_way', 'UTILITY', 'Hi {{1}}, your order {{2}} has left our warehouse.', [
    'Asha',
    '#1001',
  ]),
  tpl(
    `${prefix}3`,
    'feedback_request',
    'UTILITY',
    'Hi {{1}}, how are you sleeping on your new {{2}}? Reply with a number from 1 to 5.',
    ['Asha', 'Ortho mattress'],
    { buttons: [{ type: 'QUICK_REPLY', text: 'Rate it' }] },
  ),
  tpl(
    `${prefix}4`,
    'premium_thanks',
    'UTILITY',
    'Thank you {{1}} for choosing our premium range (order {{2}}). Your sleep consultant will call to set it up.',
    ['Asha', '#1001'],
  ),
  tpl(
    `${prefix}5`,
    'pillow_offer',
    'MARKETING',
    'Hi {{1}}, complete your sleep setup: 20% off pillows this week. Reply STOP to opt out.',
    ['Asha'],
    { buttons: [{ type: 'URL', text: 'Shop pillows', url: 'https://shop.demo.test/pillows' }] },
  ),
  tpl(
    `${prefix}6`,
    'lead_hello',
    'MARKETING',
    'Hi {{1}}, thanks for your interest in {{2}}. Want a call from our sleep expert? Reply STOP to opt out.',
    ['Asha', 'Durfi'],
  ),
  tpl(
    `${prefix}7`,
    'follow_up_reminder',
    'UTILITY',
    'Hi {{1}}, {{2}} from our team will call you shortly as planned.',
    ['Asha', 'Kiran'],
  ),
  ...[
    [
      '8',
      'checkout_left',
      'Hi {{1}}, your {{2}} ({{3}}) is waiting at the checkout.',
      ['Asha', 'Ortho', '₹14,999'],
    ],
    ['9', 'cart_waiting', 'Hi {{1}}, you left {{2}} ({{3}}) in your cart.', ['Asha', 'Ortho', '₹14,999']],
    [
      '0',
      'still_looking',
      'Hi {{1}}, still thinking about {{2}}? It costs {{3}}.',
      ['Asha', 'Ortho', '₹14,999'],
    ],
  ].map(([n, name, text, examples]) =>
    tpl(`${prefix}${n}`, name, 'MARKETING', `${text} Reply STOP to opt out.`, examples, {
      buttons: [
        {
          type: 'URL',
          text: 'Open my cart',
          url: `https://www.${SHOP_SITE}/{{1}}`,
          example: [`https://www.${SHOP_SITE}/cart`],
        },
      ],
    }),
  ),
];
const TEMPLATES = {
  [DURFI_ACCOUNT]: library('81', 'Durfi'),
  [SERTA_ACCOUNT]: library('82', 'Serta'),
  [SPRINGFIT_ACCOUNT]: [], // the drafts in docs/whatsapp-template-drafts, below
};

function postWebhook(number, statuses) {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: { messaging_product: 'whatsapp', metadata: { phone_number_id: number }, statuses },
          },
        ],
      },
    ],
  });
  return realFetch(`http://127.0.0.1:${PORT}/api/v1/webhooks/whatsapp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': `sha256=${createHmac('sha256', APP_SECRET).update(body).digest('hex')}`,
    },
    body,
  }).catch(() => {});
}

/** Delivery updates like Meta's: most delivered, about half read, a few undeliverable. */
function simulateStatuses(number, id, to, callback, category) {
  const roll = pick(100);
  const base = { id, recipient_id: to, biz_opaque_callback_data: callback };
  const at = () => String(Math.floor(Date.now() / 1000));
  const pricing = { billable: true, pricing_model: 'PMP', category, type: 'regular' };
  setTimeout(() => postWebhook(number, [{ ...base, status: 'sent', timestamp: at() }]), 400);
  if (roll < 8) {
    setTimeout(
      () =>
        postWebhook(number, [
          {
            ...base,
            status: 'failed',
            timestamp: at(),
            errors: [{ code: 131026, title: 'Message undeliverable' }],
          },
        ]),
      1500,
    );
    return;
  }
  setTimeout(() => postWebhook(number, [{ ...base, status: 'delivered', timestamp: at(), pricing }]), 1500);
  if (roll < 60)
    setTimeout(
      () => postWebhook(number, [{ ...base, status: 'read', timestamp: at(), pricing }]),
      4000 + roll * 50,
    );
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (local.has(url.hostname)) return realFetch(input, init);
  if (url.hostname !== 'graph.facebook.com') {
    throw new Error(`Sandbox: outgoing request to ${url.hostname} refused (nothing leaves this machine)`);
  }
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
  const [, , id, edge] = url.pathname.split('/');
  if (edge === 'messages' && (init.method ?? 'GET') === 'POST') {
    if (body?.status === 'read') return json(200, { success: true });
    counter += 1;
    const wamid = `wamid.sandbox.auto.${counter}`;
    if (body?.type === 'template') {
      const category =
        Object.values(TEMPLATES)
          .flat()
          .find((item) => item.name === body.template?.name)
          ?.category.toLowerCase() ?? 'utility';
      simulateStatuses(id, wamid, body.to, body.biz_opaque_callback_data, category);
    }
    return json(200, {
      messaging_product: 'whatsapp',
      contacts: [{ wa_id: body?.to }],
      messages: [{ id: wamid }],
    });
  }
  if (edge === 'message_templates') return json(200, { data: TEMPLATES[id] ?? [] });
  if (!edge && url.searchParams.get('fields')?.includes('health_status')) {
    return json(200, { health_status: { can_send_message: 'AVAILABLE', entities: [] }, id });
  }
  return json(200, { id, data: [] });
};

// ---- The app ----

const { connectDatabase } = await import('#config/database.js');
const { createApp } = await import('../src/app.js');
const { emailService } = await import('#services/email/email.service.js');
const { ensureDefaultRoles } = await import('#modules/role/role.service.js');
const { User } = await import('#modules/user/user.model.js');
const { Role } = await import('#modules/role/role.model.js');
const { Region } = await import('#modules/org/region.model.js');
const { Team } = await import('#modules/org/team.model.js');
const { Lead } = await import('#modules/lead/lead.model.js');
const { LeadActivity } = await import('#modules/lead/lead-activity.model.js');
const { AudienceContact } = await import('#modules/audience/audience.model.js');
const { syncPhones } = await import('#modules/audience/audience.sync.js');
const { phoneFields, nameKeysFor } = await import('#utils/contact.js');
const { buildDefinition } = await import('#modules/whatsapp/template-editor.js');
const { upsertOrder } = await import('#modules/integration/shopify/shopify.orders.js');
const { fromWebhook } = await import('#modules/integration/shopify/shopify.mapper.js');
const { refreshBrandTemplates } = await import('#modules/whatsapp/template-library.js');
const { WhatsAppTemplate } = await import('#modules/whatsapp/template.model.js');
const { ShopifyProduct } = await import('#modules/integration/shopify/shopify.models.js');
const { ShopifyCheckout, StorefrontVisitor } =
  await import('#modules/integration/storefront/storefront.models.js');
const { buildPixelCode } = await import('#modules/integration/storefront/pixel-code.js');
const { WhatsAppAutomation, WhatsAppAutomationCursor, WhatsAppAutomationRun, WhatsAppAutomationSend } =
  await import('#modules/whatsapp/automation/automation.model.js');
const { forgetActiveAutomations } = await import('#modules/whatsapp/automation/automation.observers.js');
const { config } = await import('#config/env.js');
const engine = await import('#modules/whatsapp/automation/automation.engine.js');

for (const key of Object.keys(emailService)) {
  if (typeof emailService[key] === 'function' && key.startsWith('send')) {
    emailService[key] = async (user) => {
      console.log(`[sandbox email] ${key} to ${user?.email ?? '?'}`);
      return true;
    };
  }
}

await connectDatabase(mongod.getUri());
await ensureDefaultRoles();
const app = createApp();
await new Promise((resolve) => app.listen(PORT, resolve));
// Springfit's cross-sell and win-back, as sent to Meta (here they count as approved).
const drafts = JSON.parse(
  readFileSync(
    new URL('../../docs/whatsapp-template-drafts/convertway-replacements.json', import.meta.url),
    'utf8',
  ),
).filter((item) => item.brand === 'springfit');
drafts.forEach(({ draft }, index) =>
  TEMPLATES[SPRINGFIT_ACCOUNT].push({ id: `83${index}`, status: 'APPROVED', ...buildDefinition(draft) }),
);
await Promise.all(['springfit', 'durfi', 'serta'].map((brand) => refreshBrandTemplates(brand)));

// ---- Made-up people ----

const PASSWORD = 'Sandbox-Pass-2026';
const region = await Region.create({ name: 'West (sandbox)' });
const durfiTeam = await Team.create({ name: 'Durfi Sales', region: region._id, brand: 'durfi' });
const sertaTeam = await Team.create({ name: 'Serta Sales', region: region._id, brand: 'serta' });
const role = (slug, name, permissions, scope = 'all') =>
  Role.create({ slug, name, description: 'Sandbox role', scope, permissions });
await role('sbx-auto-builder', 'Automation builder', [
  'lead.view',
  'customer.view',
  'automation.view',
  'automation.create',
]);
await role('sbx-auto-approver', 'Automation approver', ['automation.view', 'automation.approve']);
await role('sbx-auto-activator', 'Automation activator', [
  'automation.view',
  'automation.activate',
  'automation.manage',
]);
await role('sbx-auto-viewer', 'Automation viewer', ['automation.view']);
async function person(name, email, slug, team = durfiTeam) {
  const roleDoc = await Role.findOne({ slug });
  return User.create({
    name,
    email,
    role: roleDoc._id,
    team: team?._id ?? null,
    region: region._id,
    password: PASSWORD,
  });
}
await person('Sandbox Admin', 'admin@demo.test', 'super-admin', null);
await person('Maya Builder', 'maya@demo.test', 'sbx-auto-builder');
await person('Arjun Approver', 'arjun@demo.test', 'sbx-auto-approver');
await person('Neha Activator', 'neha@demo.test', 'sbx-auto-activator');
await person('Vik Viewer', 'vik@demo.test', 'sbx-auto-viewer');
const exec = await person('Kiran Exec', 'kiran@demo.test', 'sales-exec');

async function signIn(email) {
  const res = await realFetch(`http://127.0.0.1:${PORT}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const token = (await res.json()).data?.accessToken;
  if (!token) throw new Error(`Sandbox sign-in failed for ${email}`);
  return async (method, path, body) => {
    const reply = await realFetch(`http://127.0.0.1:${PORT}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      ...(body && { body: JSON.stringify(body) }),
    });
    const data = await reply.json();
    if (!reply.ok)
      throw new Error(`${method} ${path}: ${data.message} ${JSON.stringify(data.details ?? '')}`);
    return data.data;
  };
}
const as = {
  admin: await signIn('admin@demo.test'),
  maya: await signIn('maya@demo.test'),
  arjun: await signIn('arjun@demo.test'),
  neha: await signIn('neha@demo.test'),
};

// ---- Made-up customers, orders and leads ----

const FIRST = [
  'Asha',
  'Rahul',
  'Priya',
  'Vikram',
  'Sneha',
  'Arjun',
  'Meera',
  'Karan',
  'Divya',
  'Rohan',
  'Anjali',
  'Suresh',
];
const LAST = ['Verma', 'Sharma', 'Iyer', 'Patel', 'Reddy', 'Nair', 'Gupta', 'Khan', 'Joshi', 'Das'];
const PRODUCTS = [
  ['Durfi Ortho Queen', 14999],
  ['Durfi Hybrid King', 32999],
  ['Memory foam pillow', 2499],
  ['Durfi Cloud Single', 9999],
];
let phone = 0;
let orderId = 70_000;
const nextPhone = () => `+9198${String(77000000 + (phone += 1)).padStart(8, '0')}`;
const nameAt = (i) => `${FIRST[i % FIRST.length]} ${LAST[(i * 7) % LAST.length]}`;

async function order(
  i,
  {
    placedAt = new Date(),
    financial = 'pending',
    fulfillment = null,
    brand = 'durfi',
    product = PRODUCTS[i % PRODUCTS.length],
  } = {},
) {
  const id = (orderId += 1);
  const [title, price] = product;
  const name = nameAt(i);
  const number = nextPhone();
  const [first, ...rest] = name.split(' ');
  const payload = {
    id,
    name: `#${brand === 'durfi' ? 'D' : 'S'}${id}`,
    order_number: id,
    created_at: placedAt.toISOString(),
    processed_at: placedAt.toISOString(),
    updated_at: new Date().toISOString(),
    cancelled_at: null,
    financial_status: financial,
    fulfillment_status: fulfillment,
    current_total_price: `${price}.00`,
    currency: 'INR',
    customer: { first_name: first, last_name: rest.join(' '), phone: number },
    billing_address: { name, phone: number, city: 'Pune', zip: '411001', address1: '1 Demo Road' },
    line_items: [{ id: id * 10, sku: 'DEMO-SKU', title, quantity: 1, price: `${price}.00` }],
  };
  await upsertOrder({ domain: `${brand}-sandbox.myshopify.com`, brand }, fromWebhook(payload));
  return payload;
}
async function updateOrder(payload, changes, brand = 'durfi') {
  Object.assign(payload, changes, { updated_at: new Date().toISOString() });
  await upsertOrder({ domain: `${brand}-sandbox.myshopify.com`, brand }, fromWebhook(payload));
}
async function lead(i, { status = 'new', brand = 'durfi', consent = i % 3 !== 0 } = {}) {
  const name = nameAt(i + 5);
  const fields = phoneFields(nextPhone());
  const doc = await Lead.create({
    name,
    nameKeys: nameKeysFor(name),
    ...fields,
    brand,
    city: 'Pune',
    source: ['meta', 'google', 'website'][i % 3],
    status,
    interest: 'Ortho mattress',
    receivedAt: new Date(),
    lastEnquiryAt: new Date(),
    lastActivityAt: new Date(),
    assignedTo: exec._id,
    team: brand === 'durfi' ? durfiTeam._id : sertaTeam._id,
    region: region._id,
  });
  await LeadActivity.create({ lead: doc._id, type: 'received', data: { source: doc.source } });
  if (consent) {
    await syncPhones([fields.phoneHash]);
    await AudienceContact.updateOne(
      { brand, phoneHash: fields.phoneHash },
      {
        $set: {
          consent: {
            status: 'opted_in',
            source: 'whatsapp_button',
            reference: 'sandbox',
            at: new Date(),
            evidence: 'Sandbox opt-in',
          },
        },
      },
    );
  }
  return doc;
}

// Past orders and leads: there before any automation is on, so they are never enrolled.
for (let i = 0; i < 25; i += 1)
  await order(i, {
    placedAt: new Date(Date.now() - (i + 1) * 86_400_000),
    financial: 'paid',
    fulfillment: i % 2 ? 'fulfilled' : null,
  });
for (let i = 0; i < 12; i += 1) await lead(i);
// Springfit: a product of each kind, and buyers of some, for "What they haven't bought yet".
const SPRINGFIT_PRODUCTS = [
  ['Demo Pillow', 999],
  ['Demo Quilt', 2499],
  ['Demo Protector', 1499],
  ['Demo Mattress Topper', 4999],
  ['Demo Cushions', 599],
  ['Demo Ortho Mattress', 15999],
];
await ShopifyProduct.create(
  SPRINGFIT_PRODUCTS.map(([title, price], index) => ({
    store: 'springfit-sandbox.myshopify.com',
    brand: 'springfit',
    shopifyId: `gid://shopify/Product/${601 + index}`,
    title,
    handle: title.toLowerCase().replaceAll(' ', '-'),
    status: 'active',
    variants: [{ variantId: `${601 + index}1`, size: '', price }],
  })),
);
for (const [index, product] of SPRINGFIT_PRODUCTS.entries())
  await order(50 + index, {
    brand: 'springfit',
    product,
    financial: 'paid',
    placedAt: new Date(Date.now() - (index + 1) * 3_600_000),
  });

// ---- Automations in every state, built through the API like a person would ----

const tid = async (name, brand = 'durfi') =>
  String((await WhatsAppTemplate.findOne({ brand, name }).lean())._id);
const send = async (id, name, mapping, brand = 'durfi') => ({
  id,
  type: 'send',
  send: { templateId: await tid(name, brand), mapping },
});
const NAME = { source: 'lead.first_name', fallback: 'there' };
const ORDER = { source: 'order.number' };
const TOTAL = { source: 'order.total' };
const ITEMS = { source: 'order.items', fallback: 'new mattress' };

await as.admin('PATCH', '/whatsapp/automations/settings', {
  brands: { springfit: { enabled: true }, durfi: { enabled: true }, serta: { enabled: true } },
  triggers: {
    order_created: { enabled: true },
    order_shipped: { enabled: true },
    post_purchase_feedback: { enabled: true },
    lead_created: { enabled: true },
    abandoned_checkout: { enabled: true },
    cart_reminder: { enabled: true },
    browse_reminder: { enabled: true },
  },
  convertway: {
    add: ['order_created', 'abandoned_checkout', 'cart_reminder', 'browse_reminder'].map((trigger) => ({
      brand: 'durfi',
      trigger,
      note: 'Sandbox: ConvertWay has no such flow here',
    })),
  },
});

async function build(body) {
  return as.maya('POST', '/whatsapp/automations', body);
}
const confirmation = await build({
  name: 'Durfi order confirmation',
  description: 'Thanks the buyer as soon as the order arrives.',
  brand: 'durfi',
  trigger: { type: 'order_created', config: {} },
  steps: [await send('s1', 'order_confirmed', { 'body:1': NAME, 'body:2': ORDER, 'body:3': TOTAL })],
  frequency: { cooldownHours: 0 },
});
const feedback = await build({
  name: 'Durfi feedback after shipping',
  brand: 'durfi',
  trigger: { type: 'post_purchase_feedback', config: { delayDays: 7 } },
  quietHours: { enabled: true, start: '21:00', end: '09:00' },
  steps: [
    {
      id: 'c1',
      type: 'condition',
      condition: { field: 'order.total', op: 'gte', value: 25000 },
      yes: [await send('s-premium', 'premium_thanks', { 'body:1': NAME, 'body:2': ORDER })],
      no: [await send('s-feedback', 'feedback_request', { 'body:1': NAME, 'body:2': ITEMS })],
    },
    { id: 'w1', type: 'wait', wait: { amount: 3, unit: 'days' } },
    {
      id: 'c2',
      type: 'condition',
      condition: { field: 'contact.marketing_consent', op: 'is', value: true },
      yes: [await send('s-offer', 'pillow_offer', { 'body:1': NAME })],
      no: [{ id: 'e1', type: 'end' }],
    },
  ],
});
const shipped = await build({
  name: 'Durfi shipping update',
  brand: 'durfi',
  trigger: { type: 'order_shipped', config: {} },
  steps: [await send('s1', 'order_on_the_way', { 'body:1': NAME, 'body:2': ORDER })],
});
await build({
  name: 'Durfi new-lead hello',
  brand: 'durfi',
  trigger: { type: 'lead_created', config: {} },
  quietHours: { enabled: true, start: '21:00', end: '09:00' },
  steps: [
    { id: 'w1', type: 'wait', wait: { amount: 10, unit: 'minutes' } },
    await send('s1', 'lead_hello', { 'body:1': NAME, 'body:2': { source: 'brand.name' } }),
  ],
});
await build({
  name: 'Serta COD confirmation',
  description: 'Waiting for the payment method to be kept on orders.',
  brand: 'serta',
  trigger: { type: 'cod_confirmation', config: {} },
  steps: [await send('s1', 'order_confirmed', { 'body:1': NAME, 'body:2': ORDER, 'body:3': TOTAL }, 'serta')],
});

const SHOP = (total) => ({
  'body:1': NAME,
  'body:2': { source: 'shop.items' },
  'body:3': { source: total ? 'shop.total' : 'shop.price' },
});
const shopping = [
  await build({
    name: 'Durfi checkout recovery',
    description: 'Two reminders for people who stopped at the checkout.',
    brand: 'durfi',
    trigger: { type: 'abandoned_checkout', config: { delayMinutes: 30 } },
    steps: [
      await send('s1', 'checkout_left', SHOP(true)),
      { id: 'w1', type: 'wait', wait: { amount: 3, unit: 'hours' } },
      await send('s2', 'cart_waiting', SHOP(true)),
    ],
    frequency: { cooldownHours: 0 },
  }),
  await build({
    name: 'Durfi cart reminder',
    brand: 'durfi',
    trigger: { type: 'cart_reminder', config: { delayMinutes: 30 } },
    steps: [await send('s1', 'cart_waiting', SHOP(true))],
    frequency: { cooldownHours: 0 },
  }),
  await build({
    name: 'Durfi browsing reminder',
    brand: 'durfi',
    trigger: { type: 'browse_reminder', config: { delayMinutes: 30 } },
    steps: [await send('s1', 'still_looking', SHOP(false))],
    frequency: { cooldownHours: 0 },
  }),
];

for (const automation of [confirmation, shipped, feedback, ...shopping])
  await as.maya('POST', `/whatsapp/automations/${automation.id}/submit`, {});
for (const automation of [confirmation, shipped, ...shopping])
  await as.arjun('POST', `/whatsapp/automations/${automation.id}/approval`, { decision: 'approve' });
if (MODE !== 'off') {
  for (const automation of [confirmation, ...shopping])
    await as.neha('POST', `/whatsapp/automations/${automation.id}/activate`, {
      mode: MODE === 'live' ? 'live' : 'dry_run',
      confirm: true,
    });
}

// ---- The engine and new arrivals ----

engine.startAutomationEngine();
await engine.tick({ force: true }); // starts watching "from now on"

// ---- The made-up shop ----

await ShopifyProduct.create(
  SHOP_PRODUCTS.map((product) => ({
    store: SHOP_DOMAIN,
    brand: 'durfi',
    shopifyId: `gid://shopify/Product/${product.id}`,
    title: product.title,
    handle: product.handle,
    status: 'active',
    variants: [{ variantId: `${product.id}1`, size: '', price: product.price }],
  })),
);
// The phone filled in on the shop's page agreed to marketing; any other number has not.
const shopper = await lead(400, { consent: false });
const shopperPhone = phoneFields('+919845550001');
await Lead.updateOne({ _id: shopper._id }, { $set: { name: 'Tara Demo', ...shopperPhone } });
await syncPhones([shopperPhone.phoneHash]);
await AudienceContact.updateOne(
  { brand: 'durfi', phoneHash: shopperPhone.phoneHash },
  {
    $set: {
      consent: {
        status: 'opted_in',
        source: 'whatsapp_button',
        reference: 'sandbox',
        at: new Date(),
        evidence: 'Sandbox opt-in',
      },
    },
  },
);

/** "Time passes": everything the shopping reminders look at moves into the past. */
async function skip(minutes) {
  const move = async (model, paths) => {
    for (const path of paths)
      await model.collection.updateMany({ [path]: { $type: 'date' } }, [
        { $set: { [path]: { $subtract: [`$${path}`, minutes * 60_000] } } },
      ]);
  };
  await move(ShopifyCheckout, ['startedAt', 'activityAt', 'seenAt', 'completedAt', 'closedAt']);
  await move(StorefrontVisitor, ['browse.at', 'cart.at', 'cart.startedAt', 'lastSeenAt', 'purchasedAt']);
  await move(WhatsAppAutomation, ['activatedAt']);
  await move(WhatsAppAutomationCursor, ['startedAt', 'at']);
  await move(WhatsAppAutomationRun, ['dueAt', 'nextAt', 'createdAt', 'endedAt']);
  await move(WhatsAppAutomationSend, ['at', 'createdAt', 'sentAt']);
  forgetActiveAutomations();
  await engine.tick({ force: true });
}
await startSandboxStore({
  port: PORT + 1,
  apiPort: PORT,
  domain: SHOP_DOMAIN,
  secret: SHOP_SECRET,
  site: SHOP_SITE,
  products: SHOP_PRODUCTS,
  pixelCode: buildPixelCode({
    endpoint: config.storefront.trackingUrl,
    key: [...config.storefront.trackingKeys.keys()][0],
    brandLabel: 'Durfi',
  }),
  skip,
});

let arrivals = 0;
const recent = [];
async function arrive() {
  arrivals += 1;
  const payload = await order(100 + arrivals, { financial: arrivals % 3 ? 'paid' : 'pending' });
  recent.push(payload);
  if (arrivals % 4 === 0) {
    const earlier = recent.shift();
    await updateOrder(earlier, { fulfillment_status: 'fulfilled' });
  }
  if (arrivals % 3 === 0) await lead(200 + arrivals);
}
for (let i = 0; i < 6; i += 1) await arrive();
setInterval(
  () => arrive().catch((error) => console.error('[sandbox] arrival failed', error.message)),
  ARRIVE_MS,
);

console.log(`
WhatsApp automations sandbox on http://localhost:${PORT} (automations mode: ${MODE})
Sign in with any of these (password ${PASSWORD}):
  admin@demo.test (Super Admin), maya@demo.test (builds), arjun@demo.test (approves),
  neha@demo.test (switches on, pauses), vik@demo.test (only views)
A new made-up Shopify order arrives every ${ARRIVE_MS / 1000} s; some ship, some leads arrive.
The made-up shop with the website code: http://localhost:${PORT + 1}
Nothing leaves this machine. Ctrl+C ends it and the data is gone.
`);
