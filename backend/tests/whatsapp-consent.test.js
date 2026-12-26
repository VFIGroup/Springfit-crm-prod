/**
 * WhatsApp marketing consent (docs/whatsapp-audience.md, "Collecting consent"): versioned wording,
 * the consent request with two reply buttons in a chat, Meta's opt-out signals (STOP, error 131050,
 * user_preferences), opt-out and evidence-checked opt-in imports with a second person's approval,
 * analytics and history. Meta is faked (no network); every id, number and name here is made up.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const APP_SECRET = 'test-main-app-secret';
const BRANDS = ['springfit', 'durfi', 'serta', 'simmons', 'amore'];
const NUMBER = Object.fromEntries(BRANDS.map((brand, i) => [brand, `${i + 1}220002220002`]));
const ACCOUNT = Object.fromEntries(BRANDS.map((brand, i) => [brand, `${i + 1}880008880008`]));
const TOKEN = Object.fromEntries(BRANDS.map((brand) => [brand, `${brand}-portfolio-token-000000`]));
const pairs = (map) => BRANDS.map((brand) => `${brand}=${map[brand]}`).join(',');
const BASE = '/whatsapp/audience';

let server;
let m;
let cleared;
let sync;
let phoneFields;
let nameKeysFor;
let processInboundLeadsSoon;
let prompts;
let consentService;

let dev;
let importer;
let approver;
let viewer;

// ---- Fake Meta ----

let graphCalls;
let onSend;
let counter = 0;
const json = (status, value) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const realFetch = globalThis.fetch;

async function fakeGraph(input, init = {}) {
  const url = new URL(input);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  if (url.hostname !== 'graph.facebook.com') throw new Error(`Unexpected host ${url.hostname}`);
  const method = init.method ?? 'GET';
  const value = typeof init.body === 'string' ? JSON.parse(init.body) : null;
  const [, , id, edge] = url.pathname.split('/');
  const call = { id, edge, method, body: value };
  graphCalls.push(call);
  if (edge === 'messages') {
    if (value?.status === 'read') return json(200, { success: true });
    const answer = await onSend?.(call);
    if (answer) return answer;
    return json(200, { messaging_product: 'whatsapp', messages: [{ id: `wamid.out.${++counter}` }] });
  }
  if (!edge && url.searchParams.get('fields') === 'health_status') {
    return json(200, { health_status: { can_send_message: 'AVAILABLE', entities: [] }, id });
  }
  if (edge === 'message_templates') return json(200, { data: [] });
  return json(400, { error: { message: 'Unsupported request', code: 100 } });
}
const interactiveSends = () =>
  graphCalls.filter((call) => call.edge === 'messages' && call.body?.type === 'interactive');

const webhook = (field, value) => {
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field, value: { messaging_product: 'whatsapp', ...value } }] }],
  });
  const signature = createHmac('sha256', APP_SECRET).update(payload).digest('hex');
  return request(server.app)
    .post(`${API}/webhooks/whatsapp`)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', `sha256=${signature}`)
    .send(payload);
};
const inbound = (brand, phone, message) =>
  webhook('messages', {
    metadata: { phone_number_id: NUMBER[brand] },
    contacts: [{ profile: { name: 'Test Person' }, wa_id: phone.slice(1) }],
    messages: [{ from: phone.slice(1), timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
  });
const incoming = (brand, phone, text, id = `wamid.in.${++counter}`) =>
  inbound(brand, phone, { id, type: 'text', text: { body: text } });
const tap = (brand, phone, buttonId, id = `wamid.tap.${++counter}`) =>
  inbound(brand, phone, {
    id,
    type: 'interactive',
    interactive: { type: 'button_reply', button_reply: { id: buttonId, title: 'Tap' } },
  });
const statuses = (brand, list) =>
  webhook('messages', { metadata: { phone_number_id: NUMBER[brand] }, statuses: list });
const preferences = (brand, list) =>
  webhook('user_preferences', {
    metadata: { phone_number_id: NUMBER[brand] },
    contacts: list.map((item) => ({ wa_id: item.wa_id, profile: { name: 'Test Person' } })),
    user_preferences: list,
  });

/** Waits until the queue worker has handled a message. */
async function processed(id) {
  for (let i = 0; i < 200; i += 1) {
    await processInboundLeadsSoon();
    const item = await m.InboundLead.findOne({ externalId: id }).lean();
    if (item?.status === 'done') return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`message ${id} was not processed`);
}

