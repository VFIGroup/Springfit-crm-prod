/**
 * A throwaway API for trying WhatsApp → Audience in the browser: an in-memory MongoDB filled with
 * made-up leads, customers, orders and chats. It never reads .env and never connects to a real
 * database (NODE_ENV=test, MONGODB_URI is overwritten). Nothing is sent anywhere.
 *
 *   node scripts/audience-sandbox.js            API on http://localhost:5070
 *   cd ../frontend && API_PROXY_TARGET=http://localhost:5070 npx vite --port 5190
 *
 * Sign in as owner@demo.test, admin@demo.test, marketing@demo.test or exec@demo.test, password
 * Password123. Everything is gone when the script stops.
 */
import { MongoMemoryServer } from 'mongodb-memory-server';

const PORT = Number(process.env.SANDBOX_PORT ?? 5070);
const LEADS = Number(process.argv[2] ?? 3000);
const PASSWORD = 'Password123';
const mongod = await MongoMemoryServer.create();
// Replace the environment entirely: nothing from a real setup can leak in.
for (const key of Object.keys(process.env)) {
  if (
    /^(MONGO|META|GOOGLE|SHOPIFY|WHATSAPP|SMTP|AWS|S3|ANTHROPIC|OPENAI|KALEYRA|MYOPERATOR|LEAD_DATA)/.test(
      key,
    )
  )
    delete process.env[key];
}
Object.assign(process.env, {
  NODE_ENV: 'test',
  MONGODB_URI: mongod.getUri(),
  PORT: String(PORT),
  CLIENT_URL: 'http://localhost:5190',
  JWT_ACCESS_SECRET: 'sandbox-only-secret-that-is-long-enough-1234567890',
  LEAD_DATA_KEY: Buffer.alloc(32, 5).toString('base64'),
  BCRYPT_SALT_ROUNDS: '4',
  LOG_LEVEL: 'warn',
});

const { connectDatabase } = await import('#config/database.js');
const { createApp } = await import('../src/app.js');
const { ensureDefaultRoles } = await import('#modules/role/role.service.js');
const { getIvrDesk } = await import('#modules/ivr/ivr-desk.js');
const { refreshFreshStart } = await import('#modules/lead/fresh-start.js');
const { Role } = await import('#modules/role/role.model.js');
const { User } = await import('#modules/user/user.model.js');
const { Team } = await import('#modules/org/team.model.js');
const { Lead } = await import('#modules/lead/lead.model.js');
const { Customer } = await import('#modules/customer/customer.model.js');
const { Order } = await import('#modules/customer/order.model.js');
const { WhatsAppConversation } = await import('#modules/whatsapp/whatsapp.model.js');
const { AudienceContact } = await import('#modules/audience/audience.model.js');
const sync = await import('#modules/audience/audience.sync.js');
const { recountAllSegments } = await import('#modules/audience/segment.service.js');
const { phoneFields, nameKeysFor } = await import('#utils/contact.js');

await connectDatabase(mongod.getUri());
await ensureDefaultRoles();
await getIvrDesk();
await refreshFreshStart();

let seed = 7;
const random = () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed / 2 ** 31;
};
const pick = (list) => list[Math.floor(random() * list.length)];
const DAY = 86_400_000;
const now = Date.now();
const BRANDS = ['springfit', 'serta', 'simmons', 'amore', 'durfi'];
const FIRST = [
  'Aarav',
  'Diya',
  'Kabir',
  'Meera',
  'Rohan',
  'Ananya',
  'Vikram',
  'Isha',
  'Arjun',
  'Kavya',
  'Neel',
  'Tara',
  'Dev',
  'Riya',
  'Sahil',
  'Pooja',
  'Kunal',
  'Nisha',
  'Aditya',
  'Sneha',
];
const LAST = [
  'Sharma',
  'Verma',
  'Iyer',
  'Nair',
  'Kapoor',
  'Mehta',
  'Reddy',
  'Gupta',
  'Das',
  'Joshi',
  'Bose',
  'Khan',
  'Singh',
  'Patel',
  'Rao',
];
const PLACES = [
  ['Delhi', 'Delhi'],
  ['Noida', 'Uttar Pradesh'],
  ['Gurugram', 'Haryana'],
  ['Mumbai', 'Maharashtra'],
  ['Pune', 'Maharashtra'],
  ['Bengaluru', 'Karnataka'],
  ['Chennai', 'Tamil Nadu'],
  ['Kochi', 'Kerala'],
  ['Jaipur', 'Rajasthan'],
  ['Lucknow', 'Uttar Pradesh'],
];
const STATUSES = ['new', 'follow_up', 'contacted', 'interested', 'future', 'sale', 'junk'];
const SOURCES = ['meta', 'google', 'website', 'whatsapp', 'manual'];
const INTEREST = ['Ortho mattress', 'Latex king size', 'Pillow', 'Spring queen', 'Memory foam', ''];
// Made-up mobiles in a test range: +91 90000 xxxxx.
const phoneOf = (n) => `+9190000${String(n).padStart(5, '0')}`;

