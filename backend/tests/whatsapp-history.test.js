/**
 * Importing old WhatsApp chats from ConvertWay (docs/whatsapp-history.md): the dry run, the import,
 * duplicates, brands, rollback, and that nothing outside the history collections ever changes.
 * Meta's API is faked and must never be called. Numbers and messages are made up.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import mongoose from 'mongoose';
import { startTestServer } from './helpers.js';

const SPRINGFIT_NUMBER = '1110001110001';
const DURFI_NUMBER = '2220002220002';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ASHA = '919876500001';
const BINA = '919876500002';
const CHAND = '919876500003';
const HEADER = ['Message type', 'Message', 'Sent to', 'Date', 'Status', 'Country', 'Category', 'Replied By'];

let server;
let admin;
let developer;
let fetched;
let models;
let history;
let worker;
let chatCounter = 0;

// ---- Made-up export files ----

const pad = (value) => String(value).padStart(2, '0');
/** "27/12/2026 14:05:11" in India. */
function indian(date) {
  const d = new Date(date.getTime() + 330 * MINUTE);
  return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
const quote = (value) => `"${String(value).replace(/"/g, '""')}"`;
const T0 = new Date(Math.floor((Date.now() - 30 * DAY) / 1000) * 1000);
const later = (ms) => new Date(T0.getTime() + ms);

const KINDS = { in: 'whatsapp_chat_incoming', out: 'whatsapp_chat_outgoing' };
const msg = (phone, dir, text, at, extra = {}) => ({
  phone,
  text,
  date: at instanceof Date ? indian(at) : at,
  category: KINDS[dir] ?? dir,
  status: dir === 'in' ? 'received' : 'delivered',
  by: dir === 'out' ? 'Anita Rao' : '',
  type: 'text',
  ...extra,
});
const csv = (rows) =>
  [
    HEADER,
    ...rows.map((row) =>
      Array.isArray(row)
        ? row
        : [row.type, row.text, row.phone, row.date, row.status, 'India', row.category, row.by],
    ),
  ]
    .map((cells) => cells.map(quote).join(','))
    .join('\r\n');

/** A day with a date above 12, so the day/month order is clear in every file. */
const clearDate = (phone = CHAND) => {
  const day = new Date(Date.UTC(T0.getUTCFullYear(), T0.getUTCMonth(), 20, 6) - 31 * DAY);
  return msg(phone, 'in', 'Date marker', new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 20, 6)));
};

// ---- The API ----

async function upload(file, { brand = 'springfit', as = admin, fileName = 'chats.csv', ...settings } = {}) {
  const bytes = Buffer.isBuffer(file) ? file : Buffer.from(file);
  const created = await as.api
    .post('/whatsapp/history/imports')
    .send({ brand, fileName, size: bytes.length, ...settings });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { import: item, partBytes, parts } = created.body.data;
  for (let part = 0; part < parts; part += 1) {
    const res = await as.api
      .put(`/whatsapp/history/imports/${item.id}/parts/${part}`)
      .set('Content-Type', 'application/octet-stream')
      .send(bytes.subarray(part * partBytes, (part + 1) * partBytes));
    assert.equal(res.status, 200, JSON.stringify(res.body));
  }
  return item.id;
}
async function post(id, action, body = {}, status = 200) {
  const res = await admin.api.post(`/whatsapp/history/imports/${id}/${action}`).send(body);
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body.data ?? res.body;
}
async function check(file, options) {
  const id = await upload(file, options);
  return { id, ...(await post(id, 'check')) };
}
/** Upload, dry run and import. */
async function importFile(rows, options) {
  const checked = await check(Array.isArray(rows) ? csv(rows) : rows, options);
  assert.equal(checked.import.status, 'ready', JSON.stringify(checked.import));
  const done = await post(checked.id, 'start', { confirmWarnings: true });
  assert.equal(done.import.status, 'completed', JSON.stringify(done.import));
  return { id: checked.id, check: checked.import.check, ...done };
}

// ---- The rest of the CRM ----