// ---- Data ----

let phones = 0;
const nextPhone = () => `+9196${String(10_000_000 + ++phones)}`;
const hashOf = (phone) => phoneFields(phone).phoneHash;
const contactOf = (brand, phone) => m.AudienceContact.findOne({ brand, phoneHash: hashOf(phone) }).lean();
const consentOf = async (brand, phone) => (await contactOf(brand, phone))?.consent?.status ?? null;

/** A person who wrote to the brand just now: a lead with an open chat. */
async function chatting(brand, text = 'Hi, price of the ortho mattress?') {
  const phone = nextPhone();
  const id = `wamid.first.${++counter}`;
  await incoming(brand, phone, text, id);
  await processed(id);
  const lead = await m.Lead.findOne({ brand, phoneHash: hashOf(phone) }).lean();
  assert.ok(lead, 'the chat became a lead');
  await sync.syncPhones([lead.phoneHash]);
  return { phone, lead, leadId: String(lead._id) };
}

/** A lead (no chat) with an audience contact. */
async function person(brand, name = 'Demo Person') {
  const phone = nextPhone();
  await m.Lead.create({
    name,
    nameKeys: nameKeysFor(name),
    ...phoneFields(phone),
    brand,
    source: 'meta',
    status: 'new',
    receivedAt: new Date(),
    lastEnquiryAt: new Date(),
  });
  await sync.syncPhones([hashOf(phone)]);
  return phone;
}

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body.data;
};

const BUTTON_WORDING = {
  channel: 'whatsapp_button',
  yesLabel: 'Yes, send offers',
  noLabel: 'No thanks',
};
const buttonWording = async (brand, label) =>
  ok(
    await dev.api.post(`${BASE}/consent/wordings`, {
      ...BUTTON_WORDING,
      brand,
      text: `Would you like ${label} offers and news on WhatsApp? You can reply STOP at any time to opt out.`,
    }),
    201,
  );

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: APP_SECRET,
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_ACCESS_TOKEN: 'main-system-user-token-000000',
      WHATSAPP_NUMBER_BRANDS: BRANDS.map((brand) => `${NUMBER[brand]}=${brand}`).join(','),
      WHATSAPP_WABA_ID: '9990009990009',
      WHATSAPP_BRAND_TOKENS: pairs(TOKEN),
      WHATSAPP_BRAND_APP_SECRETS: BRANDS.map((brand) => `${brand}=${brand}-app-secret-0000000000`).join(','),
      WHATSAPP_SENDING_MODES: BRANDS.map((brand) => `${brand}=independent`).join(','),
      WHATSAPP_OUTBOUND_NUMBERS: pairs(NUMBER),
      WHATSAPP_MESSAGING_ACCOUNTS: pairs(ACCOUNT),
    },
  });
  const modules = await Promise.all([
    import('#modules/lead/lead.model.js'),
    import('#modules/whatsapp/whatsapp.model.js'),
    import('#modules/whatsapp/send-status.model.js'),
    import('#modules/audience/audience.model.js'),
    import('#modules/audience/consent.model.js'),
    import('#modules/integration/inbound-lead.model.js'),
  ]);
  m = Object.assign({}, server.models, ...modules);
  cleared = modules.flatMap((module) => Object.values(module).filter((item) => item?.modelName));
  sync = await import('#modules/audience/audience.sync.js');
  ({ phoneFields, nameKeysFor } = await import('#utils/contact.js'));
  ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
  prompts = await import('#modules/audience/consent-prompt.service.js');
  consentService = await import('#modules/audience/consent.service.js');
  await Promise.all(cleared.map((model) => model.init()));
  mock.method(globalThis, 'fetch', fakeGraph);

  const role = (slug, permissions) =>
    m.Role.create({ slug, name: slug, description: 'Test role', scope: 'all', permissions });
  await role('consent-importer', ['audience.view', 'audience.consent.import']);
  await role('consent-approver', ['audience.view', 'audience.consent.approve']);
  await role('audience-viewer', ['audience.view']);
  dev = await server.signedIn({ role: 'super-admin', name: 'Dev Person' });
  importer = await server.signedIn({ role: 'consent-importer', name: 'Ira Importer' });
  approver = await server.signedIn({ role: 'consent-approver', name: 'Anil Approver' });
  viewer = await server.signedIn({ role: 'audience-viewer', name: 'Vik Viewer' });
});

