/**
 * A throwaway sandbox for WhatsApp marketing (docs/whatsapp-marketing.md → "Sandbox"): Templates,
 * Audience & Segments, Campaigns and Chats together, on an in-memory MongoDB with made-up people and
 * a fake Meta. Nothing leaves this machine: every outgoing request to a host other than this
 * computer is refused, and the Graph API is answered here (templates submitted to it are approved
 * after a few seconds; delivery webhooks are posted back to the sandbox itself).
 *
 *   node scripts/whatsapp-sandbox.js                 # API on :5291, about 1,500 leads
 *   node scripts/whatsapp-sandbox.js 100000          # the same with 100,000 leads (a minute to start)
 *   API_PROXY_TARGET=http://localhost:5291 npx vite --port 5290 --strictPort   # in frontend/
 *
 * Never point it at a real database: it starts its own and refuses to run with a backend/.env
 * present (that file could hold real credentials). Every id, number, name and secret is made up.
 */
import { createHmac } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { MongoMemoryServer } from 'mongodb-memory-server';

const PORT = Number(process.env.SANDBOX_PORT ?? 5291);
const MODE = process.env.SANDBOX_CAMPAIGNS_MODE ?? 'live'; // live against the fake Meta, or dry_run / off
const LEADS = Number(process.argv[2] ?? 1500);
const APPROVE_AFTER_MS = 8000;

if (existsSync(fileURLToPath(new URL('../.env', import.meta.url)))) {
  console.error('backend/.env exists here. The sandbox refuses to run next to real settings.');
  process.exit(1);
}
// Nothing from a real setup in the shell can leak in.
for (const key of Object.keys(process.env)) {
  if (
    /^(MONGO|META|GOOGLE|SHOPIFY|WHATSAPP|SMTP|AWS|S3|FILE_STORAGE|ANTHROPIC|OPENAI|MYOPERATOR|LEAD_DATA)/.test(
      key,
    )
  )
    delete process.env[key];
}

const APP_SECRET = 'sandbox-app-secret-not-real';
const BRANDS = ['springfit', 'serta', 'simmons', 'amore', 'durfi'];
const NUMBER = Object.fromEntries(BRANDS.map((brand, i) => [brand, `${i + 1}110001110001`]));
const ACCOUNT = Object.fromEntries(BRANDS.map((brand, i) => [brand, `${i + 1}770007770007`]));
const pairs = (value) => BRANDS.map((brand) => `${brand}=${value(brand)}`).join(',');

const mongod = await MongoMemoryServer.create();
Object.assign(process.env, {
  // SANDBOX_ENV=test: no rate limits, for scripts that open many pages quickly.
  NODE_ENV: process.env.SANDBOX_ENV ?? 'development',
  PORT: String(PORT),
  MONGODB_URI: mongod.getUri(),
  JWT_ACCESS_SECRET: 'sandbox-only-secret-that-is-long-enough-1234567890',
  BCRYPT_SALT_ROUNDS: '4',
  LEAD_DATA_KEY: Buffer.alloc(32, 9).toString('base64'),
  LOG_LEVEL: process.env.LOG_LEVEL ?? 'warn',
  CLIENT_URL: `http://localhost:${PORT - 1}`,
  UPLOAD_DIR: mkdtempSync(path.join(tmpdir(), 'vfi-sandbox-')),
  META_APP_SECRET: APP_SECRET,
  META_VERIFY_TOKEN: 'sandbox-meta-verify-token-123',
  WHATSAPP_VERIFY_TOKEN: 'sandbox-whatsapp-verify-123',
  WHATSAPP_ACCESS_TOKEN: 'sandbox-main-token-000000',
  WHATSAPP_NUMBER_BRANDS: BRANDS.map((brand) => `${NUMBER[brand]}=${brand}`).join(','),
  WHATSAPP_WABA_ID: '9990009990009',
  WHATSAPP_BRAND_TOKENS: pairs((brand) => `sandbox-${brand}-token-0000`),
  WHATSAPP_BRAND_APP_SECRETS: pairs(() => APP_SECRET),
  WHATSAPP_APP_IDS: pairs((brand) => `${BRANDS.indexOf(brand) + 1}330003330003`),
  WHATSAPP_SENDING_MODES: pairs(() => 'independent'),
  WHATSAPP_OUTBOUND_NUMBERS: pairs((brand) => NUMBER[brand]),
  WHATSAPP_MESSAGING_ACCOUNTS: pairs((brand) => ACCOUNT[brand]),
  WHATSAPP_CAMPAIGNS_MODE: MODE,
});

