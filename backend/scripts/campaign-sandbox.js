/**
 * A throwaway sandbox for WhatsApp → Campaigns (docs/whatsapp-campaigns.md → "Sandbox"): an
 * in-memory MongoDB with made-up people, leads and campaigns, and a fake Meta. Nothing leaves this
 * machine: every outgoing request to a host other than this computer is refused, and the Graph API
 * is answered here (with delivery webhooks posted back to the sandbox itself).
 *
 *   node scripts/campaign-sandbox.js                 # API on :5291
 *   API_PROXY_TARGET=http://localhost:5291 npx vite --port 5290 --strictPort   # in frontend/
 *
 * Never point it at a real database: it starts its own and refuses to run with a backend/.env
 * present (that file could hold real credentials). Every id, number, name and secret is made up.
 */
import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MongoMemoryServer } from 'mongodb-memory-server';

const PORT = Number(process.env.SANDBOX_PORT ?? 5291);
const MODE = process.env.SANDBOX_CAMPAIGNS_MODE ?? 'live'; // live against the fake Meta, or dry_run / off

if (existsSync(fileURLToPath(new URL('../.env', import.meta.url)))) {
  console.error('backend/.env exists here. The sandbox refuses to run next to real settings.');
  process.exit(1);
}

const APP_SECRET = 'sandbox-app-secret-not-real';
const SPRINGFIT = '1110001110001';
const DURFI = '2220002220002';
const SERTA = '4440004440004';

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
  WHATSAPP_BRAND_TOKENS: 'durfi=sandbox-durfi-token-0000,serta=sandbox-serta-token-0000',
  WHATSAPP_BRAND_APP_SECRETS: `durfi=${APP_SECRET},serta=${APP_SECRET}`,
  WHATSAPP_SENDING_MODES: 'durfi=independent,serta=independent',
  WHATSAPP_OUTBOUND_NUMBERS: `durfi=${DURFI},serta=${SERTA}`,
  WHATSAPP_MESSAGING_ACCOUNTS: 'durfi=7770007770007,serta=7770007770008',
  WHATSAPP_CAMPAIGNS_MODE: MODE,
  WHATSAPP_CAMPAIGNS_ALLOW_MOCK_SOURCES: 'true',
});

// ---- The network guard and fake Meta ----

const realFetch = globalThis.fetch;
const local = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let counter = 0;
const pick = (n) => (counter * 2654435761) % n; // deterministic spread, no Math.random needed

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
  if (roll < 6) {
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
  if (roll < 58)
    setTimeout(
      () => postWebhook(number, [{ ...base, status: 'read', timestamp: at(), pricing }]),
      4000 + roll * 80,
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
      const category =
        body.template?.name?.includes('follow_up') || body.template?.name?.includes('reminder')
          ? 'utility'
          : 'marketing';
      simulateStatuses(id, wamid, body.to, body.biz_opaque_callback_data, category);
    }
    return json(200, {
      messaging_product: 'whatsapp',
      contacts: [{ wa_id: body?.to }],
      messages: [{ id: wamid }],
    });
  }
  if (edge === 'message_templates') return json(200, { data: [] });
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
const { WhatsAppConversation } = await import('#modules/whatsapp/whatsapp.model.js');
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
const app = createApp();
await new Promise((resolve) => app.listen(PORT, resolve));

// ---- Made-up data ----

const PASSWORD = 'Sandbox-Pass-2026';
const region = await Region.create({ name: 'West (sandbox)' });
const durfiTeam = await Team.create({ name: 'Durfi Sales', region: region._id, brand: 'durfi' });
const sertaTeam = await Team.create({ name: 'Serta Sales', region: region._id, brand: 'serta' });

async function role(slug, name, permissions, scope = 'all') {
  return Role.create({ slug, name, description: 'Sandbox role', scope, permissions });
}
await role('sbx-builder', 'Campaign builder', [
  'lead.view',
  'lead.assign',
  'campaign.view',
  'campaign.create',
]);
await role('sbx-approver', 'Campaign approver', ['lead.view', 'campaign.view', 'campaign.approve']);
await role('sbx-launcher', 'Campaign launcher', [
  'lead.view',
  'campaign.view',
  'campaign.launch',
  'campaign.cancel',
]);
await role('sbx-serta', 'Serta campaign builder', ['lead.view', 'campaign.view', 'campaign.create'], 'team');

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
const admin = await person('Sandbox Admin', 'admin@demo.test', 'super-admin', null);
const builder = await person('Maya Builder', 'maya@demo.test', 'sbx-builder');
await person('Arjun Approver', 'arjun@demo.test', 'sbx-approver');
await person('Neha Launcher', 'neha@demo.test', 'sbx-launcher');
await person('Ravi Serta', 'ravi@demo.test', 'sbx-serta', sertaTeam);
const execs = [
  await person('Kiran Exec', 'kiran@demo.test', 'sales-exec'),
  await person('Pooja Exec', 'pooja@demo.test', 'sales-exec'),
  await person('Sameer Exec', 'sameer@demo.test', 'sales-exec', sertaTeam),
];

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
  'Kavya',
  'Aditya',
  'Nisha',
  'Manish',
];
const LAST = [
  'Verma',
  'Sharma',
  'Iyer',
  'Patel',
  'Reddy',
  'Nair',
  'Gupta',
  'Khan',
  'Joshi',
  'Das',
  'Menon',
  'Singh',
];
const CITIES = ['Pune', 'Mumbai', 'Bengaluru', 'Hyderabad', 'Chennai', 'Delhi', 'Jaipur', 'Kochi'];
const STATUSES = ['new', 'follow_up', 'interested', 'future'];
const SOURCES = ['meta', 'google', 'whatsapp', 'website', 'ivr'];
const PRODUCTS = ['Ortho mattress', 'Memory foam pillow', 'Hybrid mattress', 'Bed frame', ''];

