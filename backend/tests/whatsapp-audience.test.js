import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

const BASE = '/whatsapp/audience';

let server;
let Lead;
let Customer;
let Order;
let Conversation;
let Role;
let Contact;
let ConsentEvent;
let Snapshot;
let Recipient;
let AuditLog;
let sync;
let compiler;
let campaign;
let phoneFields;
let nameKeysFor;

let admin;
let superAdmin;
let marketing;
let salesExec;
let ownViewer;
let noManage;
let teamA;
let ownerA;

let counter = 0;
/** A made-up Indian mobile number, different every call. */
const nextPhone = () => `+91 98${String(++counter).padStart(8, '0')}`;

async function makeLead(options = {}) {
  const name = options.name ?? 'Demo Person';
  const phone = options.phone ?? nextPhone();
  const receivedAt = options.receivedAt ?? new Date();
  const status = options.status ?? 'new';
  return Lead.create({
    name,
    nameKeys: nameKeysFor(name),
    ...phoneFields(phone.replace(/\s/g, '')),
    brand: options.brand ?? 'springfit',
    source: options.source ?? 'meta',
    receivedAt,
    lastEnquiryAt: receivedAt,
    city: options.city ?? '',
    interest: options.interest ?? '',
    status,
    isOpen: !['sale', 'junk'].includes(status),
    campaign: options.campaign,
    sale: options.sale ?? null,
    assignedTo: options.assignedTo ?? null,
    team: options.team ?? null,
    region: options.region ?? null,
    lastActivityAt: options.lastActivityAt ?? null,
  });
}

async function makeCustomer({
  name = 'Store Buyer',
  phone = nextPhone(),
  brands = ['springfit'],
  state = 'Delhi',
  city = 'Delhi',
} = {}) {
  return Customer.create({
    code: `C${++counter}`,
    name,
    nameKeys: nameKeysFor(name),
    ...phoneFields(phone.replace(/\s/g, '')),
    brands,
    city,
    state,
  });
}

async function makeOrder(
  customer,
  {
    brand = 'springfit',
    total = 10000,
    placedAt = new Date(),
    title = 'Ortho Mattress',
    cancelled = false,
  } = {},
) {
  return Order.create({
    store: `${brand}.myshopify.com`,
    brand,
    shopifyId: String(++counter),
    number: `#${counter}`,
    customer: customer._id,
    placedAt,
    placedDay: placedAt.toISOString().slice(0, 10),
    shopifyUpdatedAt: placedAt,
    total,
    cancelledAt: cancelled ? new Date() : null,
    items: [{ lineId: String(counter), skuKey: `t:${title}`, title, quantity: 1, unitPrice: total }],
  });
}

const contactFor = async (lead) => Contact.findOne({ brand: lead.brand, phoneHash: lead.phoneHash }).lean();

const rule = (field, operator, value) => ({ type: 'rule', field, operator, value });
const group = (op, ...children) => ({ type: 'group', op, children });

async function makeRole(slug, permissions, scope = 'all') {
  await Role.create({ slug, name: slug, description: 'Test role', scope, permissions });
}

before(async () => {
  server = await startTestServer();
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ Customer } = await import('#modules/customer/customer.model.js'));
  ({ Order } = await import('#modules/customer/order.model.js'));
  ({ WhatsAppConversation: Conversation } = await import('#modules/whatsapp/whatsapp.model.js'));
  ({ Role } = server.models);
  ({ AuditLog } = server.models);
  const models = await import('#modules/audience/audience.model.js');
  Contact = models.AudienceContact;
  ConsentEvent = models.AudienceConsentEvent;
  Snapshot = models.AudienceSnapshot;
  Recipient = models.AudienceSnapshotRecipient;
  sync = await import('#modules/audience/audience.sync.js');
  compiler = await import('#modules/audience/segment.compiler.js');
  campaign = await import('#modules/audience/campaign-audience.service.js');
  ({ phoneFields, nameKeysFor } = await import('#utils/contact.js'));
  await Promise.all([
    Lead.init(),
    Customer.init(),
    Contact.init(),
    models.AudienceSegment.init(),
    models.AudienceTag.init(),
    models.AudienceImportRow.init(),
  ]);

  const north = await server.createRegion('North');
  teamA = await server.createTeam('Springfit Sales', north);

  await makeRole('audience-own', ['audience.view', 'lead.view'], 'own');
  await makeRole('audience-viewer', ['audience.view'], 'all');

  admin = await server.signedIn({ role: 'admin', name: 'Asha Admin' });
  superAdmin = await server.signedIn({ role: 'super-admin', name: 'Sup Admin' });
  marketing = await server.signedIn({ role: 'marketing', name: 'Mina Marketing' });
  salesExec = await server.signedIn({ role: 'sales-exec', team: teamA, name: 'Sam Sales' });
  ownerA = await server.signedIn({ role: 'audience-own', team: teamA, name: 'Ravi Owner' });
  ownViewer = ownerA;
  noManage = await server.signedIn({ role: 'audience-viewer', name: 'Vik Viewer' });
});

after(async () => {
  await server?.stop();
});