// ---- The network guard and fake Meta ----

const realFetch = globalThis.fetch;
const local = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let counter = 0;
const pick = (n) => (counter * 2654435761) % n; // deterministic spread, no Math.random needed

function postWebhook(number, value) {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: { messaging_product: 'whatsapp', metadata: { phone_number_id: number }, ...value },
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

/** Delivery updates like Meta's: most delivered, about half read, a few undeliverable, a few STOPs. */
function simulateStatuses(number, id, to, callback, category) {
  const roll = pick(100);
  const base = { id, recipient_id: to, biz_opaque_callback_data: callback };
  const at = () => String(Math.floor(Date.now() / 1000));
  const pricing = { billable: true, pricing_model: 'PMP', category, type: 'regular' };
  const status = (value, after) =>
    setTimeout(() => postWebhook(number, { statuses: [{ ...base, timestamp: at(), ...value }] }), after);
  status({ status: 'sent' }, 400);
  if (roll < 6) {
    status({ status: 'failed', errors: [{ code: 131026, title: 'Message undeliverable' }] }, 1500);
    return;
  }
  status({ status: 'delivered', pricing }, 1500);
  if (roll < 58) status({ status: 'read', pricing }, 4000 + roll * 80);
  if (roll === 57) {
    setTimeout(
      () =>
        postWebhook(number, {
          contacts: [{ profile: { name: 'Sandbox Person' }, wa_id: to }],
          messages: [{ from: to, id: `${id}.reply`, timestamp: at(), type: 'text', text: { body: 'STOP' } }],
        }),
      9000,
    );
  }
}

/** What each brand's Messaging account holds, as Meta lists it. */
const metaTemplates = Object.fromEntries(
  BRANDS.map((brand, i) => {
    const label = `${brand[0].toUpperCase()}${brand.slice(1)}`;
    const template = (n, name, category, status, components, extra = {}) => ({
      id: `${i + 1}0${n}`,
      name: `${brand}_${name}`,
      language: 'en',
      category,
      status,
      quality_score: { score: n === 1 ? 'GREEN' : 'UNKNOWN' },
      components,
      ...extra,
    });
    return [
      ACCOUNT[brand],
      [
        template(1, 'festive_offer', 'MARKETING', 'APPROVED', [
          { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['sandbox'] } },
          {
            type: 'BODY',
            text: `Hi {{1}}, the ${label} festive sale is on: up to {{2}} off mattresses this week. See the offers with the button below.`,
            example: { body_text: [['Asha', '25%']] },
          },
          { type: 'FOOTER', text: 'Reply STOP to opt out' },
          {
            type: 'BUTTONS',
            buttons: [
              {
                type: 'URL',
                text: 'See the offers',
                url: 'https://demo.test/sale/{{1}}',
                example: ['diwali'],
              },
              { type: 'QUICK_REPLY', text: 'Stop promotions' },
            ],
          },
        ]),
        template(2, 'new_arrivals', 'MARKETING', 'APPROVED', [
          { type: 'HEADER', format: 'TEXT', text: 'New this month' },
          {
            type: 'BODY',
            text: `Hello {{1}}, new ${label} pillows and toppers have arrived. Use code {{2}} in the store.`,
            example: { body_text: [['Asha', 'SLEEP10']] },
          },
          { type: 'FOOTER', text: 'Reply STOP to opt out' },
        ]),
        template(3, 'store_visit_reminder', 'UTILITY', 'APPROVED', [
          {
            type: 'BODY',
            text: `Hi {{1}}, a reminder of your ${label} store visit about {{2}}. Reply here if you need to change it.`,
            example: { body_text: [['Asha', 'an ortho mattress']] },
          },
        ]),
        template(4, 'clearance', 'MARKETING', 'REJECTED', [{ type: 'BODY', text: 'Everything must go!!!' }], {
          rejected_reason: 'PROMOTIONAL',
        }),
        template(5, 'winter_care', 'MARKETING', 'PAUSED', [
          { type: 'BODY', text: 'Keep your mattress warm and dry this winter. Reply STOP to opt out.' },
        ]),
      ],
    ];
  }),
);

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (local.has(url.hostname)) return realFetch(input, init);
  if (url.hostname !== 'graph.facebook.com') {
    throw new Error(`Sandbox: outgoing request to ${url.hostname} refused (nothing leaves this machine)`);
  }
  const method = init.method ?? 'GET';
  let body = null;
  if (typeof init.body === 'string') {
    try {
      body = JSON.parse(init.body);
    } catch {
      // form fields: not needed here
    }
  }
  const [, , id, edge] = url.pathname.split('/');
  if (edge === 'messages' && method === 'POST') {
    if (body?.status === 'read') return json(200, { success: true });
    counter += 1;
    if (pick(100) < 2) {
      return json(400, {
        error: {
          message: '(#131026) Message undeliverable',
          type: 'OAuthException',
          code: 131026,
          fbtrace_id: 'SandboxTrace',
        },
      });
    }
    const wamid = `wamid.sandbox.${counter}`;
    if (body?.type === 'template') {
      const template = Object.values(metaTemplates)
        .flat()
        .find((item) => item.name === body.template?.name);
      simulateStatuses(
        id,
        wamid,
        body.to,
        body.biz_opaque_callback_data,
        String(template?.category ?? 'MARKETING').toLowerCase(),
      );
    }
    return json(200, {
      messaging_product: 'whatsapp',
      contacts: [{ wa_id: body?.to }],
      messages: [{ id: wamid }],
    });
  }
  if (edge === 'message_templates') {
    const list = metaTemplates[id];
    if (!list) return json(400, { error: { message: 'Unknown account', code: 100 } });
    if (method === 'GET') return json(200, { data: list });
    if (method === 'DELETE') {
      const index = list.findIndex((item) => item.id === url.searchParams.get('hsm_id'));
      if (index >= 0) list.splice(index, 1);
      return json(200, { success: index >= 0 });
    }
    counter += 1;
    const template = { ...body, id: `90${counter}`, status: 'PENDING' };
    list.push(template);
    setTimeout(() => (template.status = 'APPROVED'), APPROVE_AFTER_MS);
    return json(200, { id: template.id, status: 'PENDING', category: template.category });
  }
  if (edge === 'media' && method === 'POST') return json(200, { id: `70${(counter += 1)}` });
  if (edge === 'uploads') return json(200, { id: `upload:${(counter += 1)}` });
  if (String(id).startsWith('upload')) return json(200, { h: `handle-${(counter += 1)}` });
  if (!edge && method === 'POST') {
    const template = Object.values(metaTemplates)
      .flat()
      .find((item) => item.id === id);
    if (!template) return json(400, { error: { message: 'Unknown template', code: 100 } });
    Object.assign(template, body, { status: 'PENDING' });
    setTimeout(() => (template.status = 'APPROVED'), APPROVE_AFTER_MS);
    return json(200, { success: true });
  }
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
const { getIvrDesk } = await import('#modules/ivr/ivr-desk.js');
const { refreshFreshStart } = await import('#modules/lead/fresh-start.js');
const { User } = await import('#modules/user/user.model.js');
const { Role } = await import('#modules/role/role.model.js');
const { Region } = await import('#modules/org/region.model.js');
const { Team } = await import('#modules/org/team.model.js');
const { Lead } = await import('#modules/lead/lead.model.js');
const { Customer } = await import('#modules/customer/customer.model.js');
const { Order } = await import('#modules/customer/order.model.js');
const { WhatsAppConversation } = await import('#modules/whatsapp/whatsapp.model.js');
const { AudienceContact } = await import('#modules/audience/audience.model.js');
const audienceSync = await import('#modules/audience/audience.sync.js');
const { cleanUpImports } = await import('#modules/audience/import.service.js');
const { recountAllSegments } = await import('#modules/audience/segment.service.js');
const { startConsentPrompts } = await import('#modules/audience/consent-prompt.service.js');
const { syncBrandTemplates, startTemplateSync } = await import('#modules/whatsapp/template-library.js');
const { startInboundLeadWorker } = await import('#modules/integration/inbound-lead.worker.js');
const { phoneFields, nameKeysFor } = await import('#utils/contact.js');
const { startCampaignEngine, runCampaignEngineOnce } =
  await import('#modules/whatsapp/campaign/campaign.engine.js');