beforeEach(async () => {
  graphCalls = [];
  onSend = null;
  await Promise.all(cleared.map((model) => model.collection.deleteMany({})));
});

after(async () => {
  await server?.stop();
});

describe('Consent wording and settings', () => {
  it('checks wording, keeps every version, and only consent managers change it', async () => {
    const bad = await dev.api.post(`${BASE}/consent/wordings`, {
      ...BUTTON_WORDING,
      brand: 'serta',
      text: 'Do you want offers from us? Tap a button below to let us know.',
    });
    assert.equal(bad.status, 400);
    const stopButton = await dev.api.post(`${BASE}/consent/wordings`, {
      ...BUTTON_WORDING,
      noLabel: 'STOP',
      brand: 'serta',
      text: 'Would you like Serta offers on WhatsApp? Reply STOP at any time to opt out.',
    });
    assert.equal(stopButton.status, 400);
    const metaNoKey = await dev.api.post(`${BASE}/consent/wordings`, {
      brand: 'serta',
      channel: 'meta_lead_form',
      text: 'Yes, Serta may send me offers on WhatsApp. I can reply STOP to opt out.',
    });
    assert.equal(metaNoKey.status, 400);
    const notAllowed = await viewer.api.post(`${BASE}/consent/wordings`, {
      ...BUTTON_WORDING,
      brand: 'serta',
      text: 'Would you like Serta offers on WhatsApp? Reply STOP at any time to opt out.',
    });
    assert.equal(notAllowed.status, 403);

    const first = (await buttonWording('serta', 'Serta')).wording;
    assert.equal(first.version, 1);
    const second = (await buttonWording('serta', 'Serta India')).wording;
    assert.equal(second.version, 2);
    const list = ok(await dev.api.get(`${BASE}/consent/wordings?brand=serta`)).wordings;
    const byVersion = Object.fromEntries(list.map((item) => [item.version, item.status]));
    assert.deepEqual(byVersion, { 1: 'retired', 2: 'active' });
    // Saved wording never changes: a new version is the only way.
    await assert.rejects(
      () => m.AudienceConsentWording.updateOne({ _id: first.id }, { $set: { text: 'changed' } }),
      /can't be changed|can’t be changed/,
    );
  });

  it('automatic requests are off by default and need wording before they can be turned on', async () => {
    const { settings } = ok(await dev.api.get(`${BASE}/consent/settings`));
    assert.equal(settings.length, 5);
    assert.ok(settings.every((item) => item.autoPrompts === false && item.manualPrompts === true));

    const refused = await dev.api.patch(`${BASE}/consent/settings/durfi`, { autoPrompts: true });
    assert.equal(refused.body.code, 'CONSENT_WORDING_MISSING');
    await buttonWording('durfi', 'Durfi');
    ok(await dev.api.patch(`${BASE}/consent/settings/durfi`, { autoPrompts: true, cooldownDays: 14 }));
    assert.equal(
      (await viewer.api.patch(`${BASE}/consent/settings/durfi`, { autoPrompts: false })).status,
      403,
    );

    // Switched off, the automatic run sends nothing; on, it asks a quiet chat staff answered.
    await m.AudienceConsentSettings.updateOne({ brand: 'durfi' }, { $set: { autoPrompts: false } });
    const { leadId } = await chatting('durfi');
    ok(await dev.api.post(`/whatsapp/leads/${leadId}/messages`, { text: 'Sending the price list now' }), 201);
    const later = new Date(Date.now() + 20 * 60_000);
    await prompts.runAutoPrompts(later);
    assert.equal(interactiveSends().length, 0);
    await m.AudienceConsentSettings.updateOne({ brand: 'durfi' }, { $set: { autoPrompts: true } });
    await prompts.runAutoPrompts(later);
    assert.equal(interactiveSends().length, 1);
    const prompt = await m.AudienceConsentPrompt.findOne({ brand: 'durfi' }).lean();
    assert.equal(prompt.auto, true);
    await prompts.runAutoPrompts(later);
    assert.equal(interactiveSends().length, 1, 'asked once');
  });
});