let phone = 0;
async function seedLeads(brand, count, number, team) {
  const docs = [];
  const chats = [];
  for (let i = 0; i < count; i += 1) {
    const name = i % 37 === 5 ? '' : `${FIRST[i % FIRST.length]} ${LAST[(i * 7) % LAST.length]}`;
    const e164 = `+9198${String(70000000 + (phone += 1)).padStart(8, '0')}`;
    const fields = phoneFields(e164);
    const received = new Date(Date.now() - (i % 60) * 86_400_000);
    const exec = team === sertaTeam ? execs[2] : execs[i % 2];
    docs.push({
      name: name || 'Unknown',
      nameKeys: nameKeysFor(name || 'Unknown'),
      ...fields,
      brand,
      city: CITIES[i % CITIES.length],
      interest: PRODUCTS[i % PRODUCTS.length],
      source: SOURCES[i % SOURCES.length],
      status: STATUSES[i % STATUSES.length],
      receivedAt: received,
      lastEnquiryAt: received,
      assignedTo: exec._id,
      team: team._id,
      region: region._id,
    });
  }
  const leads = await Lead.insertMany(docs);
  leads.forEach((lead, i) => {
    // About three in four have chatted with the brand (the stand-in's consent rule).
    if (i % 4 !== 3) {
      chats.push({
        phoneNumberId: number,
        brand,
        phoneEnc: lead.phoneEnc,
        phoneHash: lead.phoneHash,
        lead: lead._id,
        lastInboundAt: new Date(Date.now() - (i % 20) * 86_400_000),
        lastMessageAt: new Date(Date.now() - (i % 20) * 86_400_000),
      });
    }
  });
  await WhatsAppConversation.insertMany(chats);
  return leads;
}
const durfiLeads = await seedLeads('durfi', 420, DURFI, durfiTeam);
const sertaLeads = await seedLeads('serta', 160, SERTA, sertaTeam);

// ---- Campaigns in every state, built through the API like a person would ----