// Emails go to the console, never out.
for (const key of Object.keys(emailService)) {
  if (typeof emailService[key] === 'function' && key.startsWith('send')) {
    emailService[key] = async (user, payload) => {
      console.log(
        `[sandbox email] ${key} to ${user?.email ?? '?'}${typeof payload === 'string' ? ` code ${payload}` : ''}`,
      );
      return true;
    };
  }
}

await connectDatabase(mongod.getUri());
await ensureDefaultRoles();
await getIvrDesk();
await refreshFreshStart();
const app = createApp();
await new Promise((resolve) => app.listen(PORT, resolve));

// ---- People: the roles recommended in docs/whatsapp-marketing.md ----

const PASSWORD = 'Sandbox-Pass-2026';
const region = await Region.create({ name: 'West (sandbox)' });
const teams = {};
for (const brand of ['durfi', 'serta']) {
  teams[brand] = await Team.create({
    name: `${brand[0].toUpperCase()}${brand.slice(1)} Sales`,
    region: region._id,
    brand,
  });
}

const role = (slug, name, permissions, scope = 'all') =>
  Role.create({ slug, name, description: 'Sandbox role', scope, permissions });
const BUILDER = [
  'lead.view',
  'audience.view',
  'audience.segment.create',
  'audience.segment.edit',
  'audience.import',
  'audience.tag.manage',
  'campaign.view',
  'campaign.create',
];
// Maya uploads consent files; Arjun writes the consent wording and approves opt-in files.
await role('sbx-builder', 'Marketing Executive', [...BUILDER, 'audience.consent.import']);
await role('sbx-manager', 'Marketing Manager', [
  ...BUILDER.filter((key) => key !== 'campaign.create'),
  'audience.segment.archive',
  'audience.suppression.manage',
  'whatsapp.templates',
  'whatsapp.manage',
  'campaign.approve',
  'campaign.cancel',
  'audience.consent.manage',
  'audience.consent.approve',
]);
await role('sbx-launcher', 'Campaign Operations', [
  'lead.view',
  'audience.view',
  'campaign.view',
  'campaign.launch',
  'campaign.cancel',
]);
await role('sbx-brand', 'Brand Marketing (own brand)', BUILDER, 'team');