// ---- people and teams
const roleId = async (slug) => (await Role.findOne({ slug }))._id;
const teams = await Team.insertMany(
  BRANDS.slice(0, 3).map((brand) => ({
    name: `${brand[0].toUpperCase()}${brand.slice(1)} sales`,
    brand,
    isActive: true,
  })),
).catch(() => []);
const execs = [];
for (let i = 0; i < 12; i += 1) {
  execs.push(
    await User.create({
      name: `${pick(FIRST)} ${pick(LAST)}`,
      email: `exec${i}@demo.test`,
      password: PASSWORD,
      role: await roleId('sales-exec'),
      team: teams[i % Math.max(1, teams.length)]?._id ?? null,
      isActive: true,
      tourDoneAt: new Date(),
    }),
  );
}
const ownerRole = await Role.findOne({ slug: 'super-admin' });
await User.create({
  name: 'Sandbox Owner',
  email: 'owner@demo.test',
  password: PASSWORD,
  role: ownerRole._id,
  isActive: true,
  tourDoneAt: new Date(),
});
await User.create({
  name: 'Asha Admin',
  email: 'admin@demo.test',
  password: PASSWORD,
  role: await roleId('admin'),
  isActive: true,
  tourDoneAt: new Date(),
});
await User.create({
  name: 'Mohan Marketing',
  email: 'marketing@demo.test',
  password: PASSWORD,
  role: await roleId('marketing'),
  isActive: true,
  tourDoneAt: new Date(),
});
await User.create({
  name: 'Esha Exec',
  email: 'exec@demo.test',
  password: PASSWORD,
  role: await roleId('sales-exec'),
  team: teams[0]?._id ?? null,
  isActive: true,
  tourDoneAt: new Date(),
});