describe('Building the audience from the CRM', () => {
  it('makes one contact per brand and phone from leads, customers, orders and chats, never opted in', async () => {
    const phone = nextPhone();
    const older = await makeLead({
      phone,
      name: 'Priya Sharma',
      status: 'junk',
      receivedAt: new Date('2026-10-01'),
      city: 'Noida',
    });
    const newer = await makeLead({
      phone,
      name: 'Priya Sharma',
      city: 'New Delhi',
      interest: 'Ortho mattress',
      campaign: { name: 'Winter Sale' },
    });
    await makeLead({ phone, brand: 'serta', name: 'Priya S' });
    const customer = await makeCustomer({
      phone,
      name: 'Priya Sharma',
      brands: ['springfit'],
      state: 'Delhi',
    });
    await makeOrder(customer, { total: 25000, title: 'Ortho Plus' });
    await makeOrder(customer, { total: 5000, cancelled: true });
    await Conversation.create({
      phoneNumberId: '111',
      brand: 'springfit',
      ...phoneFields(phone.replace(/\s/g, '')),
      lastMessageAt: new Date(),
      lastInboundAt: new Date(),
    });
    await sync.syncPhones([newer.phoneHash]);

    const contacts = await Contact.find({ phoneHash: newer.phoneHash }).lean();
    assert.equal(contacts.length, 2, 'one contact for each brand');
    const contact = contacts.find((item) => item.brand === 'springfit');
    assert.equal(String(contact.lead), String(newer._id), 'the open lead is the one worked now');
    assert.equal(contact.leadCount, 2);
    assert.equal(contact.city, 'New Delhi');
    assert.equal(contact.state, 'Delhi', 'state comes from the customer record');
    assert.equal(contact.campaignKey, 'winter sale');
    assert.equal(contact.orderCount, 1, 'cancelled orders do not count');
    assert.equal(contact.totalSpent, 25000);
    assert.deepEqual(contact.purchasedProducts, ['ortho plus']);
    assert.equal(contact.waEngagement, 'inbound');
    assert.deepEqual([...contact.origins].sort(), ['customer', 'lead', 'whatsapp']);
    assert.equal(contact.consent.status, 'unknown', 'nobody is opted in automatically');
    assert.equal(contact.whatsappCapable, true);
    assert.equal(contact.phoneEnc, null, 'the number stays on the lead, not copied');
    assert.ok(contact.firstSeenAt <= older.receivedAt, 'first seen at the earliest enquiry');
    const serta = contacts.find((item) => item.brand === 'serta');
    assert.equal(serta.customer, null, 'a Springfit customer is not linked to the Serta contact');
  });

  it('keeps city and state from the same place', async () => {
    const phone = nextPhone();
    const lead = await makeLead({ phone, name: 'Moved Person', city: 'Noida' });
    await makeCustomer({ phone, name: 'Moved Person', city: 'Jaipur', state: 'Rajasthan' });
    await sync.syncPhones([lead.phoneHash]);
    const moved = await contactFor(lead);
    assert.equal(moved.city, 'Noida');
    assert.equal(moved.state, '', 'a state from another city is not borrowed');

    const other = nextPhone();
    const customerOnly = await makeCustomer({
      phone: other,
      name: 'Only Buyer',
      city: 'Pune',
      state: 'Maharashtra',
    });
    await sync.syncPhones([customerOnly.phoneHash]);
    const buyer = await Contact.findOne({ phoneHash: customerOnly.phoneHash }).lean();
    assert.equal(`${buyer.city}, ${buyer.state}`, 'Pune, Maharashtra');
  });

  it('marks landlines as not WhatsApp-capable', async () => {
    const lead = await makeLead({ phone: '+91 11 2345 6789', name: 'Office Line' });
    await sync.syncPhones([lead.phoneHash]);
    const contact = await contactFor(lead);
    assert.equal(contact.whatsappCapable, false);
  });

  it('catches up with lead changes and removes contacts whose lead is gone, keeping opt-outs', async () => {
    await sync.rebuildAll();
    const lead = await makeLead({ name: 'Changing Person' });
    const keep = await makeLead({ name: 'Opted Out Person' });
    await sync.catchUp();
    assert.equal((await contactFor(lead)).leadStatus, 'new');

    await Lead.updateOne({ _id: lead._id }, { $set: { status: 'contacted' } });
    await sync.catchUp();
    assert.equal((await contactFor(lead)).leadStatus, 'contacted');

    const kept = await contactFor(keep);
    await Contact.updateOne(
      { _id: kept._id },
      { $set: { 'consent.status': 'opted_out', 'consent.at': new Date() } },
    );
    await Lead.deleteMany({ _id: { $in: [lead._id, keep._id] } });
    await sync.rebuildAll();
    assert.equal(await contactFor(lead), null, 'no lead, no contact');
    const still = await contactFor(keep);
    assert.equal(still.consent.status, 'opted_out', 'the opt-out holds if they come back');

    // They enquire again: the same contact, still opted out.
    const back = await Lead.create({
      name: 'Opted Out Person',
      nameKeys: ['opted out person'],
      phoneEnc: keep.phoneEnc,
      phoneHash: keep.phoneHash,
      phoneMasked: keep.phoneMasked,
      brand: 'springfit',
      source: 'whatsapp',
      receivedAt: new Date(),
      lastEnquiryAt: new Date(),
    });
    await sync.catchUp();
    const again = await contactFor(back);
    assert.equal(String(again._id), String(still._id));
    assert.equal(again.consent.status, 'opted_out');
  });

  it('writes only contacts that changed, and still repairs one that is wrong', async () => {
    const lead = await makeLead({ name: 'Same As Before' });
    await sync.rebuildAll();
    const second = await sync.rebuildAll();
    assert.equal(second.written, 0, 'nothing changed: the daily rebuild only reads');
    await Contact.updateOne({ lead: lead._id }, { $set: { city: 'Wrong', orderCount: 9 } });
    assert.equal((await sync.rebuildAll()).written, 1);
    const repaired = await contactFor(lead);
    assert.notEqual(repaired.city, 'Wrong');
    assert.equal(repaired.orderCount, 0);
  });

  it('runs in one process at a time, and again once a dead one has let go', async () => {
    const { JobLease, withJobLease } = await import('#modules/system/job-lease.model.js');
    let release;
    let started;
    const isHeld = new Promise((resolve) => (started = resolve));
    const other = withJobLease('audience-sync', () => {
      started();
      return new Promise((resolve) => (release = resolve));
    });
    await isHeld;
    assert.equal(await sync.runAudienceJob(), null, 'another process is on it');
    release('done');
    assert.deepEqual(await other, { ran: true, result: 'done' });
    assert.ok(await sync.runAudienceJob(), 'free again');

    await JobLease.updateOne(
      { key: 'audience-sync' },
      { $set: { owner: 'dead worker', until: new Date(Date.now() - 1) } },
    );
    assert.ok(await sync.runAudienceJob(), 'an expired lease is taken over');

    const runs = await Promise.all(
      Array.from({ length: 8 }, () =>
        withJobLease('contended', () => new Promise((resolve) => setTimeout(resolve, 50))),
      ),
    );
    assert.equal(runs.filter((run) => run.ran).length, 1);
  });

  it('reads bulk updates with one shared timestamp without skipping any', async () => {
    const leads = await Promise.all(Array.from({ length: 5 }, (_, i) => makeLead({ name: `Bulk ${i}` })));
    await sync.catchUp();
    await Lead.updateMany({ _id: { $in: leads.map((lead) => lead._id) } }, { $set: { status: 'future' } });
    await sync.catchUp();
    const statuses = await Contact.find({ lead: { $in: leads.map((lead) => lead._id) } }).distinct(
      'leadStatus',
    );
    assert.deepEqual(statuses, ['future']);
  });
});