async function person(name, email, slug, team = null) {
  const roleDoc = await Role.findOne({ slug });
  return User.create({
    name,
    email,
    role: roleDoc._id,
    team: team?._id ?? null,
    region: region._id,
    password: PASSWORD,
    tourDoneAt: new Date(),
  });
}
await person('Sandbox Admin', 'admin@demo.test', 'super-admin');
await person('Dev Sandbox', 'dev@demo.test', 'developer');
await person('Maya Builder', 'maya@demo.test', 'sbx-builder');
await person('Arjun Approver', 'arjun@demo.test', 'sbx-manager');
await person('Neha Launcher', 'neha@demo.test', 'sbx-launcher');
await person('Ravi Serta', 'ravi@demo.test', 'sbx-brand', teams.serta);
const execs = [
  await person('Kiran Exec', 'kiran@demo.test', 'sales-exec', teams.durfi),
  await person('Pooja Exec', 'pooja@demo.test', 'sales-exec', teams.durfi),
  await person('Sameer Exec', 'sameer@demo.test', 'sales-exec', teams.serta),
];

// ---- Made-up leads, customers, orders and chats ----

const FIRST = 'Asha Rahul Priya Vikram Sneha Arjun Meera Karan Divya Rohan Anjali Suresh Kavya Aditya'.split(
  ' ',
);
const LAST = 'Verma Sharma Iyer Patel Reddy Nair Gupta Khan Joshi Das Menon Singh Bose'.split(' ');
const PLACES = [
  ['Pune', 'Maharashtra'],
  ['Mumbai', 'Maharashtra'],
  ['Bengaluru', 'Karnataka'],
  ['Hyderabad', 'Telangana'],
  ['Chennai', 'Tamil Nadu'],
  ['Delhi', 'Delhi'],
  ['Jaipur', 'Rajasthan'],
  ['Kochi', 'Kerala'],
];
const STATUSES = ['new', 'follow_up', 'interested', 'future', 'contacted', 'sale'];
const SOURCES = ['meta', 'google', 'whatsapp', 'website', 'manual'];
const INTEREST = ['Ortho mattress', 'Memory foam pillow', 'Hybrid mattress', 'Bed frame', ''];
const DAY = 86_400_000;
const nameOf = (i) => `${FIRST[i % FIRST.length]} ${LAST[(i * 7) % LAST.length]}`;
const phoneOf = (i) => `+9198${String(70_000_000 + i).padStart(8, '0')}`;
const BATCH = 5000;