// ---- leads, customers, orders, chats
const leads = [];
for (let i = 0; i < LEADS; i += 1) {
  const person = i % 11 === 0 && i > 0 ? i - 1 : i;
  const status = pick(STATUSES);
  const receivedAt = new Date(now - Math.floor(random() ** 1.6 * 240) * DAY - Math.floor(random() * DAY));
  const name = `${FIRST[person % FIRST.length]} ${LAST[Math.floor(person / FIRST.length) % LAST.length]}`;
  const [city, state] = PLACES[Math.floor(random() * PLACES.length)];
  const owner = random() < 0.85 ? pick(execs) : null;
  leads.push({
    name,
    nameKeys: nameKeysFor(name),
    ...phoneFields(phoneOf(person)),
    brand: i % 11 === 0 && i > 0 ? BRANDS[(person + 1) % 5] : BRANDS[person % 5],
    source: pick(SOURCES),
    leadType: random() < 0.05 ? 'hotel' : 'retail',
    interest: pick(INTEREST),
    city,
    state,
    campaign: { name: pick(['Diwali sale', 'Monsoon offer', 'New year', 'Ortho launch', 'Search brand']) },
    receivedAt,
    lastEnquiryAt: receivedAt,
    status,
    isOpen: !['sale', 'junk'].includes(status),
    assignedTo: owner?._id ?? null,
    team: owner?.team ?? null,
    // Somewhere between the enquiry and now (calls, status changes).
    lastActivityAt: new Date(receivedAt.getTime() + Math.floor(random() * (now - receivedAt.getTime()))),
    sale:
      status === 'sale'
        ? {
            items: [{ name: 'Mattress', unitPrice: 25000 }],
            total: 18000 + Math.floor(random() * 40000),
            at: receivedAt,
          }
        : null,
    createdAt: receivedAt,
    updatedAt: receivedAt,
  });
}
await Lead.collection.insertMany(leads, { ordered: false }).catch(() => {});
const customerDocs = [];
for (let i = 0; i < LEADS / 5; i += 1) {
  const person = i * 5;
  const [city, state] = pick(PLACES);
  customerDocs.push({
    code: `C${1000 + i}`,
    name: `${FIRST[person % FIRST.length]} ${LAST[Math.floor(person / FIRST.length) % LAST.length]}`,
    nameKeys: nameKeysFor(
      `${FIRST[person % FIRST.length]} ${LAST[Math.floor(person / FIRST.length) % LAST.length]}`,
    ),
    ...phoneFields(phoneOf(person)),
    brands: [BRANDS[person % 5]],
    city,
    state,
    createdAt: new Date(now - 150 * DAY),
    updatedAt: new Date(now - 150 * DAY),
  });
}
const customerIds = Object.values((await Customer.collection.insertMany(customerDocs)).insertedIds);
const orders = customerIds.flatMap((customer, index) =>
  Array.from({ length: 1 + Math.floor(random() * 3) }, (_, n) => {
    const placedAt = new Date(now - Math.floor(random() * 200) * DAY - Math.floor(random() * DAY));
    return {
      store: 'sandbox.myshopify.com',
      brand: BRANDS[(index * 5) % 5],
      shopifyId: `${index}-${n}`,
      number: `#${1000 + index * 3 + n}`,
      customer,
      placedAt,
      placedDay: placedAt.toISOString().slice(0, 10),
      shopifyUpdatedAt: placedAt,
      total: 6000 + Math.floor(random() * 55000),
      cancelledAt: null,
      items: [
        {
          lineId: `${index}-${n}`,
          skuKey: 't:x',
          title: pick(['Ortho Plus', 'Cloud Pillow', 'Latex Luxe', 'Spring Classic']),
          quantity: 1,
        },
      ],
      createdAt: placedAt,
      updatedAt: placedAt,
    };
  }),
);
await Order.collection.insertMany(orders);
const chats = Array.from({ length: Math.round(LEADS * 0.2) }, () => {
  const person = Math.floor(random() * LEADS);
  const at = new Date(now - Math.floor(random() * 60) * DAY - Math.floor(random() * DAY));
  return {
    phoneNumberId: 'sandbox',
    brand: BRANDS[person % 5],
    ...phoneFields(phoneOf(person)),
    lastMessageAt: at,
    lastInboundAt: random() < 0.7 ? at : null,
    createdAt: at,
    updatedAt: at,
  };
});
await WhatsAppConversation.collection.insertMany(chats, { ordered: false }).catch(() => {});
// A few landlines (can't get WhatsApp).
await Lead.collection.insertMany(
  Array.from({ length: 20 }, (_, i) => ({
    name: `Office ${i}`,
    nameKeys: nameKeysFor(`Office ${i}`),
    ...phoneFields(`+911123${String(450000 + i)}`),
    brand: 'springfit',
    source: 'manual',
    city: 'Delhi',
    status: 'new',
    isOpen: true,
    receivedAt: new Date(now - i * DAY - 3_600_000),
    lastEnquiryAt: new Date(now - i * DAY - 3_600_000),
    createdAt: new Date(now - i * DAY - 3_600_000),
    updatedAt: new Date(now - i * DAY - 3_600_000),
  })),
);

await sync.rebuildAll();
// Consent as if recorded earlier: ~35% opted in, a few opted out or on the do-not-contact list.
const at = new Date(now - 20 * DAY);
const consent = (status, extra = {}) => ({
  $set: {
    'consent.status': status,
    'consent.source': 'website_form',
    'consent.purpose': 'Offers on WhatsApp',
    'consent.evidence': 'Ticked the WhatsApp box on the enquiry form',
    'consent.at': at,
    ...extra,
  },
});
const ids = (await AudienceContact.find().select('_id').lean()).map((doc) => doc._id);
await AudienceContact.updateMany({ _id: { $in: ids.filter((_, i) => i % 20 < 7) } }, consent('opted_in'));
await AudienceContact.updateMany(
  { _id: { $in: ids.filter((_, i) => i % 50 === 13) } },
  consent('opted_out', { 'consent.optedOutAt': at, 'consent.source': 'customer_request' }),
);
await AudienceContact.updateMany(
  { _id: { $in: ids.filter((_, i) => i % 97 === 5) } },
  {
    $set: {
      suppression: {
        active: true,
        reason: 'customer_request',
        note: 'Asked on a call not to be messaged',
        at,
      },
    },
  },
);
await recountAllSegments();

const app = createApp();
app.listen(PORT, () => {
  console.log(`Audience sandbox API on http://localhost:${PORT} (in-memory, synthetic data)`);
  console.log(`  ${LEADS} leads → ${ids.length} audience contacts`);
  console.log(
    `  Sign in: owner@demo.test / admin@demo.test / marketing@demo.test / exec@demo.test, ${PASSWORD}`,
  );
});
sync.startAudienceSync({ recount: recountAllSegments });
const stop = async () => {
  sync.stopAudienceSync();
  await mongod.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