describe('Asking for consent in a chat', () => {
  it('sends the brand’s wording with two buttons; Yes records structured evidence', async () => {
    const { phone, leadId } = await chatting('springfit');
    const url = `/whatsapp/leads/${leadId}/consent`;
    assert.equal(ok(await dev.api.get(url)).reason, 'no_wording');
    assert.equal((await dev.api.post(url, {})).body.code, 'CONSENT_REQUEST_UNAVAILABLE');

    const { wording } = await buttonWording('springfit', 'Springfit');
    const status = ok(await dev.api.get(url));
    assert.equal(status.canAsk, true);
    assert.equal(status.consent.status, 'unknown');
    ok(await dev.api.post(url, {}), 201);
    const [sent] = interactiveSends();
    assert.equal(sent.id, NUMBER.springfit, 'from the brand’s own number');
    assert.equal(sent.body.interactive.body.text, wording.text);
    const buttons = sent.body.interactive.action.buttons.map((button) => button.reply);
    assert.match(buttons[0].id, /^consent\.yes\.[a-f\d]{24}$/);
    // A second request while the first is waiting is refused.
    assert.equal(ok(await dev.api.get(url)).reason, 'pending');

    // Another person tapping this button changes nothing for anyone.
    const stranger = nextPhone();
    await tap('springfit', stranger, buttons[0].id, 'wamid.tap.stranger');
    await processed('wamid.tap.stranger');
    assert.notEqual(await consentOf('springfit', stranger), 'opted_in');

    await tap('springfit', phone, buttons[0].id, 'wamid.tap.yes');
    await processed('wamid.tap.yes');
    const contact = await contactOf('springfit', phone);
    assert.equal(contact.consent.status, 'opted_in');
    assert.equal(contact.consent.source, 'whatsapp_button');
    assert.equal(contact.consent.wordingVersion, 1);
    assert.ok(contact.consent.capturedAt);
    assert.match(contact.consent.reference, /^wamid\.tap\.yes|consent-prompt:/);
    const event = await m.AudienceConsentEvent.findOne({ contact: contact._id, to: 'opted_in' }).lean();
    assert.equal(event.wordingText, wording.text);
    assert.equal(event.channel, 'whatsapp_button');
    const prompt = await m.AudienceConsentPrompt.findOne({ phoneHash: hashOf(phone) }).lean();
    assert.equal(prompt.status, 'answered_yes');
    // Tapping No afterwards: the first answer counts.
    await tap('springfit', phone, buttons[1].id, 'wamid.tap.no.late');
    await processed('wamid.tap.no.late');
    assert.equal(await consentOf('springfit', phone), 'opted_in');
    assert.equal(ok(await dev.api.get(url)).reason, 'opted_in');
  });

  it('No is remembered and changes nothing; an expired request does not count', async () => {
    await buttonWording('serta', 'Serta');
    const first = await chatting('serta');
    ok(await dev.api.post(`/whatsapp/leads/${first.leadId}/consent`, {}), 201);
    const noId = interactiveSends()[0].body.interactive.action.buttons[1].reply.id;
    await tap('serta', first.phone, noId, 'wamid.tap.no');
    await processed('wamid.tap.no');
    const declined = await contactOf('serta', first.phone);
    assert.equal(declined.consent.status, 'unknown');
    assert.ok(declined.consent.declinedAt);

    const second = await chatting('serta');
    ok(await dev.api.post(`/whatsapp/leads/${second.leadId}/consent`, {}), 201);
    const yesId = interactiveSends()[1].body.interactive.action.buttons[0].reply.id;
    await m.AudienceConsentPrompt.collection.updateOne(
      { phoneHash: hashOf(second.phone) },
      { $set: { validUntil: new Date(Date.now() - 1000) } },
    );
    await tap('serta', second.phone, yesId, 'wamid.tap.late');
    await processed('wamid.tap.late');
    assert.equal(await consentOf('serta', second.phone), 'unknown');
    const prompt = await m.AudienceConsentPrompt.findOne({ phoneHash: hashOf(second.phone) }).lean();
    assert.equal(prompt.outcome, 'expired');
  });

  it('only while the chat is open, and someone who opted out only after staff confirm they asked', async () => {
    await buttonWording('amore', 'Amore');
    const { phone, leadId } = await chatting('amore');
    const url = `/whatsapp/leads/${leadId}/consent`;
    await incoming('amore', phone, 'STOP', 'wamid.stop.amore');
    assert.equal(await consentOf('amore', phone), 'opted_out');
    const status = ok(await dev.api.get(url));
    assert.equal(status.needsResubscribeConfirm, true);
    assert.equal((await dev.api.post(url, {})).body.code, 'CONSENT_RESUBSCRIBE_CONFIRM');

    // The window closes 24 hours after their last message.
    await m.WhatsAppConversation.updateMany(
      { brand: 'amore' },
      { $set: { lastInboundAt: new Date(Date.now() - 25 * 3_600_000) } },
    );
    assert.equal(ok(await dev.api.get(url)).reason, 'window_closed');
    assert.equal(interactiveSends().length, 0);
  });

  it('a STOP after a request beats a later Yes on that old request', async () => {
    await buttonWording('durfi', 'Durfi');
    const { phone, leadId } = await chatting('durfi');
    await incoming('durfi', phone, 'stop', 'wamid.stop.first');
    await incoming('durfi', phone, 'Actually I do want offers', 'wamid.back');
    await processed('wamid.back');
    ok(await dev.api.post(`/whatsapp/leads/${leadId}/consent`, { resubscribeRequest: true }), 201);
    const yesId = interactiveSends()[0].body.interactive.action.buttons[0].reply.id;
    // They send STOP again before tapping: the request predates this opt-out.
    await incoming('durfi', phone, 'STOP', 'wamid.stop.second');
    await tap('durfi', phone, yesId, 'wamid.tap.stale');
    await processed('wamid.tap.stale');
    assert.equal(await consentOf('durfi', phone), 'opted_out');
    const refused = await m.AudienceConsentEvent.findOne({
      reference: /wamid|consent/,
      outcome: { $ne: null },
    });
    assert.ok(refused, 'the refused opt-in is in the history');
  });
});