describe('Segment conditions', () => {
  it('refuses unknown fields, wrong operators, bad values and trees that are too big or too deep', () => {
    const bad = (tree, pattern) =>
      assert.throws(
        () => compiler.normalizeConditions(tree),
        (error) => error.code === 'SEGMENT_CONDITIONS_INVALID' && pattern.test(JSON.stringify(error.details)),
      );
    bad(group('and', rule('salary', 'equals', 'x')), /Pick a field/);
    bad(group('and', rule('city', 'gt', 'x')), /can’t use/);
    bad(group('and', rule('orderCount', 'gt', 'many')), /Type a number/);
    bad(group('and', rule('leadCreatedAt', 'after', '2026-02-30')), /Pick a date/);
    bad(group('and', rule('leadStatus', 'equals', 'won')), /choices/);
    bad(group('and', rule('totalSpent', 'between', [500, 100])), /must not be after/);
    bad(group('and', group('or', group('and', group('or', rule('city', 'equals', 'x'))))), /nested/);
    bad(group('and', ...Array.from({ length: 26 }, () => rule('city', 'equals', 'x'))), /at most 25/);
    bad(
      group(
        'and',
        rule(
          'city',
          'in',
          Array.from({ length: 101 }, (_, i) => `c${i}`),
        ),
      ),
      /at most 100/,
    );
    bad(group('xor', rule('city', 'equals', 'x')), /AND or OR/);
  });

  it('escapes text so a value can never become a pattern', () => {
    const tree = compiler.normalizeConditions(group('and', rule('city', 'contains', 'a.*(')));
    const filter = compiler.compileConditions(tree);
    assert.equal(filter.cityKey.$regex.source, 'a\\.\\*\\(');
  });

  it('AND, OR and nested groups match exactly the right contacts', async () => {
    const cities = ['Delhi', 'Noida', 'Pune', 'Mumbai'];
    const statuses = ['new', 'contacted', 'follow_up', 'future'];
    const people = [];
    for (let i = 0; i < 80; i += 1) {
      const lead = await makeLead({
        brand: 'amore',
        name: `Mix ${i}`,
        city: cities[i % 4],
        status: statuses[Math.floor(i / 4) % 4],
        source: i % 3 === 0 ? 'google' : 'meta',
        interest: i % 5 === 0 ? 'King size latex' : 'Queen spring',
      });
      people.push({
        lead,
        city: cities[i % 4],
        status: statuses[Math.floor(i / 4) % 4],
        source: i % 3 === 0 ? 'google' : 'meta',
        latex: i % 5 === 0,
      });
    }
    await sync.syncPhones(people.map((person) => person.lead.phoneHash));

    const cases = [
      [
        group('and', rule('city', 'equals', 'delhi'), rule('leadSource', 'equals', 'google')),
        (p) => p.city === 'Delhi' && p.source === 'google',
      ],
      [
        group('or', rule('city', 'in', ['pune', 'mumbai']), rule('interest', 'contains', 'latex')),
        (p) => ['Pune', 'Mumbai'].includes(p.city) || p.latex,
      ],
      [
        group(
          'and',
          rule('leadStatus', 'not_in', ['new']),
          group(
            'or',
            rule('city', 'equals', 'noida'),
            group('and', rule('leadSource', 'equals', 'google'), rule('interest', 'not_contains', 'latex')),
          ),
        ),
        (p) => p.status !== 'new' && (p.city === 'Noida' || (p.source === 'google' && !p.latex)),
      ],
      [group('and'), () => true],
    ];
    for (const [tree, expected] of cases) {
      const filter = {
        $and: [
          { brand: 'amore', name: /^Mix / },
          compiler.compileConditions(compiler.normalizeConditions(tree)),
        ],
      };
      const got = (await Contact.find(filter).select('name').lean()).map((c) => c.name).sort();
      const want = people
        .filter(expected)
        .map((p) => p.lead.name)
        .sort();
      assert.deepEqual(got, want, JSON.stringify(tree));
    }
  });

  it('dates and days since last interaction', async () => {
    const recent = await makeLead({
      brand: 'durfi',
      name: 'Recent One',
      lastActivityAt: new Date(Date.now() - 2 * 86400000),
      receivedAt: new Date(Date.now() - 3 * 86400000),
    });
    const old = await makeLead({
      brand: 'durfi',
      name: 'Old One',
      lastActivityAt: new Date(Date.now() - 90 * 86400000),
      receivedAt: new Date(Date.now() - 100 * 86400000),
    });
    await sync.syncPhones([recent.phoneHash, old.phoneHash]);
    const names = async (tree) =>
      (
        await Contact.find({
          $and: [{ brand: 'durfi' }, compiler.compileConditions(compiler.normalizeConditions(tree))],
        }).lean()
      )
        .map((c) => c.name)
        .sort();
    assert.deepEqual(await names(group('and', rule('daysSinceInteraction', 'gt', 30))), ['Old One']);
    assert.deepEqual(await names(group('and', rule('daysSinceInteraction', 'lt', 30))), ['Recent One']);
    assert.deepEqual(await names(group('and', rule('leadCreatedAt', 'in_last_days', 7))), ['Recent One']);
    assert.deepEqual(await names(group('and', rule('leadCreatedAt', 'not_in_last_days', 30))), ['Old One']);
    assert.deepEqual(await names(group('and', rule('lastPurchaseAt', 'is_empty'))), [
      'Old One',
      'Recent One',
    ]);
  });
});