async function makeLead(phone, { brand = 'springfit', name = 'Asha Test', ...rest } = {}) {
  const { phoneFields } = await import('#utils/contact.js');
  return models.Lead.create({
    name,
    nameKeys: [name.toLowerCase()],
    brand,
    source: 'website',
    status: 'new',
    receivedAt: later(0),
    lastEnquiryAt: later(0),
    ...phoneFields(`+${phone}`),
    ...rest,
  });
}
async function makeChat(phone, messages, { brand = 'springfit', lead = null, ...rest } = {}) {
  const { phoneFields } = await import('#utils/contact.js');
  const { encryptField } = await import('#utils/field-encryption.js');
  const { phoneEnc, phoneHash } = phoneFields(`+${phone}`);
  const chat = await models.WhatsAppConversation.create({
    phoneNumberId: brand === 'durfi' ? DURFI_NUMBER : SPRINGFIT_NUMBER,
    brand,
    phoneEnc,
    phoneHash,
    lead: lead?._id ?? null,
    ...rest,
  });
  for (const [dir, text, at, more = {}] of messages) {
    await models.WhatsAppMessage.create({
      conversation: chat._id,
      waMessageId: `wamid.test.${++chatCounter}`,
      direction: dir,
      type: 'text',
      contentEnc: encryptField(JSON.stringify(text === null ? {} : { text })),
      status: dir === 'in' ? 'received' : 'delivered',
      at,
      ...more,
    });
  }
  return chat;
}
const openChat = async (lead, query = {}, as = admin) => {
  const res = await as.api.get(`/whatsapp/leads/${lead._id}`).query(query);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
};
const texts = (messages) => messages.map((message) => message.text);

/** Every document outside the history collections, to compare. Sessions and logs change by using the API. */
async function everythingElse() {
  const { HISTORY_COLLECTIONS } = history;
  const skip = new Set([...HISTORY_COLLECTIONS, 'auditlogs', 'sessions', 'jobleases', 'users']);
  const all = {};
  for (const { name } of await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray()) {
    if (skip.has(name) || name.startsWith('system.')) continue;
    const documents = await mongoose.connection.db.collection(name).find({}).sort({ _id: 1 }).toArray();
    if (documents.length) all[name] = JSON.parse(JSON.stringify(documents));
  }
  return all;
}

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: 'test-app-secret',
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_ACCESS_TOKEN: 'whatsapp-system-user-token',
      WHATSAPP_NUMBER_BRANDS: `${SPRINGFIT_NUMBER}=springfit, ${DURFI_NUMBER}=durfi`,
      WHATSAPP_WABA_ID: '9990009990009',
      WHATSAPP_AUTOMATIONS_MODE: 'live',
      WHATSAPP_CAMPAIGNS_MODE: 'live',
    },
  });
  const { Lead } = await import('#modules/lead/lead.model.js');
  const { WhatsAppConversation, WhatsAppMessage } = await import('#modules/whatsapp/whatsapp.model.js');
  const historyModels = await import('#modules/whatsapp/history/history.model.js');
  models = { Lead, WhatsAppConversation, WhatsAppMessage, ...historyModels };
  history = await import('#modules/whatsapp/history/history.service.js');
  worker = await import('#modules/whatsapp/history/history.worker.js');
  await Promise.all(
    Object.values(models)
      .filter((model) => model?.init)
      .map((model) => model.init()),
  );
  admin = await server.signedIn({ role: 'super-admin', name: 'Super Admin' });
  developer = await server.signedIn({ role: 'developer', name: 'Dev' });
  mock.method(globalThis, 'fetch', async (...args) => {
    fetched.push(String(args[0]));
    return new Response('{}', { status: 500 });
  });
});

beforeEach(async () => {
  fetched = [];
  await Promise.all(
    Object.values(models)
      .filter((model) => model?.deleteMany)
      .map((model) => model.deleteMany({})),
  );
});
after(async () => {
  assert.deepEqual(fetched, [], 'nothing was ever sent or fetched');
  await server?.stop();
});