describe('Meta’s opt-out signals', () => {
  it('error 131050 on a chat message opts the person out once, and is the same signal as in campaigns', async () => {
    const { phone, leadId } = await chatting('simmons');
    await consentService.recordOptIn({
      brand: 'simmons',
      e164: phone,
      source: 'website_form',
      reference: 'website:test',
    });
    ok(await dev.api.post(`/whatsapp/leads/${leadId}/messages`, { text: 'Here is the price list' }), 201);
    const message = await m.WhatsAppMessage.findOne({ direction: 'out' }).sort({ _id: -1 }).lean();
    const failed = {
      id: message.waMessageId,
      status: 'failed',
      timestamp: String(Math.floor(Date.now() / 1000)),
      recipient_id: phone.slice(1),
      errors: [{ code: 131050, title: 'Unable to deliver the message' }],
    };
    ok(await statuses('simmons', [failed]));
    ok(await statuses('simmons', [failed]));
    assert.equal(await consentOf('simmons', phone), 'opted_out');
    const contact = await contactOf('simmons', phone);
    assert.equal(contact.consent.source, 'whatsapp_preference');
    const events = await m.AudienceConsentEvent.find({ contact: contact._id, to: 'opted_out' }).lean();
    assert.equal(events.length, 1, 'once, however often Meta repeats it');
    assert.equal(events[0].waMessageId, `pref.${message.waMessageId}`);
  });

  it('other failures (131049, 130472, 131026) are not opt-outs', async () => {
    const { phone, leadId } = await chatting('simmons');
    ok(await dev.api.post(`/whatsapp/leads/${leadId}/messages`, { text: 'Hello again' }), 201);
    const message = await m.WhatsAppMessage.findOne({ direction: 'out' }).sort({ _id: -1 }).lean();
    for (const code of [131049, 130472, 131026]) {
      ok(
        await statuses('simmons', [
          {
            id: message.waMessageId,
            status: 'failed',
            timestamp: String(Math.floor(Date.now() / 1000)),
            recipient_id: phone.slice(1),
            errors: [{ code }],
          },
        ]),
      );
    }
    assert.notEqual(await consentOf('simmons', phone), 'opted_out');
  });

  it('user_preferences: stop opts out; resume is noted but is not consent', async () => {
    const phone = await person('springfit');
    await consentService.recordOptIn({
      brand: 'springfit',
      e164: phone,
      source: 'website_form',
      reference: 'website:test',
    });
    const at = Math.floor(Date.now() / 1000);
    const pref = (value, timestamp) => ({
      wa_id: phone.slice(1),
      detail: 'User requested to stop marketing messages',
      category: 'marketing_messages',
      value,
      timestamp,
    });
    ok(await preferences('springfit', [pref('stop', at)]));
    assert.equal(await consentOf('springfit', phone), 'opted_out');
    ok(await preferences('springfit', [pref('resume', at + 60)]));
    assert.equal(await consentOf('springfit', phone), 'opted_out', 'resume is not consent');
    const history = await m.AudienceConsentEvent.find({ brand: 'springfit' }).sort({ at: 1 }).lean();
    assert.ok(history.some((event) => /resum/i.test(`${event.evidence} ${event.outcome}`)));
    // Another category, or another brand's number: ignored.
    const other = await person('serta');
    ok(await preferences('serta', [{ ...pref('stop', at), wa_id: other.slice(1), category: 'other_thing' }]));
    assert.notEqual(await consentOf('serta', other), 'opted_out');
  });

  it('“Unsubscribe from Promos” quick-reply taps are a STOP', async () => {
    const phone = await person('durfi');
    await inbound('durfi', phone, {
      id: 'wamid.unsub.button',
      type: 'button',
      button: { text: 'Unsubscribe from Promos', payload: 'Unsubscribe from Promos' },
    });
    assert.equal(await consentOf('durfi', phone), 'opted_out');
  });
});