describe('Permissions', () => {
  it('Admin checks and stops campaigns by default, but neither builds nor launches them', async () => {
    const { DEFAULT_ROLES } = await import('#modules/role/role.defaults.js');
    const keys = DEFAULT_ROLES.find((role) => role.slug === 'admin').permissions;
    assert.deepEqual(keys.filter((key) => key.startsWith('campaign.')).sort(), [
      'campaign.approve',
      'campaign.cancel',
      'campaign.view',
    ]);
  });

  it('needs audience.view for everything, and its own permission for each change', async () => {
    assert.equal((await salesExec.api.get(`${BASE}/overview`)).status, 403);
    assert.equal((await marketing.api.get(`${BASE}/overview`)).status, 200, 'marketing can look');
    assert.equal(
      (await marketing.api.post(`${BASE}/segments`, { brand: 'springfit', name: 'X', type: 'static' }))
        .status,
      403,
    );
    assert.equal((await marketing.api.post(`${BASE}/tags`, { brand: 'springfit', name: 'X' })).status, 403);
    assert.equal((await marketing.api.post(`${BASE}/contacts/export`, { reason: 'test' })).status, 403);
    assert.equal(
      (await marketing.api.post(`${BASE}/imports`, { brand: 'springfit', fileName: 'a.csv', totalRows: 1 }))
        .status,
      403,
    );
    const contact = await Contact.findOne({ brand: 'springfit' }).lean();
    assert.equal((await marketing.api.post(`${BASE}/contacts/${contact._id}/reveal`)).status, 403);
    assert.equal(
      (
        await marketing.api.post(`${BASE}/suppression`, {
          contactIds: [String(contact._id)],
          reason: 'other',
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await marketing.api.post(`${BASE}/campaign/snapshots`, {
          brand: 'springfit',
          segmentIds: [String(contact._id)],
        })
      ).status,
      403,
      'fixing a campaign audience needs campaign.create',
    );
    assert.equal((await noManage.api.get(`${BASE}/campaign/segments?brand=springfit`)).status, 200);
  });

  it('an own-scope role only sees contacts whose lead is theirs', async () => {
    const mine = await makeLead({
      brand: 'serta',
      name: 'Mine Only',
      assignedTo: ownerA.user._id,
      team: teamA._id,
    });
    const theirs = await makeLead({ brand: 'serta', name: 'Not Mine' });
    await sync.syncPhones([mine.phoneHash, theirs.phoneHash]);
    const res = await ownViewer.api.get(`${BASE}/contacts?brand=serta`);
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.data.contacts.map((c) => c.name),
      ['Mine Only'],
    );
    const other = await contactFor(theirs);
    assert.equal((await ownViewer.api.get(`${BASE}/contacts/${other._id}`)).status, 404);
  });
});

describe('Contacts', () => {
  it('lists with masked phones, search, filters, sorting and pagination', async () => {
    const lead = await makeLead({ brand: 'simmons', name: 'Kavya Iyer', city: 'Chennai' });
    await Promise.all(
      Array.from({ length: 4 }, (_, i) => makeLead({ brand: 'simmons', name: `Other ${i}` })),
    );
    await sync.catchUp();
    const list = await admin.api.get(`${BASE}/contacts?brand=simmons&limit=2&sort=name&dir=asc`);
    assert.equal(list.status, 200);
    assert.equal(list.body.data.contacts.length, 2);
    assert.equal(list.body.data.pagination.total, 5);
    assert.equal(list.body.data.contacts[0].name, 'Kavya Iyer');
    assert.match(list.body.data.contacts[0].phone, /X/, 'numbers are masked');
    assert.equal(JSON.stringify(list.body).includes(lead.phoneEnc), false);

    const byName = await admin.api.get(`${BASE}/contacts?brand=simmons&q=kav`);
    assert.deepEqual(
      byName.body.data.contacts.map((c) => c.name),
      ['Kavya Iyer'],
    );
    const e164 = (await Lead.findById(lead._id).lean()).phoneMasked;
    assert.ok(e164);
  });

  it('reveals a number for someone allowed, and logs it', async () => {
    const lead = await makeLead({ brand: 'simmons', name: 'Reveal Me' });
    await sync.syncPhones([lead.phoneHash]);
    const contact = await contactFor(lead);
    const res = await admin.api.post(`${BASE}/contacts/${contact._id}/reveal`);
    assert.equal(res.status, 200);
    assert.match(res.body.data.dial, /^\+9198/);
    assert.ok(await AuditLog.exists({ action: 'audience.contact_reveal', targetId: contact._id }));
  });

  it('exports masked contacts as CSV, logged first, with formulas neutralised', async () => {
    const lead = await makeLead({ brand: 'durfi', name: '=HYPERLINK("http://bad")' });
    await sync.syncPhones([lead.phoneHash]);
    const res = await admin.api.post(`${BASE}/contacts/export`, {
      filters: { brand: 'durfi' },
      reason: 'Monthly review',
    });
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/csv/);
    assert.match(res.text, /"'=HYPERLINK/);
    assert.equal(res.text.includes('+9198'), false, 'no full numbers in an export');
    assert.ok(await AuditLog.exists({ action: 'audience.export' }));
  });

  it('shows dynamic and static memberships on the contact', async () => {
    const lead = await makeLead({ brand: 'simmons', name: 'Member Person', city: 'Goa' });
    await sync.syncPhones([lead.phoneHash]);
    const contact = await contactFor(lead);
    const dynamic = await admin.api.post(`${BASE}/segments`, {
      brand: 'simmons',
      name: 'Goa people',
      type: 'dynamic',
      conditions: group('and', rule('city', 'equals', 'Goa')),
    });
    const fixed = await admin.api.post(`${BASE}/segments`, {
      brand: 'simmons',
      name: 'Picked',
      type: 'static',
      contactIds: [String(contact._id)],
    });
    assert.equal(fixed.status, 201);
    const res = await admin.api.get(`${BASE}/contacts/${contact._id}`);
    const names = res.body.data.contact.segments.map((s) => `${s.type}:${s.name}`).sort();
    assert.deepEqual(names, ['dynamic:Goa people', 'static:Picked']);
    assert.equal(dynamic.body.data.segment.counts.contacts, 1);
  });
});

describe('Segments', () => {
  it('previews, saves, edits, duplicates, archives and restores', async () => {
    for (let i = 0; i < 6; i += 1)
      await makeLead({ brand: 'serta', name: `Seg ${i}`, city: i < 4 ? 'Jaipur' : 'Agra' });
    await sync.catchUp();
    const conditions = group('and', rule('city', 'equals', 'jaipur'));
    const preview = await admin.api.post(`${BASE}/segments/preview`, {
      brand: 'serta',
      conditions,
      limit: 2,
    });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.data.counts.contacts, 4);
    assert.equal(preview.body.data.counts.eligible, 0, 'nobody opted in yet');
    assert.equal(preview.body.data.contacts.length, 2);

    const created = await admin.api.post(`${BASE}/segments`, {
      brand: 'serta',
      name: 'Jaipur',
      description: 'Pink city',
      type: 'dynamic',
      conditions,
    });
    assert.equal(created.status, 201);
    const id = created.body.data.segment.id;
    assert.equal(created.body.data.segment.counts.contacts, 4);
    assert.equal(
      (
        await admin.api.post(`${BASE}/segments`, {
          brand: 'serta',
          name: 'jaipur',
          type: 'dynamic',
          conditions,
        })
      ).status,
      409,
    );

    const edited = await admin.api.patch(`${BASE}/segments/${id}`, {
      conditions: group('or', rule('city', 'equals', 'jaipur'), rule('city', 'equals', 'agra')),
    });
    assert.equal(edited.body.data.segment.counts.contacts, 6);

    const copy = await admin.api.post(`${BASE}/segments/${id}/duplicate`);
    assert.equal(copy.status, 201);
    assert.equal(copy.body.data.segment.name, 'Jaipur (copy)');
    assert.deepEqual(copy.body.data.segment.conditions, edited.body.data.segment.conditions);

    assert.equal(
      (await admin.api.post(`${BASE}/segments/${id}/archive`)).body.data.segment.status,
      'archived',
    );
    assert.equal((await admin.api.patch(`${BASE}/segments/${id}`, { name: 'Nope' })).status, 400);
    const list = await admin.api.get(`${BASE}/segments?brand=serta`);
    assert.equal(
      list.body.data.segments.some((s) => s.id === id),
      false,
    );
    assert.equal((await admin.api.post(`${BASE}/segments/${id}/restore`)).body.data.segment.status, 'active');
    assert.ok(await AuditLog.exists({ action: 'audience.segment_archive' }));
  });

  it('dynamic membership follows the CRM; static membership stays until edited', async () => {
    const a = await makeLead({ brand: 'amore', name: 'Dyn A', status: 'new', city: 'Dynville' });
    const b = await makeLead({ brand: 'amore', name: 'Dyn B', status: 'new', city: 'Dynville' });
    await sync.catchUp();
    const [ca, cb] = [await contactFor(a), await contactFor(b)];
    const dynamic = (
      await admin.api.post(`${BASE}/segments`, {
        brand: 'amore',
        name: 'Contacted (amore)',
        type: 'dynamic',
        conditions: group(
          'and',
          rule('leadStatus', 'equals', 'contacted'),
          rule('origin', 'in', ['lead']),
          rule('city', 'equals', 'dynville'),
        ),
      })
    ).body.data.segment;
    const fixed = (
      await admin.api.post(`${BASE}/segments`, {
        brand: 'amore',
        name: 'Fixed pair',
        type: 'static',
        contactIds: [String(ca._id), String(cb._id)],
      })
    ).body.data.segment;
    assert.equal(dynamic.counts.contacts, 0);
    assert.equal(fixed.counts.contacts, 2);

    await Lead.updateOne({ _id: a._id }, { $set: { status: 'contacted' } });
    await sync.catchUp();
    assert.equal(
      (await admin.api.get(`${BASE}/segments/${dynamic.id}`)).body.data.segment.counts.contacts,
      1,
    );
    assert.equal((await admin.api.get(`${BASE}/segments/${fixed.id}`)).body.data.segment.counts.contacts, 2);

    const removed = await admin.api.post(`${BASE}/segments/${fixed.id}/members`, {
      action: 'remove',
      contactIds: [String(cb._id)],
    });
    assert.equal(removed.body.data.counts.contacts, 1);
    const copy = await admin.api.post(`${BASE}/segments/${fixed.id}/duplicate`);
    assert.equal(copy.body.data.segment.counts.contacts, 1, 'a static copy keeps its members');
  });

  it('keeps brands apart: static members, tags in conditions', async () => {
    const other = await makeLead({ brand: 'durfi', name: 'Durfi Person' });
    await sync.syncPhones([other.phoneHash]);
    const otherContact = await contactFor(other);
    const seg = (
      await admin.api.post(`${BASE}/segments`, {
        brand: 'springfit',
        name: 'Brand only',
        type: 'static',
        contactIds: [String(otherContact._id)],
      })
    ).body.data.segment;
    assert.equal(seg.counts.contacts, 0, 'a Durfi contact never joins a Springfit segment');
    const durfiTag = (
      await admin.api.post(`${BASE}/tags`, { brand: 'durfi', name: 'Durfi VIP', color: 'mint' })
    ).body.data.tag;
    const res = await admin.api.post(`${BASE}/segments/preview`, {
      brand: 'springfit',
      conditions: group('and', rule('tags', 'in', [durfiTag.id])),
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'SEGMENT_CONDITIONS_INVALID');
  });
});

describe('Tags', () => {
  it('creates, renames, archives, and tags contacts one by one or in bulk, only within the brand', async () => {
    const leads = await Promise.all(
      Array.from({ length: 3 }, (_, i) =>
        makeLead({ brand: 'springfit', name: `Taggable ${i}`, city: 'Lucknow' }),
      ),
    );
    await sync.catchUp();
    const tag = (
      await admin.api.post(`${BASE}/tags`, { brand: 'springfit', name: 'VIP Customer', color: 'sun' })
    ).body.data.tag;
    assert.equal(
      (await admin.api.post(`${BASE}/tags`, { brand: 'springfit', name: 'vip customer' })).status,
      409,
    );
    assert.equal(
      (await admin.api.post(`${BASE}/tags`, { brand: 'serta', name: 'VIP Customer' })).status,
      201,
      'each brand has its own',
    );

    const one = await contactFor(leads[0]);
    const single = await admin.api.post(`${BASE}/contacts/tags`, {
      brand: 'springfit',
      contactIds: [String(one._id)],
      add: [tag.id],
    });
    assert.equal(single.body.data.added, 1);
    const bulk = await admin.api.post(`${BASE}/contacts/tags`, {
      brand: 'springfit',
      filter: { q: 'Taggable' },
      add: [tag.id],
    });
    assert.equal(bulk.body.data.added, 2);
    const tagged = await admin.api.get(`${BASE}/contacts?brand=springfit&tag=${tag.id}`);
    assert.equal(tagged.body.data.pagination.total, 3);

    const sertaTag = (await admin.api.get(`${BASE}/tags?brand=serta`)).body.data.tags[0];
    const wrong = await admin.api.post(`${BASE}/contacts/tags`, {
      brand: 'springfit',
      contactIds: [String(one._id)],
      add: [sertaTag.id],
    });
    assert.equal(wrong.status, 400);

    const renamed = await admin.api.patch(`${BASE}/tags/${tag.id}`, { name: 'VIP' });
    assert.equal(renamed.body.data.tag.name, 'VIP');
    await admin.api.patch(`${BASE}/tags/${tag.id}`, { archived: true });
    const blocked = await admin.api.post(`${BASE}/contacts/tags`, {
      brand: 'springfit',
      contactIds: [String(one._id)],
      add: [tag.id],
    });
    assert.equal(blocked.body.code, 'TAG_ARCHIVED');
    const removed = await admin.api.post(`${BASE}/contacts/tags`, {
      brand: 'springfit',
      contactIds: [String(one._id)],
      remove: [tag.id],
    });
    assert.equal(removed.body.data.removed, 1, 'an archived tag can still be removed');
    const list = await admin.api.get(`${BASE}/tags?brand=springfit&status=archived`);
    assert.equal(list.body.data.tags[0].contacts, 2);
  });
});

describe('Consent and suppression', () => {
  it('opting in needs evidence; opting back in after an opt-out needs explicit confirmation', async () => {
    const lead = await makeLead({ brand: 'serta', name: 'Consent Person' });
    await sync.syncPhones([lead.phoneHash]);
    const id = String((await contactFor(lead))._id);
    const url = `${BASE}/contacts/consent`;

    const noEvidence = await admin.api.post(url, {
      contactIds: [id],
      status: 'opted_in',
      source: 'website_form',
    });
    assert.equal(noEvidence.body.code, 'CONSENT_EVIDENCE_REQUIRED');
    const optIn = await admin.api.post(url, {
      contactIds: [id],
      status: 'opted_in',
      source: 'website_form',
      purpose: 'Offers on WhatsApp',
      evidence: 'Ticked the box on the winter sale page',
    });
    assert.equal(optIn.body.data.changed, 1);
    const optOut = await admin.api.post(url, {
      contactIds: [id],
      status: 'opted_out',
      source: 'customer_request',
    });
    assert.equal(optOut.body.data.changed, 1);

    const toUnknown = await admin.api.post(url, { contactIds: [id], status: 'unknown', source: 'staff' });
    assert.equal(toUnknown.body.code, 'OPT_OUT_LOCKED');
    const quiet = await admin.api.post(url, {
      contactIds: [id],
      status: 'opted_in',
      source: 'staff',
      purpose: 'Offers',
      evidence: 'Asked again',
    });
    assert.equal(quiet.status, 409);
    assert.equal(quiet.body.code, 'RESUBSCRIBE_CONFIRM_NEEDED');
    const short = await admin.api.post(url, {
      contactIds: [id],
      status: 'opted_in',
      source: 'staff',
      purpose: 'Offers',
      evidence: 'Yes',
      confirmResubscribe: true,
    });
    assert.equal(short.status, 409);
    const confirmed = await admin.api.post(url, {
      contactIds: [id],
      status: 'opted_in',
      source: 'whatsapp_message',
      purpose: 'Offers',
      evidence: 'Customer sent START on 26 Dec after our call',
      confirmResubscribe: true,
    });
    assert.equal(confirmed.body.data.changed, 1);

    const history = await ConsentEvent.find({ contact: id }).sort({ at: 1 }).lean();
    assert.deepEqual(
      history.map((event) => event.to),
      ['opted_in', 'opted_out', 'opted_in'],
    );
    await assert.rejects(
      () => ConsentEvent.updateOne({ contact: id }, { $set: { to: 'x' } }),
      /can't be changed/,
    );
    const detail = await admin.api.get(`${BASE}/contacts/${id}`);
    assert.equal(detail.body.data.contact.history.length, 3);
    assert.ok(detail.body.data.contact.consent.optedOutAt);
  });

  it('suppresses known contacts and pasted numbers (even before they are in the CRM); lifting needs a note', async () => {
    const lead = await makeLead({ brand: 'amore', name: 'Suppress Me' });
    await sync.syncPhones([lead.phoneHash]);
    const contact = await contactFor(lead);
    await admin.api.post(`${BASE}/contacts/consent`, {
      contactIds: [String(contact._id)],
      status: 'opted_in',
      source: 'store',
      purpose: 'Offers',
      evidence: 'Signed form #12',
    });

    const res = await admin.api.post(`${BASE}/suppression`, {
      contactIds: [String(contact._id)],
      reason: 'complaint',
      note: 'Called to complain',
    });
    assert.equal(res.body.data.suppressed, 1);
    const listed = await admin.api.get(`${BASE}/contacts?brand=amore&eligibility=eligible&q=Suppress`);
    assert.equal(listed.body.data.pagination.total, 0, 'opted in but suppressed: not eligible');

    const future = nextPhone();
    const pasted = await admin.api.post(`${BASE}/suppression`, {
      brand: 'all',
      phones: [future, 'not a number', future],
      reason: 'legal',
    });
    assert.equal(pasted.status, 200);
    assert.equal(pasted.body.data.suppressed, 5, 'one entry for each brand');
    assert.equal(pasted.body.data.invalid.length, 1);
    // The person enquires later: the block holds.
    const later = await makeLead({ brand: 'serta', phone: future, name: 'Came Later' });
    await sync.catchUp();
    const laterContact = await contactFor(later);
    assert.equal(laterContact.suppression.active, true);
    assert.equal(laterContact.name, 'Came Later');
    assert.equal(laterContact.phoneEnc, null, 'the lead holds the number now');

    assert.equal(
      (await admin.api.post(`${BASE}/suppression/lift`, { contactIds: [String(contact._id)] })).status,
      400,
    );
    const lifted = await admin.api.post(`${BASE}/suppression/lift`, {
      contactIds: [String(contact._id)],
      note: 'Resolved complaint',
    });
    assert.equal(lifted.body.data.lifted, 1);
    const list = await admin.api.get(`${BASE}/suppression?brand=serta&kind=suppressed`);
    assert.ok(list.body.data.entries.some((entry) => entry.name === 'Came Later'));
  });
});

describe('Imports', () => {
  it('checks every row, finds duplicates and existing people, previews, imports without opting in or making leads', async () => {
    const existing = await makeLead({ brand: 'durfi', name: 'Lead Name Wins', city: 'Indore' });
    await sync.syncPhones([existing.phoneHash]);
    const existingPhone = `+91 98${String(counter).padStart(8, '0')}`;
    const tag = (await admin.api.post(`${BASE}/tags`, { brand: 'durfi', name: 'Repeat Buyer' })).body.data
      .tag;
    const leadsBefore = await Lead.countDocuments();

    const created = await admin.api.post(`${BASE}/imports`, {
      brand: 'durfi',
      fileName: 'expo.csv',
      totalRows: 6,
      fields: ['phone', 'name', 'city', 'tags'],
      options: { tags: [tag.id] },
    });
    assert.equal(created.status, 201);
    const id = created.body.data.import.id;
    const fresh = nextPhone();
    const rows = [
      { rowNumber: 2, phone: fresh, name: '=cmd|calc', city: 'Bhopal', tags: 'repeat buyer, Mystery' },
      { rowNumber: 3, phone: fresh.replace('+91 ', '0'), name: 'Same again' },
      { rowNumber: 4, phone: '12', name: 'Bad number' },
      { rowNumber: 5, phone: existingPhone, name: 'File Name Loses', city: 'Elsewhere' },
      { rowNumber: 6, name: 'No number' },
    ];
    const checked = await admin.api.post(`${BASE}/imports/${id}/rows`, { rows });
    assert.equal(checked.status, 200);
    const byRow = Object.fromEntries(checked.body.data.rows.map((row) => [row.rowNumber, row]));
    assert.equal(byRow[2].status, 'valid');
    assert.ok(byRow[2].warnings.some((w) => /formula/.test(w)));
    assert.ok(byRow[2].warnings.some((w) => /Unknown tag “Mystery”/.test(w)));
    assert.equal(byRow[3].status, 'duplicate');
    assert.equal(byRow[4].status, 'invalid');
    assert.equal(byRow[5].match, 'contact');
    assert.equal(byRow[6].status, 'invalid');
    const again = await admin.api.post(`${BASE}/imports/${id}/rows`, {
      rows: [{ rowNumber: 7, phone: existingPhone }],
    });
    assert.equal(again.body.data.rows[0].status, 'duplicate', 'a number from an earlier chunk');

    const preview = await admin.api.get(`${BASE}/imports/${id}`);
    assert.deepEqual(
      {
        valid: preview.body.data.import.counts.valid,
        invalid: preview.body.data.import.counts.invalid,
        duplicate: preview.body.data.import.counts.duplicate,
        new: preview.body.data.import.counts.new,
        existing: preview.body.data.import.counts.existing,
      },
      { valid: 2, invalid: 2, duplicate: 2, new: 1, existing: 1 },
    );

    const commit = await admin.api.post(`${BASE}/imports/${id}/commit`);
    assert.equal(commit.status, 200);
    const done = (await admin.api.get(`${BASE}/imports/${id}`)).body.data.import;
    assert.equal(done.status, 'completed');
    assert.equal(done.counts.imported, 2);

    assert.equal(await Lead.countDocuments(), leadsBefore, 'no leads made from a marketing import');
    const newContact = await Contact.findOne({ brand: 'durfi', 'imported.import': id, lead: null }).lean();
    assert.equal(newContact.name, 'cmd|calc');
    assert.equal(newContact.consent.status, 'unknown', 'imports never opt in');
    assert.ok(newContact.phoneEnc, 'a number the CRM did not know is kept encrypted');
    assert.equal(newContact.tags.length, 1);
    const known = await contactFor(existing);
    assert.equal(known.name, 'Lead Name Wins', 'the lead’s details win');
    assert.equal(known.city, 'Indore');
    assert.ok(known.origins.includes('import'));

    const report = await admin.api.get(`${BASE}/imports/${id}/report.csv`);
    assert.match(report.text, /Not imported: invalid/);
    assert.match(report.text, /Not imported: duplicate/);
    const { AudienceImportRow } = await import('#modules/audience/audience.model.js');
    assert.equal(
      await AudienceImportRow.countDocuments({ import: id, phoneEnc: { $ne: null } }),
      0,
      'numbers wiped after import',
    );
  });

  it('a do-not-contact import opts everyone out; cancel; limits', async () => {
    const lead = await makeLead({ brand: 'simmons', name: 'Opt Out By File' });
    await sync.syncPhones([lead.phoneHash]);
    const phone = `+91 98${String(counter).padStart(8, '0')}`;
    const created = await admin.api.post(`${BASE}/imports`, {
      brand: 'simmons',
      fileName: 'dnc.csv',
      totalRows: 1,
      options: { consent: 'opt_out' },
    });
    const id = created.body.data.import.id;
    await admin.api.post(`${BASE}/imports/${id}/rows`, { rows: [{ rowNumber: 2, phone }] });
    await admin.api.post(`${BASE}/imports/${id}/commit`);
    const contact = await contactFor(lead);
    assert.equal(contact.consent.status, 'opted_out');
    assert.equal(contact.consent.source, 'import_file');

    const other = await admin.api.post(`${BASE}/imports`, {
      brand: 'simmons',
      fileName: 'x.csv',
      totalRows: 2,
    });
    const otherId = other.body.data.import.id;
    const tooMany = await admin.api.post(`${BASE}/imports/${otherId}/rows`, {
      rows: [1, 2, 3].map((n) => ({ rowNumber: n, phone: nextPhone() })),
    });
    assert.equal(tooMany.body.code, 'IMPORT_TOO_MANY_ROWS');
    assert.equal(
      (await admin.api.post(`${BASE}/imports/${otherId}/cancel`)).body.data.import.status,
      'cancelled',
    );
    assert.equal(
      (await admin.api.post(`${BASE}/imports`, { brand: 'simmons', fileName: 'big.csv', totalRows: 60_000 }))
        .status,
      400,
    );
    const sample = await admin.api.get(`${BASE}/imports/sample.csv`);
    assert.match(sample.text, /"Mobile number","Name","City","State","Tags"/);
    assert.equal(sample.text.includes("'"), false, 'sample numbers need no formula guard');
  });
});

describe('Campaigns contract', () => {
  let segA;
  let segB;
  let segX;
  let contacts;

  before(async () => {
    const leads = [];
    for (let i = 0; i < 10; i += 1)
      leads.push(
        await makeLead({
          brand: 'springfit',
          name: `Camp ${i}`,
          city: i < 6 ? 'Kochi' : 'Kollam',
          interest: i % 2 ? 'latex' : 'spring',
        }),
      );
    await sync.catchUp();
    contacts = await Promise.all(leads.map(contactFor));
    const ids = contacts.map((contact) => String(contact._id));
    // 0–7 opted in; 8 opted out; 9 unknown. 7 suppressed.
    await admin.api.post(`${BASE}/contacts/consent`, {
      contactIds: ids.slice(0, 8),
      status: 'opted_in',
      source: 'website_form',
      purpose: 'Offers',
      evidence: 'Campaign test form',
    });
    await admin.api.post(`${BASE}/contacts/consent`, {
      contactIds: [ids[8]],
      status: 'opted_out',
      source: 'customer_request',
    });
    await admin.api.post(`${BASE}/suppression`, { contactIds: [ids[7]], reason: 'complaint' });

    segA = (
      await admin.api.post(`${BASE}/segments`, {
        brand: 'springfit',
        name: 'Kochi',
        type: 'dynamic',
        conditions: group('and', rule('city', 'equals', 'kochi')),
      })
    ).body.data.segment;
    segB = (
      await admin.api.post(`${BASE}/segments`, {
        brand: 'springfit',
        name: 'Latex fans',
        type: 'dynamic',
        conditions: group(
          'and',
          rule('interest', 'contains', 'latex'),
          rule('city', 'in', ['kochi', 'kollam']),
        ),
      })
    ).body.data.segment;
    segX = (
      await admin.api.post(`${BASE}/segments`, {
        brand: 'springfit',
        name: 'Exclude one',
        type: 'static',
        contactIds: [ids[1]],
      })
    ).body.data.segment;
  });

  it('previews counts with duplicates across segments and every exclusion reason', async () => {
    const res = await admin.api.post(`${BASE}/campaign/preview`, {
      brand: 'springfit',
      segmentIds: [segA.id, segB.id],
      excludeSegmentIds: [segX.id],
    });
    assert.equal(res.status, 200);
    const counts = res.body.data.counts;
    // Kochi 0–5 (6), latex 1,3,5,7,9 (5): union 0–5,7,9 = 8, duplicates 3 (1,3,5).
    assert.equal(counts.matched, 8);
    assert.equal(counts.duplicates, 3);
    assert.equal(counts.excludedBySegment, 1);
    // Left after excluding 1: 0,2,3,4,5,7,9 → 7 suppressed, 9 no consent.
    assert.equal(counts.suppressed, 1);
    assert.equal(counts.noConsent, 1);
    assert.equal(counts.optedOut, 0);
    assert.equal(counts.recipients, 5);
  });

  it('resolves eligible ids page by page without phone numbers', async () => {
    const first = await admin.api.post(`${BASE}/campaign/resolve`, {
      brand: 'springfit',
      segmentIds: [segA.id, segB.id],
      excludeSegmentIds: [segX.id],
      limit: 3,
    });
    assert.equal(first.body.data.recipients.length, 3);
    assert.ok(first.body.data.nextCursor);
    const second = await admin.api.post(`${BASE}/campaign/resolve`, {
      brand: 'springfit',
      segmentIds: [segA.id, segB.id],
      excludeSegmentIds: [segX.id],
      after: first.body.data.nextCursor,
      limit: 3,
    });
    assert.equal(second.body.data.recipients.length, 2);
    const all = [...first.body.data.recipients, ...second.body.data.recipients];
    assert.equal(new Set(all.map((r) => r.contactId)).size, 5, 'each person once');
    assert.equal(JSON.stringify(all).includes('+9198'), false);
    assert.ok(all.every((r) => r.leadId));
  });

  it('fixes an immutable snapshot, rechecks consent before sending, and yields phones only server-side', async () => {
    const res = await superAdmin.api.post(`${BASE}/campaign/snapshots`, {
      brand: 'springfit',
      segmentIds: [segA.id, segB.id],
      excludeSegmentIds: [segX.id],
      campaignRef: 'camp-test-1',
    });
    assert.equal(res.status, 201);
    const snap = res.body.data.snapshot;
    assert.equal(snap.counts.recipients, 5);
    assert.equal(snap.definition.include.length, 2);
    await assert.rejects(
      () => Snapshot.updateOne({ _id: snap.id }, { $set: { campaignRef: 'x' } }),
      /can't be changed/,
    );
    await assert.rejects(
      () => Recipient.updateMany({ snapshot: snap.id }, { $set: { position: 0 } }),
      /can't be changed/,
    );

    // Only its maker, or someone who sees every contact, can read it.
    const others = await marketing.api.get(`${BASE}/campaign/snapshots/${snap.id}/recipients`);
    assert.equal(others.status, 404);

    // Someone opts out after the snapshot.
    const recipients = (await superAdmin.api.get(`${BASE}/campaign/snapshots/${snap.id}/recipients`)).body
      .data.recipients;
    await admin.api.post(`${BASE}/contacts/consent`, {
      contactIds: [recipients[0].contactId],
      status: 'opted_out',
      source: 'customer_request',
    });
    const recheck = await superAdmin.api.get(`${BASE}/campaign/snapshots/${snap.id}/recheck`);
    assert.equal(recheck.body.data.summary.sendable, 4);
    assert.equal(recheck.body.data.summary.reasons.opted_out, 1);
    const summary = await superAdmin.api.get(`${BASE}/campaign/snapshots/${snap.id}/summary`);
    assert.equal(summary.body.data.sendable, 4);
    assert.equal(summary.body.data.recipients, 5, 'the snapshot itself never changes');

    const sendable = [];
    for await (const item of campaign.sendableRecipients(snap.id, { batchSize: 2 })) sendable.push(item);
    assert.equal(sendable.length, 4);
    assert.ok(sendable.every((item) => /^\+9198\d{8}$/.test(item.phone)));
    assert.equal(
      sendable.some((item) => item.contactId === recipients[0].contactId),
      false,
    );
    assert.deepEqual(await campaign.checkSendable(recipients[0].contactId), {
      sendable: false,
      reason: 'opted_out',
    });
    assert.ok(await AuditLog.exists({ action: 'audience.snapshot_create' }));
  });

  it('refuses segments of another brand or archived ones', async () => {
    const other = (
      await admin.api.post(`${BASE}/segments`, {
        brand: 'serta',
        name: 'Serta all',
        type: 'dynamic',
        conditions: group('and'),
      })
    ).body.data.segment;
    const wrong = await admin.api.post(`${BASE}/campaign/preview`, {
      brand: 'springfit',
      segmentIds: [segA.id, other.id],
    });
    assert.equal(wrong.body.code, 'SEGMENT_WRONG_BRAND');
    await admin.api.post(`${BASE}/segments/${segX.id}/archive`);
    const archived = await admin.api.post(`${BASE}/campaign/preview`, {
      brand: 'springfit',
      segmentIds: [segX.id],
    });
    assert.equal(archived.body.code, 'SEGMENT_ARCHIVED');
  });
});

describe('Overview', () => {
  it('counts contacts, consent, segments and growth for a brand', async () => {
    const res = await admin.api.get(`${BASE}/overview?brand=springfit`);
    assert.equal(res.status, 200);
    const { totals, growth, brands } = res.body.data;
    assert.ok(totals.contacts > 0);
    assert.ok(totals.optedIn >= 7);
    assert.ok(totals.optedOut >= 1);
    assert.ok(totals.suppressed >= 1);
    assert.equal(totals.contacts, totals.optedIn + totals.optedOut + totals.unknown);
    assert.equal(growth.days.length, 30);
    assert.ok(growth.added30 > 0);
    assert.equal(brands.length, 5);
    const config = await admin.api.get(`${BASE}/config?brand=springfit`);
    assert.ok(
      config.body.data.fields.every((field) => !('path' in field)),
      'storage paths stay on the server',
    );
  });
});