async function signIn(email) {
  const res = await realFetch(`http://127.0.0.1:${PORT}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const token = (await res.json()).data?.accessToken;
  if (!token) throw new Error(`Sandbox sign-in failed for ${email}`);
  return async (method, path, body) => {
    const call = await realFetch(`http://127.0.0.1:${PORT}/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await call.json().catch(() => ({}));
    if (!call.ok) throw new Error(`${method} ${path}: ${call.status} ${JSON.stringify(data)}`);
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

await as.admin('PATCH', '/whatsapp/campaigns/settings', {
  rates: {
    MARKETING: { inr: 1, note: 'Made-up sandbox rate, not a Meta price' },
    UTILITY: { inr: 0.2, note: 'Made-up sandbox rate, not a Meta price' },
  },
  messagesPerSecond: 40,
  batchSize: 25,
});

const MARKETING_MAP = [
  { part: 'body', key: '1', source: 'first_name', fallback: 'there' },
  { part: 'body', key: '2', source: 'static', value: '25%' },
  { part: 'button-0', key: '1', source: 'static', value: 'newyear' },
];
const UTILITY_MAP = [
  { part: 'body', key: '1', source: 'first_name', fallback: 'there' },
  { part: 'body', key: '2', source: 'product', fallback: 'your mattress' },
];

async function build(
  who,
  { name, brand = 'durfi', purpose, template, selection, mappings, media, description },
) {
  const { campaign } = await who('POST', '/whatsapp/campaigns', { name, brand, purpose, description });
  await who('PATCH', `/whatsapp/campaigns/${campaign.id}`, {
    templateId: template,
    ...(media && { headerMedia: { link: media } }),
    selection,
    step: 4,
  });
  await who('PATCH', `/whatsapp/campaigns/${campaign.id}`, { mappings, step: 5 });
  return campaign.id;
}
const ids = (leads) => leads.map((lead) => String(lead._id));

// 1. Finished: a festive offer to Durfi chats in Pune and Mumbai.
const done = await build(as.maya, {
  name: 'New year sleep sale',
  purpose: 'marketing',
  template: 'fx-durfi-1',
  media: 'https://demo.test/media/new-year.jpg',
  selection: { leadFilters: { city: 'Pune' } },
  mappings: MARKETING_MAP,
  description: 'Pune leads who chatted with us in the last two months.',
});
await as.maya('POST', `/whatsapp/campaigns/${done}/submit`);
await as.arjun('POST', `/whatsapp/campaigns/${done}/approval`, { decision: 'approve', note: 'Looks good.' });
const doneCampaign = (await as.neha('GET', `/whatsapp/campaigns/${done}`)).campaign;
await as.neha('POST', `/whatsapp/campaigns/${done}/launch`, {
  confirm: true,
  expectedRecipients: doneCampaign.audience.recipients,
});

// 2. Paused at its budget.
const capped = await build(as.maya, {
  name: 'Mumbai pillow launch',
  purpose: 'marketing',
  template: 'fx-durfi-1',
  media: 'https://demo.test/media/pillow.jpg',
  selection: { leadFilters: { city: 'Mumbai' } },
  mappings: MARKETING_MAP,
});
await as.maya('POST', `/whatsapp/campaigns/${capped}/submit`);
await as.arjun('POST', `/whatsapp/campaigns/${capped}/approval`, { decision: 'approve' });
const cappedCampaign = (await as.neha('GET', `/whatsapp/campaigns/${capped}`)).campaign;
await as.neha('POST', `/whatsapp/campaigns/${capped}/launch`, {
  confirm: true,
  expectedRecipients: cappedCampaign.audience.recipients,
  budgetCap: 20,
});

// 3. Scheduled for tomorrow 11:00 IST.
const tomorrow = new Date(Date.now() + 86_400_000 + 5.5 * 3_600_000).toISOString().slice(0, 10);
const later = await build(as.maya, {
  name: 'Store visit reminders',
  purpose: 'utility',
  template: 'fx-durfi-5',
  selection: { leadFilters: { status: ['interested'] } },
  mappings: UTILITY_MAP,
});
await as.maya('POST', `/whatsapp/campaigns/${later}/submit`);
await as.arjun('POST', `/whatsapp/campaigns/${later}/approval`, { decision: 'approve' });
const laterCampaign = (await as.neha('GET', `/whatsapp/campaigns/${later}`)).campaign;
await as.neha('POST', `/whatsapp/campaigns/${later}/launch`, {
  confirm: true,
  expectedRecipients: laterCampaign.audience.recipients,
  schedule: { mode: 'later', at: `${tomorrow}T11:00`, timezone: 'Asia/Kolkata' },
});

// 4. Waiting for approval, and 5. an approved one waiting to launch.
const pending = await build(as.maya, {
  name: 'Follow-up for interested leads',
  purpose: 'utility',
  template: 'fx-durfi-5',
  selection: { leadIds: ids(durfiLeads.slice(0, 40)) },
  mappings: UTILITY_MAP,
});
await as.maya('POST', `/whatsapp/campaigns/${pending}/submit`);
const ready = await build(as.maya, {
  name: 'Bengaluru catalogue',
  purpose: 'marketing',
  template: 'fx-durfi-1',
  media: 'https://demo.test/media/catalogue.jpg',
  selection: { leadFilters: { city: 'Bengaluru' } },
  mappings: MARKETING_MAP,
});
await as.maya('POST', `/whatsapp/campaigns/${ready}/submit`);
await as.arjun('POST', `/whatsapp/campaigns/${ready}/approval`, { decision: 'approve' });

// 6. A draft half way, 7. Serta's own campaign (Maya can see it; Ravi sees only Serta).
await as.maya('POST', '/whatsapp/campaigns', {
  name: 'Republic day offer',
  brand: 'durfi',
  purpose: 'marketing',
});
const serta = await build(as.ravi, {
  name: 'Serta hotel partners',
  brand: 'serta',
  purpose: 'utility',
  template: 'fx-serta-5',
  selection: { leadIds: ids(sertaLeads.slice(0, 60)) },
  mappings: UTILITY_MAP,
});
await as.ravi('POST', `/whatsapp/campaigns/${serta}/submit`);
await as.arjun('POST', `/whatsapp/campaigns/${serta}/approval`, { decision: 'approve' });
const sertaCampaign = (await as.neha('GET', `/whatsapp/campaigns/${serta}`)).campaign;
await as.neha('POST', `/whatsapp/campaigns/${serta}/launch`, {
  confirm: true,
  expectedRecipients: sertaCampaign.audience.recipients,
});

await runCampaignEngineOnce({ sliceMs: 60_000 });
startCampaignEngine();
void admin;
void builder;

console.log(`
WhatsApp campaigns sandbox ready (mode: ${MODE}, fake Meta, in-memory database).
  API      http://localhost:${PORT}/api/v1
  Frontend cd frontend && API_PROXY_TARGET=http://localhost:${PORT} npx vite --port ${PORT - 1} --strictPort
Sign in with password ${PASSWORD} as:
  admin@demo.test  (everything)       maya@demo.test   (builds campaigns)
  arjun@demo.test  (approves)         neha@demo.test   (launches, cancels)
  ravi@demo.test   (Serta team only)
Stop with Ctrl+C. Everything is forgotten when it stops.
`);

const stop = async () => {
  await mongod.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