describe('Consent imports', () => {
  async function upload(user, body, rows) {
    const { import: created } = ok(
      await user.api.post(`${BASE}/consent/imports`, {
        origin: 'ConvertWay',
        fileName: 'export.csv',
        totalRows: rows.length,
        ...body,
      }),
      201,
    );
    const checked = ok(await user.api.post(`${BASE}/consent/imports/${created.id}/rows`, { rows }));
    return { id: created.id, checked };
  }

  it('an opt-out file applies straight away and nothing undoes it', async () => {
    const known = await person('serta');
    await consentService.recordOptIn({
      brand: 'serta',
      e164: known,
      source: 'website_form',
      reference: 'website:test',
    });
    const fresh = nextPhone();
    const { id, checked } = await upload(importer, { kind: 'opt_out', brand: 'serta' }, [
      { rowNumber: 1, phone: known, at: '2026-11-02', note: 'Replied STOP' },
      { rowNumber: 2, phone: fresh, at: '02/11/2026' },
      { rowNumber: 3, phone: known },
      { rowNumber: 4, phone: 'not a phone' },
    ]);
    assert.deepEqual(
      checked.rows.map((row) => row.status),
      ['valid', 'valid', 'duplicate', 'invalid'],
    );
    const done = ok(await importer.api.post(`${BASE}/consent/imports/${id}/submit`)).import;
    assert.equal(done.status, 'completed');
    assert.equal(done.counts.applied, 2);
    assert.equal(await consentOf('serta', known), 'opted_out');
    assert.equal(await consentOf('serta', fresh), 'opted_out', 'numbers not in the CRM are kept out too');
    const contact = await contactOf('serta', known);
    assert.equal(contact.consent.source, 'optout_import');
    assert.equal(new Date(contact.consent.capturedAt).toISOString().slice(0, 10), '2026-11-01');

    // A later form tick does not reverse it.
    const later = await consentService.recordOptIn({
      brand: 'serta',
      e164: known,
      source: 'website_form',
      reference: 'website:later',
    });
    assert.equal(later.outcome, 'kept_opted_out');
    assert.equal(await consentOf('serta', known), 'opted_out');
  });

  it('an opt-in file needs evidence on every row and a second person’s approval', async () => {
    const goodWording = 'I agree to receive Simmons offers on WhatsApp. Reply STOP to opt out.';
    const optedOut = await person('simmons');
    await incoming('simmons', optedOut, 'STOP', 'wamid.stop.import');
    const good = nextPhone();
    const raceLater = nextPhone();
    const recent = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
    const row = (rowNumber, phone, extra = {}) => ({
      rowNumber,
      phone,
      at: recent,
      method: 'checkout_checkbox',
      wording: goodWording,
      preTicked: 'no',
      reference: `order-${rowNumber}`,
      ...extra,
    });
    const { id, checked } = await upload(importer, { kind: 'opt_in', brand: 'simmons' }, [
      row(1, good),
      row(2, raceLater),
      row(3, optedOut),
      row(4, nextPhone(), { at: '' }),
      row(5, nextPhone(), { at: '2031-01-01' }),
      row(6, nextPhone(), { preTicked: 'yes' }),
      row(7, nextPhone(), { wording: 'I agree to receive Simmons offers by SMS.' }),
      row(8, nextPhone(), { method: 'purchase' }),
      row(9, nextPhone(), { at: '2020-01-01' }),
      row(10, '+911123456789'),
    ]);
    assert.deepEqual(
      checked.rows.map((item) => item.status),
      [
        'valid',
        'valid',
        'blocked',
        'invalid',
        'invalid',
        'invalid',
        'invalid',
        'invalid',
        'invalid',
        'invalid',
      ],
    );
    assert.match(checked.rows[5].problems.join(), /pre-ticked/);

    const submitted = ok(await importer.api.post(`${BASE}/consent/imports/${id}/submit`)).import;
    assert.equal(submitted.status, 'awaiting_approval');
    assert.equal(await consentOf('simmons', good), null, 'nothing applied before approval');

    // Approval: never by the uploader; approvers can't upload.
    assert.equal((await importer.api.post(`${BASE}/consent/imports/${id}/approve`, {})).status, 403);
    const ownImport = await upload(dev, { kind: 'opt_in', brand: 'simmons' }, [row(1, nextPhone())]);
    ok(await dev.api.post(`${BASE}/consent/imports/${ownImport.id}/submit`));
    assert.equal(
      (await dev.api.post(`${BASE}/consent/imports/${ownImport.id}/approve`, {})).body.code,
      'APPROVE_OWN_IMPORT',
    );
    assert.equal(
      (
        await approver.api.post(`${BASE}/consent/imports`, {
          kind: 'opt_in',
          brand: 'simmons',
          origin: 'X',
          fileName: 'x.csv',
          totalRows: 1,
        })
      ).status,
      403,
    );

    // They send STOP while the file waits: the STOP wins.
    await incoming('simmons', raceLater, 'STOP', 'wamid.stop.waiting');
    const applied = ok(
      await approver.api.post(`${BASE}/consent/imports/${id}/approve`, { note: 'Checked' }),
    ).import;
    assert.equal(applied.status, 'completed');
    assert.equal(await consentOf('simmons', good), 'opted_in');
    assert.equal(await consentOf('simmons', raceLater), 'opted_out');
    assert.equal(await consentOf('simmons', optedOut), 'opted_out');
    const contact = await contactOf('simmons', good);
    assert.equal(contact.consent.source, 'consent_import');
    assert.equal(contact.consent.channel, 'import:checkout_checkbox');
    assert.equal(contact.consent.reference, 'ConvertWay:order-1');
    const event = await m.AudienceConsentEvent.findOne({ contact: contact._id }).lean();
    assert.equal(event.wordingText, goodWording);
    const rows = ok(await approver.api.get(`${BASE}/consent/imports/${id}`)).rows;
    assert.equal(rows.find((item) => item.rowNumber === 2).outcome, 'skipped_opted_out');

    // Rejecting needs a reason; the other file is rejected and applies nothing.
    assert.equal((await approver.api.post(`${BASE}/consent/imports/${ownImport.id}/reject`, {})).status, 400);
    const rejected = ok(
      await approver.api.post(`${BASE}/consent/imports/${ownImport.id}/reject`, { note: 'No source file' }),
    ).import;
    assert.equal(rejected.status, 'rejected');
  });

  it('the CSV templates name the evidence columns', async () => {
    const res = await importer.api.get(`${BASE}/consent/imports/sample.csv?kind=opt_in`);
    assert.equal(res.status, 200);
    assert.match(res.text.split('\n')[0], /mobile number/i);
    assert.match(res.text.split('\n')[0], /words they agreed to/i);
    assert.match(res.text, /98765 43210/, 'the sample number is the usual made-up one');
  });
});