for (let offset = 0; offset < LEADS; offset += BATCH) {
  const size = Math.min(BATCH, LEADS - offset);
  const range = Array.from({ length: size }, (_, n) => offset + n);
  await Lead.collection.insertMany(
    range.map((i) => {
      const brand = BRANDS[(i + 4) % 5];
      const at = new Date(Date.now() - ((i * 13) % 200) * DAY - (i % 24) * 3_600_000);
      const status = STATUSES[i % STATUSES.length];
      const owner = brand === 'serta' ? execs[2] : brand === 'durfi' ? execs[i % 2] : null;
      return {
        name: nameOf(i),
        nameKeys: nameKeysFor(nameOf(i)),
        ...phoneFields(phoneOf(i)),
        brand,
        city: PLACES[(i * 3) % PLACES.length][0],
        interest: INTEREST[i % INTEREST.length],
        source: SOURCES[i % SOURCES.length],
        leadType: 'retail',
        campaign: { name: ['Diwali sale', 'Search brand', 'Ortho launch'][i % 3] },
        status,
        isOpen: status !== 'sale',
        receivedAt: at,
        lastEnquiryAt: at,
        lastActivityAt: at,
        assignedTo: owner?._id ?? null,
        team: owner?.team ?? null,
        region: region._id,
        createdAt: at,
        updatedAt: at,
      };
    }),
  );
  const buyers = range.filter((i) => i % 5 === 1);
  const customers = await Customer.collection.insertMany(
    buyers.map((i) => ({
      code: `C${1000 + i}`,
      name: nameOf(i),
      nameKeys: nameKeysFor(nameOf(i)),
      ...phoneFields(phoneOf(i)),
      brands: [BRANDS[(i + 4) % 5]],
      city: PLACES[(i * 3) % PLACES.length][0],
      state: PLACES[(i * 3) % PLACES.length][1],
      createdAt: new Date(Date.now() - 150 * DAY),
      updatedAt: new Date(Date.now() - 150 * DAY),
    })),
  );
  await Order.collection.insertMany(
    buyers.map((i, n) => {
      const placedAt = new Date(Date.now() - (i % 180) * DAY);
      return {
        store: 'sandbox.myshopify.com',
        brand: BRANDS[(i + 4) % 5],
        shopifyId: String(i),
        number: `#${1000 + i}`,
        customer: customers.insertedIds[n],
        placedAt,
        placedDay: placedAt.toISOString().slice(0, 10),
        shopifyUpdatedAt: placedAt,
        total: 6000 + ((i * 97) % 50_000),
        cancelledAt: null,
        items: [{ lineId: String(i), skuKey: 't:x', title: 'Ortho Plus', quantity: 1 }],
        createdAt: placedAt,
        updatedAt: placedAt,
      };
    }),
  );
  const chatting = range.filter((i) => i % 4 === 0);
  await WhatsAppConversation.collection.insertMany(
    chatting.map((i) => {
      const at = new Date(Date.now() - (i % 20) * DAY);
      return {
        phoneNumberId: NUMBER[BRANDS[(i + 4) % 5]],
        brand: BRANDS[(i + 4) % 5],
        ...phoneFields(phoneOf(i)),
        name: nameOf(i),
        lastInboundAt: at,
        lastMessageAt: at,
        lastMessage: { text: 'Is this available?', direction: 'in' },
        unread: 0,
        createdAt: at,
        updatedAt: at,
      };
    }),
  );
}
await audienceSync.rebuildAll();
// Consent as if recorded earlier, by the tens digit: six in ten opted in, one opted out, one
// do-not-contact, the rest never asked. (The last digit goes with the brand.)
const at = new Date(Date.now() - 20 * DAY);
const consent = (status, source, evidence) => ({
  $set: { consent: { status, source, purpose: 'Offers on WhatsApp', evidence, at } },
});
const digit = (pattern) => ({ phoneMasked: { $regex: pattern } });
await AudienceContact.updateMany(
  digit(/[0-5]\d$/),
  consent('opted_in', 'website_form', 'Ticked the WhatsApp box on the enquiry form'),
);
await AudienceContact.updateMany(digit(/6\d$/), consent('opted_out', 'customer_request', 'Asked on a call'));
await AudienceContact.updateMany(digit(/7\d$/), {
  $set: { suppression: { active: true, reason: 'customer_request', note: 'Asked not to be messaged', at } },
});
for (const brand of BRANDS) await syncBrandTemplates(brand);