describe('Who can import', () => {
  it('lets in Super Admin and Developer, nobody else', async () => {
    for (const person of [admin, developer])
      assert.equal((await person.api.get('/whatsapp/history/imports')).status, 200);
    for (const role of ['admin', 'sales-manager', 'team-lead', 'sales-exec', 'marketing']) {
      const person = await server.signedIn({ role });
      for (const path of ['imports', 'chats']) {
        assert.equal((await person.api.get(`/whatsapp/history/${path}`)).status, 403, `${role} ${path}`);
      }
      const create = await person.api
        .post('/whatsapp/history/imports')
        .send({ brand: 'springfit', fileName: 'a.csv', size: 10 });
      assert.equal(create.status, 403, role);
    }
  });

  it('can’t be given to another role, even by a Super Admin', async () => {
    const res = await admin.api.post('/roles').send({
      name: 'History helper',
      description: 'x',
      scope: 'all',
      permissions: ['lead.view', 'whatsapp.history.import'],
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'PERMISSION_NOT_GRANTABLE');
  });
});

describe('The dry run', () => {
  it('reports what would happen and stores no messages', async () => {
    await makeLead(ASHA);
    const before = await everythingElse();
    const {
      import: item,
      sample,
      issues,
    } = await check(
      csv([
        clearDate(),
        msg(ASHA, 'in', 'Is the king size in stock?', later(0)),
        msg(ASHA, 'out', '<b>Yes</b> &amp; on offer', later(MINUTE)),
        msg(BINA, 'campaign', 'Diwali offer ðŸŽ‰', later(HOUR), { status: 'read', by: '' }),
        msg(BINA, 'custom_flow', 'Your order is confirmed', later(2 * HOUR), { by: '' }),
        msg('12', 'in', 'bad number', later(0)),
      ]),
    );
    assert.equal(item.status, 'ready');
    const { check: result } = item;
    assert.deepEqual(
      [result.rows, result.imported, result.invalid, result.repaired, result.html],
      [6, 5, 1, 1, 1],
    );
    assert.deepEqual(result.categories, {
      whatsapp_chat_incoming: 2,
      whatsapp_chat_outgoing: 1,
      campaign: 1,
      custom_flow: 1,
    });
    assert.deepEqual(result.people, { total: 3, withLead: 1, customerOnly: 0, unknown: 2, newChats: 3 });
    assert.ok(result.storageMb > 0);
    assert.deepEqual(issues, [{ row: 7, level: 'error', message: 'Not a valid phone number' }]);
    assert.ok(sample.some((row) => row.text === 'Diwali offer 🎉' && row.phone.includes('X')));
    assert.equal(await models.HistoryMessage.countDocuments(), 0);
    assert.equal(await models.HistoryChat.countDocuments(), 0);
    assert.deepEqual(await everythingElse(), before);
  });

  it('asks when day and month can’t be told apart, then uses the answer', async () => {
    const rows = [
      msg(ASHA, 'in', 'One', '05/06/2026 10:00:00'),
      msg(ASHA, 'in', 'Two', '06/06/2026 10:00:00'),
    ];
    const id = await upload(csv(rows));
    const asked = await post(id, 'check');
    assert.equal(asked.import.status, 'needs_settings');
    await post(id, 'start', {}, 409);
    const answered = await post(id, 'check', { dateOrder: 'month_first' });
    assert.equal(answered.import.status, 'ready');
    assert.equal(answered.import.check.from, '2026-05-06T04:30:00.000Z');
  });

  it('reads Excel’s Windows-1252 and UTF-16 files', async () => {
    const text = csv([clearDate(), msg(ASHA, 'in', 'Café price?', later(0))]);
    const windows = Buffer.from(text, 'latin1');
    const first = await check(windows);
    assert.equal(first.import.file.encoding, 'windows-1252');
    assert.ok(first.sample.some((row) => row.text === 'Café price?'));
    const second = await check(Buffer.from(`\ufeff${text}`, 'utf16le'));
    assert.equal(second.import.file.encoding, 'utf-16le');
    assert.equal(second.import.check.imported, 2);
  });

  it('refuses files that aren’t a chat export, with the reason', async () => {
    const cases = [
      ['Name,Email\nA,b@example.com\n', /no column named/],
      [`${HEADER.join(',')}\n`, /no messages/],
      [`${csv([clearDate()])}\r\n"text","never closed\r\n`, /never closed/],
    ];
    for (const [file, reason] of cases) {
      const { import: item } = await check(file);
      assert.equal(item.status, 'failed');
      assert.match(item.error, reason);
    }
  });

  it('reports damaged rows and imports the good ones', async () => {
    const good = csv([clearDate(), msg(ASHA, 'in', 'Good', later(0))]);
    const damaged = `${good}\r\ntext,unquoted, comma,${ASHA},${indian(later(5))},sent,India,campaign,\r\ntext,half a row\r\n`;
    const result = await importFile(damaged);
    assert.deepEqual([result.import.result.imported, result.import.result.invalid], [2, 2]);
    const report = await admin.api.get(`/whatsapp/history/imports/${result.id}/report.csv`);
    assert.equal(report.status, 200);
    assert.match(report.text, /"4","Not imported","The row has 9 columns/);
    assert.ok(!report.text.includes(ASHA), 'no phone numbers in the report');
  });

  it('warns about a wrong time zone', async () => {
    const live = Array.from({ length: 6 }, (_item, i) => ['in', `Question number ${i}`, later(i * HOUR)]);
    await makeChat(ASHA, live);
    const rows = [clearDate(), ...live.map(([dir, text, at]) => msg(ASHA, dir, text, at))];
    assert.deepEqual((await check(csv(rows))).import.warnings, []);
    const wrong = await check(csv(rows), { timezone: 'UTC' });
    assert.ok(wrong.import.warnings.some((warning) => warning.code === 'timezone'));
    await post(wrong.id, 'start', {}, 400);
  });

  it('stores an upload only when every part arrived whole', async () => {
    const created = await admin.api
      .post('/whatsapp/history/imports')
      .send({ brand: 'springfit', fileName: 'a.csv', size: 1000 });
    const { id } = created.body.data.import;
    const part = await admin.api
      .put(`/whatsapp/history/imports/${id}/parts/0`)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.alloc(10));
    assert.equal(part.status, 400);
    await post(id, 'check', {}, 400);
  });
});

describe('Nothing else changes', () => {
  it('leaves leads, live chats, unread counts, windows, consent and automations exactly as they were', async () => {
    const exec = await server.signedIn({ role: 'sales-exec', name: 'Owner' });
    const lead = await makeLead(ASHA, {
      assignedTo: exec.user?.id ?? exec.user?._id ?? null,
      whatsappAt: later(5 * DAY),
      whatsappUnread: 0,
    });
    await makeChat(ASHA, [['in', 'Newest live message', later(5 * DAY)]], {
      lead,
      lastMessageAt: later(5 * DAY),
      lastInboundAt: later(5 * DAY),
    });
    const before = await everythingElse();
    assert.ok(before.leads && before.whatsappconversations && before.whatsappmessages);

    // Messages that would matter if they were new: STOP, a question minutes ago, a stranger.
    const now = Date.now();
    const result = await importFile([
      clearDate(),
      msg(ASHA, 'in', 'STOP', later(HOUR)),
      msg(ASHA, 'in', 'price?', new Date(now - 10 * MINUTE)),
      msg(BINA, 'in', 'Hello, I want to buy', new Date(now - 5 * MINUTE)),
      msg(BINA, 'campaign', 'Sale!', later(HOUR), { status: 'failed' }),
    ]);
    assert.equal(result.import.result.imported, 5);
    assert.deepEqual(await everythingElse(), before);

    // The background jobs that read messages find nothing new either.
    const { observeMessages } = await import('#modules/whatsapp/automation/automation.observers.js');
    const settings = { brands: [], triggers: [] };
    await observeMessages({ settings, owner: 'test', now: new Date(now - HOUR) });
    const seen = await observeMessages({ settings, owner: 'test', now: new Date(now + HOUR) });
    assert.equal(seen.events, 0);
    assert.equal(seen.started, 0);

    // The 24-hour window stays shut although history has a message from ten minutes ago.
    const { chat } = await openChat(lead);
    assert.ok(new Date(chat.windowOpenUntil) < new Date());
    const reply = await admin.api.post(`/whatsapp/leads/${lead._id}/messages`).send({ text: 'Hi' });
    assert.equal(reply.status, 409);
    assert.equal(reply.body.code, 'WHATSAPP_WINDOW_CLOSED');
    assert.deepEqual(fetched, []);

    await post(result.id, 'rollback');
    const after = await everythingElse();
    for (const name of Object.keys(before)) assert.deepEqual(after[name], before[name], name);
  });

  it('keeps imported text and numbers encrypted', async () => {
    await importFile([clearDate(), msg(ASHA, 'in', 'My address is 12 Rose Lane', later(0))]);
    const stored = JSON.stringify([
      await models.HistoryMessage.find().lean(),
      await models.HistoryChat.find().lean(),
      await models.HistoryImport.find().lean(),
    ]);
    assert.ok(!stored.includes('Rose Lane') && !stored.includes(ASHA) && !stored.includes('Anita'));
    const bytes = (await models.HistoryMessage.find().lean())
      .map((message) => Buffer.from(message.body.buffer).toString('latin1'))
      .join();
    assert.ok(!bytes.includes('Rose Lane'));
    assert.equal(await models.HistoryUpload.countDocuments(), 0, 'the file is gone after the import');
  });
});

describe('In the chat', () => {
  it('shows old and live messages together in order, marked as ConvertWay history', async () => {
    const lead = await makeLead(ASHA);
    await makeChat(
      ASHA,
      [
        ['in', 'Live 1', later(10 * HOUR)],
        ['out', 'Live 2', later(12 * HOUR)],
      ],
      { lead },
    );
    await importFile([
      clearDate(),
      msg(ASHA, 'out', 'Old 2', later(HOUR), { status: 'Seen' }),
      msg(ASHA, 'in', 'Old 1', later(0)),
      msg(ASHA, 'campaign', 'Old 3', later(11 * HOUR), { status: 'failed', by: '' }),
      msg(ASHA, 'out', '<img src="https://cdn.example.com/a.jpg">', later(2 * HOUR), { status: 'expired' }),
    ]);
    const { messages } = await openChat(lead);
    assert.deepEqual(texts(messages), ['Old 1', 'Old 2', null, 'Live 1', 'Old 3', 'Live 2']);
    const [first, second, photo, live, campaign] = messages;
    assert.deepEqual(
      [first.origin, first.direction, first.status, first.at],
      ['history', 'in', 'received', later(0).toISOString()],
    );
    assert.deepEqual(
      [second.status, second.history.by, second.history.category, second.history.source],
      ['read', 'Anita Rao', 'chat', 'ConvertWay'],
    );
    assert.deepEqual(photo.history.files, [
      { kind: 'image', url: 'https://cdn.example.com/a.jpg', name: null },
    ]);
    assert.deepEqual([photo.type, photo.status, photo.history.status], ['image', null, 'expired']);
    assert.equal(live.origin, null);
    assert.deepEqual([campaign.status, campaign.history.category], ['failed', 'campaign']);

    // Old messages can't be reacted to or answered.
    const react = await admin.api
      .post(`/whatsapp/leads/${lead._id}/messages/${first.id}/reaction`)
      .send({ emoji: '👍' });
    assert.ok([404, 409].includes(react.status));
  });

  it('pages back through both without gaps or repeats', async () => {
    const lead = await makeLead(ASHA);
    const live = [];
    const old = [clearDate()];
    for (let i = 0; i < 70; i += 1) {
      live.push([i % 2 ? 'in' : 'out', `live ${i}`, later(i * 2 * MINUTE)]);
      // Every third one in the same second as a live message.
      old.push(msg(ASHA, i % 2 ? 'out' : 'in', `old ${i}`, later(i * 2 * MINUTE + (i % 3 ? MINUTE : 0))));
    }
    await makeChat(ASHA, live, { lead });
    await importFile(old);
    const seen = [];
    let before;
    for (let page = 0; page < 10; page += 1) {
      const data = await openChat(lead, { before });
      seen.unshift(...data.messages);
      if (!data.hasMore) break;
      before = data.messages[0].id;
    }
    assert.equal(seen.length, 140);
    assert.equal(new Set(seen.map((message) => message.id)).size, 140);
    assert.deepEqual(
      seen.map((message) => message.at),
      [...seen].map((message) => message.at).sort(),
    );
  });

  it('keeps the order of messages in the same second, for files listed either way', async () => {
    const burst = ['a1', 'b2', 'c3', 'd4'].map((text) => msg(ASHA, 'in', text, later(0)));
    const around = [msg(ASHA, 'in', 'first', later(-HOUR)), ...burst, msg(ASHA, 'in', 'last', later(HOUR))];
    const lead = await makeLead(ASHA);
    for (const rows of [
      [clearDate(), ...around],
      [...[...around].reverse(), clearDate()],
    ]) {
      const { id } = await importFile(rows);
      assert.deepEqual(texts((await openChat(lead)).messages), ['first', 'a1', 'b2', 'c3', 'd4', 'last']);
      await post(id, 'rollback');
    }
  });

  it('follows the lead’s own access rules', async () => {
    const owner = await server.signedIn({ role: 'sales-exec', name: 'Chat owner' });
    const other = await server.signedIn({ role: 'sales-exec', name: 'Someone else' });
    const { User } = await import('#modules/user/user.model.js');
    const ownerId = (await User.findOne({ name: 'Chat owner' }).lean())._id;
    const lead = await makeLead(ASHA, { assignedTo: ownerId });
    await importFile([clearDate(), msg(ASHA, 'in', 'Old question', later(0))]);
    assert.deepEqual(texts((await openChat(lead, {}, owner)).messages), ['Old question']);
    assert.equal((await other.api.get(`/whatsapp/leads/${lead._id}`)).status, 404);
  });
});

describe('People', () => {
  it('makes no lead for strangers; the history is there once they become one', async () => {
    await importFile([clearDate(), msg(BINA, 'in', 'Do you deliver to Pune?', later(0))]);
    assert.equal(await models.Lead.countDocuments(), 0);
    assert.equal(await models.WhatsAppConversation.countDocuments(), 0);

    const list = (await admin.api.get('/whatsapp/history/chats').query({ q: '98765 00002' })).body.data;
    assert.equal(list.chats.length, 1);
    assert.deepEqual([list.chats[0].lead, list.chats[0].messages, list.chats[0].incoming], [null, 1, 1]);
    const chat = (await admin.api.get(`/whatsapp/history/chats/${list.chats[0].id}`)).body.data;
    assert.deepEqual(texts(chat.messages), ['Do you deliver to Pune?']);

    const lead = await makeLead(BINA, { name: 'Bina Test' });
    assert.deepEqual(texts((await openChat(lead)).messages), ['Do you deliver to Pune?']);
  });

  it('finds the same person however the number is written', async () => {
    await importFile([
      clearDate(),
      msg('9876500001', 'in', 'one', later(0)),
      msg('+91 98765 00001', 'in', 'two', later(1000)),
      msg('919876500001', 'in', 'three', later(2000)),
    ]);
    const lead = await makeLead(ASHA);
    assert.deepEqual(texts((await openChat(lead)).messages), ['one', 'two', 'three']);
  });

  it('never mixes brands', async () => {
    const springfit = await makeLead(ASHA);
    const durfi = await makeLead(ASHA, { brand: 'durfi' });
    await makeChat(ASHA, [['in', 'Hello', later(0)]], { brand: 'durfi', lead: durfi });
    const rows = [clearDate(), msg(ASHA, 'in', 'Hello', later(0))];
    // The same words at the same time in Durfi's live chat are no duplicate for Springfit.
    const first = await importFile(rows);
    assert.equal(first.import.result.duplicateLive, 0);
    assert.deepEqual(texts((await openChat(springfit)).messages), ['Hello']);
    assert.deepEqual(
      (await openChat(durfi)).messages.map((message) => message.origin),
      [null],
    );

    // The same file for another brand is refused, whatever is confirmed.
    const second = await check(csv(rows), { brand: 'durfi' });
    assert.ok(second.import.warnings.some((warning) => warning.code === 'other_brand_file'));
    const refused = await post(second.id, 'start', { confirmWarnings: true }, 409);
    assert.equal(refused.code, 'HISTORY_OTHER_BRAND');
  });
});

describe('Duplicates', () => {
  const week = Array.from({ length: 30 }, (_item, i) =>
    msg(i % 2 ? ASHA : BINA, i % 3 ? 'in' : 'out', `Message ${i}`, later(i * HOUR)),
  );

  it('imports the same file twice without adding anything', async () => {
    const first = await importFile([clearDate(), ...week]);
    assert.equal(first.import.result.imported, 31);
    const second = await importFile([clearDate(), ...week]);
    assert.ok(second.import.warnings.some((warning) => warning.code === 'same_file'));
    assert.deepEqual([second.import.result.imported, second.import.result.duplicateFiles], [0, 31]);
    assert.equal(await models.HistoryMessage.countDocuments(), 31);
  });

  it('adds only what is new from an overlapping file, even with other formatting and status', async () => {
    await importFile([clearDate(), ...week.slice(0, 20)]);
    const overlap = week.slice(10).map((row) => ({ ...row, status: 'read', text: `<p>${row.text}</p>` }));
    const { import: item } = await importFile([clearDate(), ...overlap]);
    assert.deepEqual([item.result.imported, item.result.duplicateFiles], [10, 11]);
    assert.equal(await models.HistoryMessage.countDocuments(), 31);
  });

  it('keeps messages someone really sent twice', async () => {
    const rows = [
      clearDate(),
      msg(ASHA, 'in', 'Hello?', later(0)),
      msg(ASHA, 'in', 'Hello?', later(0)),
      msg(ASHA, 'in', 'Hello?', later(30_000)),
    ];
    const first = await importFile(rows);
    assert.deepEqual([first.import.result.imported, first.import.result.repeated], [4, 1]);
    assert.ok(first.issues.some((issue) => /Identical to an earlier row/.test(issue.message)));
    const second = await importFile([...rows, msg(BINA, 'in', 'New', later(0))]);
    assert.deepEqual([second.import.result.imported, second.import.result.duplicateFiles], [1, 4]);
  });

  it('skips what the CRM received itself, one for one', async () => {
    const lead = await makeLead(ASHA);
    await makeChat(
      ASHA,
      [
        ['in', 'Price please', later(0)],
        ['out', '*Rs 20,000*', later(MINUTE)],
        ['in', 'ok', later(2 * MINUTE)],
      ],
      { lead },
    );
    const { import: item } = await importFile([
      clearDate(),
      msg(ASHA, 'in', 'Price please', later(40_000)), // seconds apart: the same one
      msg(ASHA, 'out', '<b>Rs 20,000</b>', later(MINUTE)),
      msg(ASHA, 'in', 'ok', later(2 * MINUTE)),
      msg(ASHA, 'in', 'ok', later(2 * MINUTE + 20_000)), // a second "ok": one live "ok" answers for one
      msg(ASHA, 'out', 'ok', later(2 * MINUTE)), // the other side wrote it
    ]);
    assert.deepEqual([item.result.duplicateLive, item.result.imported, item.result.review], [3, 3, 0]);
    assert.deepEqual(texts((await openChat(lead)).messages), [
      'Price please',
      '*Rs 20,000*',
      'ok',
      'ok',
      'ok',
    ]);
  });

  it('puts unsure ones up for review and does what is decided', async () => {
    const lead = await makeLead(ASHA);
    await makeChat(
      ASHA,
      [
        ['in', 'Call me', later(0)],
        [
          'out',
          null,
          later(HOUR),
          { type: 'template', origin: 'other_app', template: { name: 'offer', language: 'en' } },
        ],
        ['out', 'Thank you for visiting our Pune store today', later(2 * HOUR)],
      ],
      { lead },
    );
    const {
      id,
      import: item,
      review,
    } = await importFile([
      clearDate(),
      msg(ASHA, 'in', 'Call me', later(8 * MINUTE)),
      msg(ASHA, 'campaign', 'Big offer this week', later(HOUR + 10_000)),
      msg(ASHA, 'out', 'Thank you for visiting our Pune store today. Reply STOP to opt out', later(2 * HOUR)),
    ]);
    assert.deepEqual([item.result.imported, item.result.review], [1, 3]);
    assert.deepEqual(Object.fromEntries(review.map(({ reason, count }) => [reason, count])), {
      time_apart: 1,
      no_text: 1,
      similar_text: 1,
    });
    assert.equal((await openChat(lead)).messages.length, 3, 'not shown until someone decides');

    const list = (await admin.api.get(`/whatsapp/history/imports/${id}/review`)).body.data;
    assert.equal(list.items.length, 3);
    const apart = list.items.find((entry) => entry.reason === 'time_apart');
    assert.deepEqual([apart.text, apart.live.text, apart.phone.includes('X')], ['Call me', 'Call me', true]);

    await post(id, 'review', { ids: [apart.id], decision: 'import' });
    await post(id, 'review', { reason: 'no_text', decision: 'skip' });
    const last = await post(id, 'review', { all: true, decision: 'skip' });
    assert.equal(last.decided, 1);
    assert.deepEqual(last.review, []);
    assert.equal((await openChat(lead)).messages.length, 4);
    await post(id, 'rollback');
    assert.equal(await models.HistoryMessage.countDocuments(), 0);
    assert.equal(await models.HistoryReview.countDocuments(), 0);
  });
});

describe('Rolling back', () => {
  it('takes out one import and only that', async () => {
    const lead = await makeLead(ASHA);
    await makeChat(ASHA, [['in', 'Live', later(50 * HOUR)]], { lead });
    await importFile([
      clearDate(),
      msg(ASHA, 'in', 'From file one', later(0)),
      msg(ASHA, 'in', 'In both', later(HOUR)),
    ]);
    const second = await importFile([
      clearDate(),
      msg(ASHA, 'in', 'In both', later(HOUR)),
      msg(ASHA, 'in', 'From file two', later(2 * HOUR)),
      msg(BINA, 'in', 'Only here', later(0)),
    ]);
    const { import: item } = await post(second.id, 'rollback');
    assert.deepEqual([item.status, item.removed], ['rolled_back', 2]);
    assert.deepEqual(texts((await openChat(lead)).messages), ['From file one', 'In both', 'Live']);
    const chats = await models.HistoryChat.find().lean();
    assert.deepEqual(
      chats.map((chat) => chat.messages).sort(),
      [1, 2],
      'counts are right and the empty chat is gone',
    );
    await post(second.id, 'rollback', {}, 409);
  });

  it('keeps messages that a later import’s file also had', async () => {
    const lead = await makeLead(ASHA);
    const first = await importFile([
      clearDate(),
      msg(ASHA, 'in', 'Only first', later(0)),
      msg(ASHA, 'in', 'In both', later(HOUR)),
    ]);
    const second = await importFile([clearDate(), msg(ASHA, 'in', 'In both', later(HOUR))]);
    await post(first.id, 'rollback');
    assert.deepEqual(texts((await openChat(lead)).messages), ['In both']);
    await post(second.id, 'rollback');
    assert.equal(await models.HistoryMessage.countDocuments(), 0);
    assert.equal(await models.HistoryChat.countDocuments(), 0);
  });

  it('can import the file again afterwards', async () => {
    const rows = [clearDate(), msg(ASHA, 'in', 'Again', later(0))];
    const first = await importFile(rows);
    await post(first.id, 'rollback');
    const second = await importFile(rows);
    assert.equal(second.import.result.imported, 2);
  });
});

describe('Big files, stops and restarts', () => {
  const many = (count) => [
    clearDate(),
    ...Array.from({ length: count }, (_item, i) =>
      msg(
        `9198${String(10_000_000 + (i % 400))}`,
        i % 2 ? 'in' : 'out',
        `Row ${i} ${'text '.repeat(200)}`,
        later(i * 1000),
      ),
    ),
  ];

  it('uploads in parts and imports everything', async () => {
    const file = csv(many(1500));
    assert.ok(Buffer.byteLength(file) > 2 * history.PART_BYTES);
    const { import: item } = await importFile(file);
    assert.equal(item.result.imported, 1501);
    assert.equal(await models.HistoryChat.countDocuments(), 401);
    assert.deepEqual([item.progress.done, item.progress.total], [1501, 1501]);
  });

  it('goes on after a restart without doubling or losing anything', async () => {
    const checked = await check(csv(many(1200)));
    await models.HistoryImport.updateOne({ _id: checked.id }, { $set: { status: 'importing' } });
    // The server goes down after the first chunk.
    const original = models.HistoryMessage.collection.insertMany;
    let calls = 0;
    const cut = mock.method(models.HistoryMessage.collection, 'insertMany', async function insert(...args) {
      calls += 1;
      const result = await original.apply(this, args);
      if (calls === 2) worker.stopHistoryImports();
      return result;
    });
    await worker.kickHistoryImports();
    cut.mock.restore();
    const stopped = await models.HistoryMessage.countDocuments();
    assert.ok(stopped > 0 && stopped < 1201, `cut off with ${stopped} in`);
    assert.equal((await models.HistoryImport.findById(checked.id).lean()).status, 'importing');

    worker.resumeHistoryImports();
    await worker.kickHistoryImports();
    const item = await models.HistoryImport.findById(checked.id).lean();
    assert.deepEqual([item.status, item.result.imported], ['completed', 1201]);
    assert.equal(await models.HistoryMessage.countDocuments(), 1201);
    const total = (await models.HistoryChat.find().lean()).reduce((sum, chat) => sum + chat.messages, 0);
    assert.equal(total, 1201);
  });

  it('can be stopped, continued and rolled back from half-way', async () => {
    const checked = await check(csv(many(1000)));
    const original = models.HistoryMessage.collection.insertMany;
    let stop = true;
    const press = mock.method(models.HistoryMessage.collection, 'insertMany', async function insert(...args) {
      const result = await original.apply(this, args);
      if (stop) {
        stop = false;
        await models.HistoryImport.updateOne({ _id: checked.id }, { $set: { status: 'stopped' } });
      }
      return result;
    });
    const halted = await post(checked.id, 'start');
    assert.equal(halted.import.status, 'stopped');
    assert.equal(await models.HistoryMessage.countDocuments(), 250);
    const done = await post(checked.id, 'start');
    press.mock.restore();
    assert.deepEqual([done.import.status, done.import.result.imported], ['completed', 1001]);
    await post(checked.id, 'rollback');
    assert.equal(await models.HistoryMessage.countDocuments(), 0);
  });

  it('won’t start when the database would get too full', async () => {
    const { config } = await import('#config/env.js');
    const checked = await check(csv(many(50)));
    const limit = config.whatsapp.history.maxDatabaseMb;
    config.whatsapp.history.maxDatabaseMb = 0;
    try {
      const refused = await post(checked.id, 'start', {}, 409);
      assert.equal(refused.code, 'HISTORY_STORAGE');
      assert.equal(await models.HistoryMessage.countDocuments(), 0);
    } finally {
      config.whatsapp.history.maxDatabaseMb = limit;
    }
  });

  it('removes the file when an import is cancelled, and logs each step', async () => {
    const checked = await check(csv(many(10)));
    const { import: item } = await post(checked.id, 'cancel');
    assert.equal(item.status, 'cancelled');
    assert.equal(await models.HistoryUpload.countDocuments(), 0);
    const { AuditLog } = await import('#modules/audit/audit-log.model.js');
    const stages = (await AuditLog.find({ targetId: checked.id }).sort({ createdAt: 1, _id: 1 }).lean()).map(
      (log) => log.changes.stage,
    );
    assert.deepEqual(stages, ['uploaded', 'cancelled']);
  });
});