describe('Consent reports', () => {
  it('analytics and history show evidence only to people who handle consent', async () => {
    await buttonWording('durfi', 'Durfi');
    const { phone, leadId } = await chatting('durfi');
    ok(await dev.api.post(`/whatsapp/leads/${leadId}/consent`, {}), 201);
    const yesId = interactiveSends()[0].body.interactive.action.buttons[0].reply.id;
    await tap('durfi', phone, yesId, 'wamid.tap.report');
    await processed('wamid.tap.report');
    const stopper = await person('durfi');
    await incoming('durfi', stopper, 'STOP', 'wamid.stop.report');

    const full = ok(await dev.api.get(`${BASE}/consent/analytics?brand=durfi&days=7`));
    assert.equal(full.evidence, true);
    assert.equal(full.optIns.find((row) => row.source === 'whatsapp_button').count, 1);
    assert.equal(full.optOuts.find((row) => row.source === 'whatsapp_stop').count, 1);
    assert.equal(full.prompts.sent, 1);
    assert.equal(full.prompts.yes, 1);
    assert.equal(full.series.length, 7);

    const limited = ok(await viewer.api.get(`${BASE}/consent/analytics?brand=durfi`));
    assert.equal(limited.evidence, false);
    assert.equal((await viewer.api.get(`${BASE}/consent/events`)).status, 403);
    assert.equal((await viewer.api.get(`${BASE}/consent/events.csv`)).status, 403);

    const events = ok(await dev.api.get(`${BASE}/consent/events?brand=durfi&kind=consent`)).events;
    assert.ok(events.some((event) => event.to === 'opted_in' && event.wordingVersion === 1));
    const csv = await dev.api.get(`${BASE}/consent/events.csv?brand=durfi`);
    assert.equal(csv.status, 200);
    assert.ok(!csv.text.includes(phone.slice(-10)), 'the report masks numbers');
    const audit = await m.AuditLog.findOne({ action: 'audience.export' }).sort({ _id: -1 }).lean();
    assert.ok(audit, 'the export is audited');
    const requests = ok(await dev.api.get(`${BASE}/consent/prompts?brand=durfi`)).prompts;
    assert.equal(requests[0].status, 'answered_yes');
  });
});