// ---- Campaigns in every state, built through the API like a person would ----

const base = `http://127.0.0.1:${PORT}/api/v1`;
async function signIn(email) {
  const res = await realFetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const token = (await res.json()).data?.accessToken;
  if (!token) throw new Error(`Sandbox sign-in failed for ${email}`);
  return async (method, route, body, headers = { 'Content-Type': 'application/json' }) => {
    const call = await realFetch(`${base}${route}`, {
      method,
      headers: { ...headers, Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
    const data = await call.json().catch(() => ({}));
    if (!call.ok) throw new Error(`${method} ${route}: ${call.status} ${JSON.stringify(data)}`);
    return data.data;
  };
}
const as = {
  admin: await signIn('admin@demo.test'),
  maya: await signIn('maya@demo.test'),
  arjun: await signIn('arjun@demo.test'),
  neha: await signIn('neha@demo.test'),
  ravi: await signIn('ravi@demo.test'),
};

/** A made-up picture for template headers: a soft diagonal gradient. */
function picture(width, height, from, to) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
    return out;
  };
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const t = (x / width + y / height) / 2;
      for (let c = 0; c < 3; c += 1) {
        rows[y * (width * 3 + 1) + 1 + x * 3 + c] = Math.round(from[c] + (to[c] - from[c]) * t);
      }
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

await as.admin('PATCH', '/whatsapp/campaigns/settings', {
  rates: {
    MARKETING: { inr: 1, note: 'Made-up sandbox rate, not a Meta price' },
    UTILITY: { inr: 0.2, note: 'Made-up sandbox rate, not a Meta price' },
  },
  messagesPerSecond: 40,
  batchSize: 25,
});
const { item: banner } = await as.maya(
  'POST',
  '/whatsapp/campaigns/media?brand=durfi',
  picture(800, 418, [246, 178, 107], [124, 77, 140]),
  { 'Content-Type': 'image/png', 'X-Filename': 'festive-sale.png' },
);

const rule = (field, operator, value) => ({ type: 'rule', field, operator, value });
const segment = async (who, brand, name, description, ...children) =>
  (
    await who('POST', '/whatsapp/audience/segments', {
      brand,
      name,
      description,
      type: 'dynamic',
      conditions: { type: 'group', op: 'and', children },
    })
  ).segment.id;
const pune = await segment(
  as.maya,
  'durfi',
  'Pune enquiries',
  'Everyone who asked about a mattress in Pune',
  rule('city', 'equals', 'Pune'),
);
const mumbai = await segment(
  as.maya,
  'durfi',
  'Mumbai enquiries',
  'Everyone in Mumbai',
  rule('city', 'equals', 'Mumbai'),
);
const interested = await segment(
  as.maya,
  'durfi',
  'Interested, not bought',
  'Interested leads',
  rule('leadStatus', 'in', ['interested', 'follow_up']),
);
const south = await segment(
  as.ravi,
  'serta',
  'South cities',
  'Bengaluru, Chennai, Hyderabad, Kochi',
  rule('city', 'in', ['Bengaluru', 'Chennai', 'Hyderabad', 'Kochi']),
);

// A file from a fair, with a gift code kept for personalising.
const { import: fair } = await as.maya('POST', '/whatsapp/audience/imports', {
  brand: 'durfi',
  fileName: 'home-expo-visitors.csv',
  totalRows: 40,
  fields: ['phone', 'name', 'city'],
  columns: ['Gift code'],
});
await as.maya('POST', `/whatsapp/audience/imports/${fair.id}/rows`, {
  rows: Array.from({ length: 40 }, (_, i) => ({
    rowNumber: i + 2,
    phone: phoneOf(5 * (i % 300)),
    name: nameOf(5 * i),
    city: 'Pune',
    columns: { 'Gift code': `EXPO-${100 + i}` },
  })),
});
await as.maya('POST', `/whatsapp/audience/imports/${fair.id}/commit`);

async function build(
  who,
  { name, brand = 'durfi', purpose, template, selection, mappings, media, description },
) {
  const { campaign } = await who('POST', '/whatsapp/campaigns', { name, brand, purpose, description });
  const { templates } = await who('GET', `/whatsapp/campaigns/templates?brand=${brand}&purpose=${purpose}`);
  await who('PATCH', `/whatsapp/campaigns/${campaign.id}`, {
    templateId: templates.find((item) => item.name === `${brand}_${template}`).id,
    ...(media && { headerMedia: { mediaId: media } }),
    selection,
    step: 4,
  });
  await who('PATCH', `/whatsapp/campaigns/${campaign.id}`, { mappings, step: 5 });
  return campaign.id;
}
const submit = (who, id) => who('POST', `/whatsapp/campaigns/${id}/submit`);
const approve = (id, note) =>
  as.arjun('POST', `/whatsapp/campaigns/${id}/approval`, { decision: 'approve', note });
async function launch(id, extra = {}) {
  const { campaign } = await as.neha('GET', `/whatsapp/campaigns/${id}`);
  await as.neha('POST', `/whatsapp/campaigns/${id}/launch`, {
    confirm: true,
    expectedRecipients: campaign.audience.recipients,
    ...extra,
  });
}

const FESTIVE = [
  { part: 'body', key: '1', source: 'first_name', fallback: 'there' },
  { part: 'body', key: '2', source: 'static', value: '25%' },
  { part: 'button-0', key: '1', source: 'static', value: 'newyear' },
];
const ARRIVALS = [
  { part: 'body', key: '1', source: 'first_name', fallback: 'there' },
  { part: 'body', key: '2', source: 'column', column: 'Gift code', fallback: 'SLEEP10' },
];
const VISIT = [
  { part: 'body', key: '1', source: 'first_name', fallback: 'there' },
  { part: 'body', key: '2', source: 'product', fallback: 'your mattress' },
];

// 1. Finished: a festive offer to Pune, with a picture.
const done = await build(as.maya, {
  name: 'New year sleep sale',
  purpose: 'marketing',
  template: 'festive_offer',
  media: banner.id,
  selection: { segmentIds: [pune] },
  mappings: FESTIVE,
  description: 'Everyone in Pune who agreed to offers.',
});
await submit(as.maya, done);
await approve(done, 'Looks good.');
await launch(done);

// 2. Paused at its budget.
const capped = await build(as.maya, {
  name: 'Mumbai pillow launch',
  purpose: 'marketing',
  template: 'festive_offer',
  media: banner.id,
  selection: { segmentIds: [mumbai] },
  mappings: FESTIVE,
});
await submit(as.maya, capped);
await approve(capped);
await launch(capped, { budgetCap: 5 });

// 3. Scheduled for tomorrow 11:00 IST.
const tomorrow = new Date(Date.now() + DAY + 5.5 * 3_600_000).toISOString().slice(0, 10);
const later = await build(as.maya, {
  name: 'Store visit reminders',
  purpose: 'utility',
  template: 'store_visit_reminder',
  selection: { segmentIds: [interested] },
  mappings: VISIT,
});
await submit(as.maya, later);
await approve(later);
await launch(later, { schedule: { mode: 'later', at: `${tomorrow}T11:00`, timezone: 'Asia/Kolkata' } });

// 4. Waiting for approval, and 5. an approved one waiting to launch.
const pending = await build(as.maya, {
  name: 'Home expo thank-you',
  purpose: 'marketing',
  template: 'new_arrivals',
  selection: { importIds: [fair.id] },
  mappings: ARRIVALS,
});
await submit(as.maya, pending);
const ready = await build(as.maya, {
  name: 'Bengaluru catalogue',
  purpose: 'marketing',
  template: 'festive_offer',
  media: banner.id,
  selection: { leadFilters: { city: 'Bengaluru' } },
  mappings: FESTIVE,
});
await submit(as.maya, ready);
await approve(ready);

// 6. A draft just begun, 7. Serta's own campaign (Ravi sees only Serta).
await as.maya('POST', '/whatsapp/campaigns', {
  name: 'Republic day offer',
  brand: 'durfi',
  purpose: 'marketing',
});
const serta = await build(as.ravi, {
  name: 'Serta new arrivals, south',
  brand: 'serta',
  purpose: 'marketing',
  template: 'new_arrivals',
  selection: { segmentIds: [south] },
  mappings: [ARRIVALS[0], { part: 'body', key: '2', source: 'static', value: 'SLEEP10' }],
});
await submit(as.ravi, serta);
await approve(serta);
await launch(serta);

// ---- Consent collection (docs/whatsapp-audience.md, "Collecting consent") ----
// Wording for Durfi and Serta, an opt-out file applied, and an opt-in file waiting for Arjun.
for (const [brand, label] of [
  ['durfi', 'Durfi'],
  ['serta', 'Serta'],
]) {
  await as.arjun('POST', '/whatsapp/audience/consent/wordings', {
    brand,
    channel: 'whatsapp_button',
    text: `Would you like ${label} offers, new arrivals and sale alerts on WhatsApp? You can reply STOP at any time to opt out.`,
    yesLabel: 'Yes, send offers',
    noLabel: 'No thanks',
  });
}
await as.arjun('POST', '/whatsapp/audience/consent/wordings', {
  brand: 'durfi',
  channel: 'website_form',
  text: 'Yes, send me Durfi offers and news on WhatsApp. I can reply STOP at any time to opt out.',
});
const consentFile = async (kind, origin, rows) => {
  const { import: file } = await as.maya('POST', '/whatsapp/audience/consent/imports', {
    kind,
    brand: 'durfi',
    origin,
    fileName: `${origin.toLowerCase().replace(/\W+/g, '-')}-${kind}.csv`,
    totalRows: rows.length,
  });
  await as.maya('POST', `/whatsapp/audience/consent/imports/${file.id}/rows`, {
    rows: rows.map((row, i) => ({ rowNumber: i + 2, ...row })),
  });
  await as.maya('POST', `/whatsapp/audience/consent/imports/${file.id}/submit`);
};
const fileDay = new Date(Date.now() - 12 * DAY).toISOString().slice(0, 10);
await consentFile('opt_out', 'ConvertWay', [
  { phone: '+919900000101', at: fileDay, note: 'Unsubscribed in ConvertWay' },
  { phone: '+919900000102', at: fileDay },
  { phone: 'not a number' },
]);
const agreed = 'Yes, send me offers and order updates from Durfi on WhatsApp. Reply STOP anytime.';
await consentFile('opt_in', 'Shopify checkout', [
  ...Array.from({ length: 6 }, (_, i) => ({
    phone: `+9199000002${String(i).padStart(2, '0')}`,
    at: fileDay,
    method: 'checkout_checkbox',
    wording: agreed,
    preTicked: 'no',
    reference: `SBX-${1001 + i}`,
  })),
  { phone: '+919900000210', at: fileDay, method: 'checkout_checkbox', wording: agreed, preTicked: 'yes' },
  { phone: '+919900000211', method: 'purchase', wording: 'Thanks for your order', preTicked: 'no' },
  { phone: '+919900000101', at: fileDay, method: 'checkout_checkbox', wording: agreed, preTicked: 'no' },
]);

await runCampaignEngineOnce({ sliceMs: 60_000 });
await recountAllSegments();
startInboundLeadWorker();
startTemplateSync();
audienceSync.startAudienceSync({ recount: recountAllSegments, cleanUp: cleanUpImports });
startConsentPrompts();
startCampaignEngine();

console.log(`
WhatsApp marketing sandbox ready (campaigns: ${MODE}, fake Meta, in-memory database, ${LEADS} leads).
  API      http://localhost:${PORT}/api/v1
  Frontend cd frontend && API_PROXY_TARGET=http://localhost:${PORT} npx vite --port ${PORT - 1} --strictPort
Sign in with the password in this script (PASSWORD) as:
  admin@demo.test  (Super Admin)      dev@demo.test    (Developer)
  maya@demo.test   (builds, consent files) arjun@demo.test  (approves, templates, consent wording and approvals)
  neha@demo.test   (launches)         ravi@demo.test   (Serta only)
  kiran@demo.test  (sales exec: no marketing pages)
Stop with Ctrl+C. Everything is forgotten when it stops.
`);

const stop = async () => {
  await mongod.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
