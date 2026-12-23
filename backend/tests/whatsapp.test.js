/**
 * WhatsApp (Cloud API): the webhook, chats becoming leads, replying from the CRM, ticks, files,
 * templates and who can see what. Meta's API is faked; numbers are made up.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const APP_SECRET = 'test-app-secret';
const VERIFY_TOKEN = 'whatsapp-verify-token-123456';
const SPRINGFIT_NUMBER = '1110001110001';
const DURFI_NUMBER = '2220002220002';
const UNMAPPED_NUMBER = '3330003330003';
const WABA_ID = '9990009990009';
const WEBHOOK = `${API}/webhooks/whatsapp`;
const HOUR = 60 * 60 * 1000;

let server;
let Lead;
let InboundLead;
let WhatsAppConversation;
let WhatsAppMessage;
let processInboundLeadsSoon;
let resetTemplateCache;

// ---- Fake Graph API ----

let graphCalls;
let sendFailure;
let outCounter = 0;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

const TEMPLATES = [
  {
    name: 'follow_up',
    language: 'en',
    status: 'APPROVED',
    category: 'UTILITY',
    components: [
      { type: 'BODY', text: 'Hi {{1}}, thanks for asking about {{2}}. Can we call you today?' },
      { type: 'FOOTER', text: 'Springfit' },
    ],
  },
  {
    name: 'offer_with_photo',
    language: 'en',
    status: 'APPROVED',
    components: [
      { type: 'HEADER', format: 'IMAGE' },
      { type: 'BODY', text: 'Our sale is on' },
    ],
  },
  { name: 'draft', language: 'en', status: 'PENDING', components: [{ type: 'BODY', text: 'Not yet' }] },
];

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const realFetch = globalThis.fetch;

async function fakeGraph(input, init = {}) {
  const url = new URL(input);
  // The test's own calls to the API (live stream) go through.
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
  graphCalls.push({ url, method: init.method ?? 'GET', body, headers: init.headers ?? {} });
  if (url.hostname === 'lookaside.fbsbx.com') return new Response(JPEG, { status: 200 });

  const [, , id, edge] = url.pathname.split('/');
  if (edge === 'messages') {
    if (sendFailure) return json(400, { error: sendFailure });
    if (body?.status === 'read') return json(200, { success: true });
    return json(200, { messaging_product: 'whatsapp', messages: [{ id: `wamid.out.${++outCounter}` }] });
  }
  if (edge === 'media') return json(200, { id: 'uploaded-media-1' });
  if (id === WABA_ID && edge === 'message_templates') return json(200, { data: TEMPLATES });
  if (/^media-/.test(id)) {
    return json(200, {
      url: `https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=${id}`,
      mime_type: 'image/jpeg',
      file_size: JPEG.length,
    });
  }
  return json(400, { error: { message: 'Unsupported request', code: 100 } });
}

// ---- Webhook payloads ----

let messageCounter = 0;
let phoneCounter = 0;
const nextPhone = () => `9198765${String(43000 + ++phoneCounter).padStart(5, '0')}`;

/** A webhook body with one incoming message. */
function incoming({
  from,
  number = SPRINGFIT_NUMBER,
  name = 'Priya Sharma',
  at = new Date(),
  id,
  ...message
}) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: WABA_ID,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550000000', phone_number_id: number },
              contacts: [{ profile: { name }, wa_id: from }],
              messages: [
                {
                  from,
                  id: id ?? `wamid.in.${++messageCounter}`,
                  timestamp: String(Math.floor(at.getTime() / 1000)),
                  type: 'text',
                  text: { body: 'Hi, I want a king size mattress' },
                  ...message,
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function statusUpdate(waMessageId, status, extra = {}) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: WABA_ID,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: SPRINGFIT_NUMBER },
              statuses: [{ id: waMessageId, status, timestamp: '1', recipient_id: '1', ...extra }],
            },
          },
        ],
      },
    ],
  };
}

function post(payload, { secret = APP_SECRET } = {}) {
  const body = JSON.stringify(payload);
  const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  return request(server.app)
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', signature)
    .send(body);
}

/** Posts a message and waits until the worker has added it. */
async function receive(payload) {
  const id = payload.entry[0].changes[0].value.messages[0].id;
  const res = await post(payload);
  assert.equal(res.status, 200);
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    await processInboundLeadsSoon();
    const item = await InboundLead.findOne({ externalId: id }).lean();
    if (item && item.status !== 'pending' && item.status !== 'processing') return item;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const item = await InboundLead.findOne({ externalId: id }).lean();
  throw new Error(`message not processed: ${JSON.stringify(item?.error ?? item?.status ?? 'not queued')}`);
}

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: APP_SECRET,
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: VERIFY_TOKEN,
      WHATSAPP_ACCESS_TOKEN: 'whatsapp-system-user-token',
      WHATSAPP_NUMBER_BRANDS: `${SPRINGFIT_NUMBER}=springfit, ${DURFI_NUMBER}=durfi`,
      WHATSAPP_WABA_ID: WABA_ID,
      WHATSAPP_BRAND_TOKENS: 'durfi=durfi-portfolio-token-1234567890',
      WHATSAPP_BRAND_APP_SECRETS: 'durfi=durfi-app-secret-1234567890',
    },
  });
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ InboundLead } = await import('#modules/integration/inbound-lead.model.js'));
  ({ WhatsAppConversation, WhatsAppMessage } = await import('#modules/whatsapp/whatsapp.model.js'));
  ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
  ({ resetTemplateCache } = await import('#modules/whatsapp/whatsapp.service.js'));
  await Promise.all([Lead.init(), InboundLead.init(), WhatsAppConversation.init(), WhatsAppMessage.init()]);
  mock.method(globalThis, 'fetch', fakeGraph);
});

beforeEach(async () => {
  graphCalls = [];
  sendFailure = null;
  resetTemplateCache();
  await Promise.all([
    Lead.deleteMany({}),
    InboundLead.deleteMany({}),
    WhatsAppConversation.deleteMany({}),
    WhatsAppMessage.deleteMany({}),
  ]);
});

after(async () => {
  await server?.stop();
});

describe('WhatsApp webhook', () => {
  it('answers the verification challenge only with the right token', async () => {
    const ok = await request(server.app)
      .get(WEBHOOK)
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY_TOKEN, 'hub.challenge': '4242' });
    assert.equal(ok.status, 200);
    assert.equal(ok.text, '4242');
    const wrong = await request(server.app)
      .get(WEBHOOK)
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'not-the-token-000000', 'hub.challenge': '1' });
    assert.equal(wrong.status, 403);
  });

  it('accepts webhooks from a brand’s own portfolio app (signed with its secret)', async () => {
    const res = await post(incoming({ from: nextPhone(), number: DURFI_NUMBER }), {
      secret: 'durfi-app-secret-1234567890',
    });
    assert.equal(res.status, 200);
    assert.equal(await InboundLead.countDocuments(), 1);
  });

  it('refuses a body not signed with the app secret', async () => {
    const res = await post(incoming({ from: nextPhone() }), { secret: 'someone-else' });
    assert.equal(res.status, 401);
    assert.equal(await InboundLead.countDocuments(), 0);
  });

  it('turns a new chat into a WhatsApp lead for the number’s brand, with the text encrypted', async () => {
    const from = nextPhone();
    const item = await receive(incoming({ from }));
    assert.equal(item.status, 'done');
    assert.equal(item.outcome, 'created');

    const lead = await Lead.findById(item.lead).lean();
    assert.equal(lead.source, 'whatsapp');
    assert.equal(lead.brand, 'springfit');
    assert.equal(lead.name, 'Priya Sharma');
    assert.equal(lead.campaign.formName, 'WhatsApp chat');
    assert.equal(lead.whatsappUnread, 1);
    assert.ok(lead.whatsappAt);

    const [message] = await WhatsAppMessage.find({}).lean();
    assert.equal(message.direction, 'in');
    assert.equal(message.status, 'received');
    assert.ok(!JSON.stringify(message).includes('king size'), 'message text is stored encrypted');
    const [conversation] = await WhatsAppConversation.find({}).lean();
    assert.ok(!JSON.stringify(conversation).includes(from), 'the number is stored encrypted');
    assert.equal(String(conversation.lead), String(lead._id));
  });

  it('stores a message delivered twice only once', async () => {
    const payload = incoming({ from: nextPhone() });
    await receive(payload);
    await post(payload).expect(200);
    await processInboundLeadsSoon();
    assert.equal(await WhatsAppMessage.countDocuments(), 1);
    assert.equal(await Lead.countDocuments(), 1);
  });

  it('keeps the Click-to-WhatsApp ad on the lead', async () => {
    const item = await receive(
      incoming({
        from: nextPhone(),
        referral: {
          source_url: 'https://fb.me/example',
          source_id: '120200000000001',
          source_type: 'ad',
          headline: 'Diwali mattress sale',
          ctwa_clid: 'abc',
        },
      }),
    );
    const lead = await Lead.findById(item.lead).lean();
    assert.equal(lead.campaign.name, 'Click to WhatsApp');
    assert.equal(lead.campaign.adId, '120200000000001');
    assert.equal(lead.campaign.adName, 'Diwali mattress sale');
    assert.equal(lead.formAnswers[0].answer, 'https://fb.me/example');
  });

  it('adds follow-up messages to the same lead, and treats a message after a quiet spell as a new enquiry', async () => {
    const from = nextPhone();
    const start = Date.now() - 5 * 24 * HOUR;
    const first = await receive(incoming({ from, at: new Date(start) }));
    const second = await receive(
      incoming({ from, at: new Date(start + HOUR), text: { body: 'Any offers?' } }),
    );
    assert.equal(second.outcome, 'message');
    let lead = await Lead.findById(first.lead).lean();
    assert.equal(lead.enquiryCount, 1);
    assert.equal(lead.whatsappUnread, 2);

    const later = await receive(incoming({ from, text: { body: 'Still interested' } }));
    assert.equal(later.outcome, 'merged');
    lead = await Lead.findById(first.lead).lean();
    assert.equal(lead.enquiryCount, 2);
    assert.equal(await WhatsAppMessage.countDocuments(), 3);
  });

  it('holds messages to a number with no brand until it is mapped', async () => {
    const payload = incoming({ from: nextPhone(), number: UNMAPPED_NUMBER });
    await post(payload).expect(200);
    await processInboundLeadsSoon();
    const item = await InboundLead.findOne({}).lean();
    assert.equal(item.status, 'pending');
    assert.equal(item.error.code, 'BRAND_NOT_MAPPED');
    assert.equal(await Lead.countDocuments(), 0);
  });

  it('downloads a photo the customer sends and keeps a copy', async () => {
    const item = await receive(
      incoming({
        from: nextPhone(),
        type: 'image',
        text: undefined,
        image: { id: 'media-77', mime_type: 'image/jpeg', caption: 'Torn cover' },
      }),
    );
    const message = await WhatsAppMessage.findOne({ conversation: { $exists: true } }).lean();
    assert.equal(message.type, 'image');
    assert.ok(message.media.key.startsWith('whatsapp/'));
    assert.equal(message.media.mimeType, 'image/jpeg');
    const download = graphCalls.find((call) => call.url.hostname === 'lookaside.fbsbx.com');
    assert.match(download.headers.Authorization, /^Bearer /);
    assert.ok(item.lead);
  });
});

describe('WhatsApp chats in the CRM', () => {
  let owner;
  let other;
  let admin;

  before(async () => {
    owner = await server.signedIn({ role: 'sales-exec', name: 'Owner Exec' });
    other = await server.signedIn({ role: 'sales-exec', name: 'Other Exec' });
    admin = await server.signedIn({ role: 'super-admin', name: 'Admin' });
  });

  /** A customer writes in; the lead is given to `owner`. Returns the lead id. */
  async function chatWithOwner(options = {}) {
    const item = await receive(incoming({ from: nextPhone(), ...options }));
    await Lead.updateOne({ _id: item.lead }, { $set: { assignedTo: owner.user._id } });
    return String(item.lead);
  }

  it('shows the chat to the lead’s owner and hides it from others', async () => {
    const leadId = await chatWithOwner();
    const res = await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200);
    assert.equal(res.body.data.messages.length, 1);
    assert.equal(res.body.data.messages[0].text, 'Hi, I want a king size mattress');
    assert.equal(res.body.data.chat.connected, true);
    assert.ok(new Date(res.body.data.chat.windowOpenUntil) > new Date());

    await other.api.get(`/whatsapp/leads/${leadId}`).expect(404);
    const inbox = await other.api.get('/whatsapp/inbox').expect(200);
    assert.equal(inbox.body.data.chats.length, 0);
  });

  it('lists chats in the inbox with a preview, unread first filter and the menu count', async () => {
    const leadId = await chatWithOwner();
    const inbox = await owner.api.get('/whatsapp/inbox?unread=true').expect(200);
    assert.equal(inbox.body.data.chats.length, 1);
    assert.equal(inbox.body.data.chats[0].lead.id, leadId);
    assert.equal(inbox.body.data.chats[0].unread, 1);
    assert.equal(inbox.body.data.chats[0].preview, 'Hi, I want a king size mattress');
    const summary = await owner.api.get('/whatsapp/summary').expect(200);
    assert.deepEqual(summary.body.data, { enabled: true, mine: 1 });
  });

  it('marks the chat read for everyone when anyone opens it, and sends blue ticks', async () => {
    const leadId = await chatWithOwner();
    await admin.api.post(`/whatsapp/leads/${leadId}/read`).expect(200);
    assert.equal((await Lead.findById(leadId).lean()).whatsappUnread, 0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(graphCalls.some((call) => call.body?.status === 'read'));
  });

  it('sends a reply, then applies the ticks in order', async () => {
    const leadId = await chatWithOwner();
    const res = await owner.api.post(`/whatsapp/leads/${leadId}/messages`, {
      text: 'Hello! Which city are you in?',
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.message.status, 'pending');
    assert.equal(res.body.data.message.sentBy.name, 'Owner Exec');

    const send = graphCalls.find(
      (call) => call.url.pathname.endsWith(`/${SPRINGFIT_NUMBER}/messages`) && call.body?.type === 'text',
    );
    assert.equal(send.body.text.body, 'Hello! Which city are you in?');
    assert.match(send.body.to, /^9198765\d{5}$/);

    const stored = await WhatsAppMessage.findOne({ direction: 'out' }).lean();
    await post(statusUpdate(stored.waMessageId, 'delivered')).expect(200);
    await post(statusUpdate(stored.waMessageId, 'read')).expect(200);
    await post(statusUpdate(stored.waMessageId, 'sent')).expect(200); // late, out of order
    assert.equal((await WhatsAppMessage.findById(stored._id).lean()).status, 'read');
  });

  it('records why WhatsApp could not deliver a message', async () => {
    const leadId = await chatWithOwner();
    await owner.api.post(`/whatsapp/leads/${leadId}/messages`, { text: 'Hello' }).expect(201);
    const stored = await WhatsAppMessage.findOne({ direction: 'out' }).lean();
    await post(
      statusUpdate(stored.waMessageId, 'failed', {
        errors: [
          { code: 131026, title: 'Message undeliverable', error_data: { details: 'Not on WhatsApp' } },
        ],
      }),
    ).expect(200);
    const failed = await WhatsAppMessage.findById(stored._id).lean();
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error.code, 131026);
  });

  it('refuses free text after 24 hours and says to use a template', async () => {
    const leadId = await chatWithOwner({ at: new Date(Date.now() - 30 * HOUR) });
    const res = await owner.api.post(`/whatsapp/leads/${leadId}/messages`, { text: 'Hello?' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'WHATSAPP_WINDOW_CLOSED');
    assert.ok(!graphCalls.some((call) => call.body?.type === 'text'));
  });

  it('lists only approved templates the CRM can fill in', async () => {
    const leadId = await chatWithOwner();
    await owner.api.get('/whatsapp/templates').expect(400); // which lead (so which brand's account)
    const res = await owner.api.get(`/whatsapp/templates?leadId=${leadId}`).expect(200);
    assert.deepEqual(
      res.body.data.templates.map((template) => template.name),
      ['follow_up'],
    );
    assert.deepEqual(res.body.data.templates[0].params.body, ['1', '2']);
  });

  it('starts a chat with a template for a lead that never wrote on WhatsApp', async () => {
    const created = await admin.api.post('/leads', {
      name: 'Ravi Kumar',
      phone: '9876512345',
      brand: 'springfit',
    });
    assert.equal(created.status, 201);
    const leadId = created.body.data.lead.id;

    const missing = await admin.api.post(`/whatsapp/leads/${leadId}/templates`, {
      name: 'follow_up',
      language: 'en',
      params: { body: { 1: 'Ravi' } },
    });
    assert.equal(missing.status, 400);

    const res = await admin.api.post(`/whatsapp/leads/${leadId}/templates`, {
      name: 'follow_up',
      language: 'en',
      params: { body: { 1: 'Ravi', 2: 'Springfit mattresses' } },
    });
    assert.equal(res.status, 201);
    assert.match(res.body.data.message.text, /Hi Ravi, thanks for asking about Springfit mattresses/);

    const send = graphCalls.find((call) => call.body?.type === 'template');
    assert.equal(send.body.to, '919876512345');
    assert.deepEqual(send.body.template.components, [
      {
        type: 'body',
        parameters: [
          { type: 'text', text: 'Ravi' },
          { type: 'text', text: 'Springfit mattresses' },
        ],
      },
    ]);
    const chat = await admin.api.get(`/whatsapp/leads/${leadId}`).expect(200);
    assert.equal(chat.body.data.chat.started, true);
    assert.equal(chat.body.data.messages.length, 1);
  });

  it('sends a photo with a caption', async () => {
    const leadId = await chatWithOwner();
    const res = await request(server.app)
      .post(`${API}/whatsapp/leads/${leadId}/files`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('Content-Type', 'image/jpeg')
      .set('X-Filename', encodeURIComponent('queen bed.jpg'))
      .set('X-Caption', encodeURIComponent('Our queen size, ₹24,999'))
      .send(JPEG);
    assert.equal(res.status, 201);
    assert.equal(res.body.data.message.type, 'image');
    assert.equal(res.body.data.message.text, 'Our queen size, ₹24,999');
    const send = graphCalls.find((call) => call.body?.type === 'image');
    assert.deepEqual(send.body.image, { id: 'uploaded-media-1', caption: 'Our queen size, ₹24,999' });
  });

  it('gives a file link only to people who can see the chat', async () => {
    const leadId = await chatWithOwner({
      type: 'image',
      text: undefined,
      image: { id: 'media-88', mime_type: 'image/jpeg' },
    });
    const chat = await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200);
    const messageId = chat.body.data.messages[0].id;
    const link = await owner.api.get(`/whatsapp/messages/${messageId}/media`).expect(200);
    assert.ok(link.body.data.file.url);
    await other.api.get(`/whatsapp/messages/${messageId}/media`).expect(404);
  });

  it('streams chat changes live, only to people who can see the lead', async () => {
    const http = server.app.listen(0);
    const { port } = http.address();
    const controller = new AbortController();
    const open = async (session) => {
      const res = await fetch(`http://127.0.0.1:${port}${API}/whatsapp/stream`, {
        headers: { Authorization: `Bearer ${session.accessToken}` },
        signal: controller.signal,
      });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const stream = { text: '' };
      (async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            stream.text += decoder.decode(value, { stream: true });
          }
        } catch {
          // aborted at the end of the test
        }
      })();
      return stream;
    };
    const until = async (check) => {
      const deadline = Date.now() + 3000;
      while (!check()) {
        if (Date.now() > deadline) throw new Error('timed out');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    try {
      const leadId = await chatWithOwner();
      const mine = await open(owner);
      const theirs = await open(other);
      await until(() => mine.text.includes('"ready"') && theirs.text.includes('"ready"'));

      await owner.api.post(`/whatsapp/leads/${leadId}/messages`, { text: 'Live?' }).expect(201);
      await until(() => mine.text.includes(`"leadId":"${leadId}"`));
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.ok(!theirs.text.includes(leadId), 'someone who can’t see the lead hears nothing');
    } finally {
      controller.abort();
      http.close();
    }
  });

  it('puts a customer’s reaction on the message, without a new message or unread count', async () => {
    const from = nextPhone();
    const item = await receive(incoming({ from }));
    await Lead.updateOne({ _id: item.lead }, { $set: { assignedTo: owner.user._id } });
    const leadId = String(item.lead);
    await owner.api.post(`/whatsapp/leads/${leadId}/read`).expect(200);
    await owner.api.post(`/whatsapp/leads/${leadId}/messages`, { text: 'We have a sale on' }).expect(201);
    const ours = await WhatsAppMessage.findOne({ direction: 'out' }).lean();
    const count = await WhatsAppMessage.countDocuments();
    const react = (emoji) =>
      receive(
        incoming({
          from,
          type: 'reaction',
          text: undefined,
          reaction: { message_id: ours.waMessageId, emoji },
        }),
      );

    await react('👍');
    assert.equal(await WhatsAppMessage.countDocuments(), count, 'no new message');
    let chat = await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200);
    let reacted = chat.body.data.messages.find((message) => message.id === String(ours._id));
    assert.equal(reacted.reactions.customer, '👍');
    assert.equal(chat.body.data.chat.unread, 0, 'a reaction is not unread');
    const inbox = await owner.api.get('/whatsapp/inbox').expect(200);
    assert.match(inbox.body.data.chats[0].preview, /^Reacted 👍 to “We have a sale on”/);

    await react('❤️');
    chat = await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200);
    reacted = chat.body.data.messages.find((message) => message.id === String(ours._id));
    assert.equal(reacted.reactions.customer, '❤️', 'replaced');

    await react('');
    chat = await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200);
    reacted = chat.body.data.messages.find((message) => message.id === String(ours._id));
    assert.equal(reacted.reactions.customer, null, 'removed');
  });

  it('shows the quoted message when the customer replies to one, and lets us reply and react', async () => {
    const from = nextPhone();
    const item = await receive(incoming({ from, text: { body: 'Do you have queen size?' } }));
    await Lead.updateOne({ _id: item.lead }, { $set: { assignedTo: owner.user._id } });
    const leadId = String(item.lead);
    const theirs = await WhatsAppMessage.findOne({ direction: 'in' }).lean();

    // We reply to their message, quoting it.
    const reply = await owner.api.post(`/whatsapp/leads/${leadId}/messages`, {
      text: 'Yes, in stock',
      replyTo: String(theirs._id),
    });
    assert.equal(reply.status, 201);
    assert.equal(reply.body.data.message.replyTo.text, 'Do you have queen size?');
    const sent = graphCalls.find((call) => call.body?.text?.body === 'Yes, in stock');
    assert.deepEqual(sent.body.context, { message_id: theirs.waMessageId });

    // They reply to ours.
    const ours = await WhatsAppMessage.findOne({ direction: 'out' }).lean();
    await receive(
      incoming({ from, text: { body: 'Great, what price?' }, context: { from: '1', id: ours.waMessageId } }),
    );
    const chat = await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200);
    const last = chat.body.data.messages.at(-1);
    assert.equal(last.text, 'Great, what price?');
    assert.equal(last.replyTo.text, 'Yes, in stock');
    assert.equal(last.replyTo.direction, 'out');

    // We react to their message, then take it back.
    const lastId = last.id;
    const reacted = await owner.api.post(`/whatsapp/leads/${leadId}/messages/${lastId}/reaction`, {
      emoji: '👍',
    });
    assert.equal(reacted.status, 200);
    assert.equal(reacted.body.data.reactions.business, '👍');
    const reaction = graphCalls.find((call) => call.body?.type === 'reaction');
    assert.equal(reaction.body.reaction.emoji, '👍');
    await owner.api.post(`/whatsapp/leads/${leadId}/messages/${lastId}/reaction`, { emoji: '' }).expect(200);
    const after = await WhatsAppMessage.findById(lastId).lean();
    assert.equal(after.reactions.business, null);
  });

  it('finds chats by name', async () => {
    await chatWithOwner({ name: 'Zubin Mehta' });
    await chatWithOwner({ name: 'Asha Rao' });
    const res = await owner.api.get('/whatsapp/inbox?q=zub').expect(200);
    assert.deepEqual(
      res.body.data.chats.map((chat) => chat.lead.name),
      ['Zubin Mehta'],
    );
  });

  it('uses each brand’s own token for its number (accounts in another portfolio)', async () => {
    const item = await receive(incoming({ from: nextPhone(), number: DURFI_NUMBER }));
    await Lead.updateOne({ _id: item.lead }, { $set: { assignedTo: owner.user._id } });
    await owner.api.post(`/whatsapp/leads/${item.lead}/messages`, { text: 'Namaste from Durfi' }).expect(201);
    const durfiSend = graphCalls.find((call) => call.body?.text?.body === 'Namaste from Durfi');
    assert.ok(durfiSend.url.pathname.endsWith(`/${DURFI_NUMBER}/messages`));
    assert.equal(durfiSend.url.searchParams.get('access_token'), 'durfi-portfolio-token-1234567890');
    // Signed with the Durfi portfolio app's secret, not the main app's.
    assert.equal(
      durfiSend.url.searchParams.get('appsecret_proof'),
      createHmac('sha256', 'durfi-app-secret-1234567890')
        .update('durfi-portfolio-token-1234567890')
        .digest('hex'),
    );

    const springfitLead = await chatWithOwner();
    await owner.api
      .post(`/whatsapp/leads/${springfitLead}/messages`, { text: 'Hello from Springfit' })
      .expect(201);
    const springfitSend = graphCalls.find((call) => call.body?.text?.body === 'Hello from Springfit');
    assert.equal(springfitSend.url.searchParams.get('access_token'), 'whatsapp-system-user-token');
  });

  it('reports a 10 / 2593181 refusal as a permission refusal without naming a cause, and holds the number until reset', async () => {
    const { WhatsAppNumberStatus } = await import('#modules/whatsapp/send-status.model.js');
    await WhatsAppNumberStatus.deleteMany({});
    const developer = await server.signedIn({ role: 'developer', name: 'Dev' });
    const leadId = await chatWithOwner();
    sendFailure = {
      message: 'Application does not have permission for this action',
      type: 'OAuthException',
      code: 10,
      error_subcode: 2593181,
      error_user_title: 'Permission denied',
      fbtrace_id: 'AbCdEfTrace01',
    };
    const refused = await owner.api.post(`/whatsapp/leads/${leadId}/messages`, { text: 'Hello' });
    assert.equal(refused.status, 409);
    const body = refused.body.error ?? refused.body;
    assert.equal(body.code, 'WHATSAPP_SEND_REFUSED');
    assert.match(body.message, /10\/2593181/);
    assert.match(body.message, /cause isn't confirmed/);
    assert.doesNotMatch(body.message, /partner|credit line|billing|Kaleyra/i);
    // The attempt is kept on the chat as failed, with Meta's trace id, but never moves the chat.
    const chat = (await owner.api.get(`/whatsapp/leads/${leadId}`)).body.data;
    const attempt = chat.messages.find((message) => message.direction === 'out');
    assert.equal(attempt.status, 'failed');
    assert.equal(attempt.text, 'Hello');
    const stored = await WhatsAppMessage.findById(attempt.id).lean();
    assert.equal(stored.waMessageId, null);
    assert.deepEqual(
      {
        code: stored.error.code,
        subcode: stored.error.subcode,
        kind: stored.error.kind,
        trace: stored.error.fbtraceId,
      },
      { code: 10, subcode: 2593181, kind: 'authorization', trace: 'AbCdEfTrace01' },
    );
    // The chat says so, the composer is replaced, and the developer page shows the refusal.
    assert.equal(chat.chat.canSend, false);
    assert.equal(chat.chat.sendBlock.code, 'WHATSAPP_SEND_REFUSED');
    await owner.api.get('/whatsapp/ai/sending').expect(403);
    const overview = (await developer.api.get('/whatsapp/ai/sending')).body.data;
    const number = overview.brands
      .find((brand) => brand.brand === 'springfit')
      .numbers.find((entry) => entry.phoneNumberId === SPRINGFIT_NUMBER);
    assert.equal(number.status, 'refused');
    assert.equal(number.lastFailure.code, 10);
    assert.equal(number.lastFailure.subcode, 2593181);
    assert.equal(number.lastFailure.fbtraceId, 'AbCdEfTrace01');
    assert.equal(number.lastFailure.kind, 'authorization');

    // Nothing more goes to Meta from a refused number until a Developer sets it back.
    sendFailure = null;
    graphCalls = [];
    await owner.api.post(`/whatsapp/leads/${leadId}/messages`, { text: 'Again' }).expect(409);
    assert.equal(graphCalls.filter((call) => call.url.pathname.endsWith('/messages')).length, 0);
    await developer.api.post(`/whatsapp/ai/sending/numbers/${SPRINGFIT_NUMBER}/reset`).expect(200);
    await owner.api.post(`/whatsapp/leads/${leadId}/messages`, { text: 'Hello again' }).expect(201);
    assert.equal((await owner.api.get(`/whatsapp/leads/${leadId}`)).body.data.chat.canSend, true);
    // Verified by the accepted message; never by the old "no recipient" probe.
    const after_ = (await developer.api.get('/whatsapp/ai/sending')).body.data.brands
      .find((brand) => brand.brand === 'springfit')
      .numbers.find((entry) => entry.phoneNumberId === SPRINGFIT_NUMBER);
    assert.equal(after_.status, 'verified');
    assert.ok(graphCalls.every((call) => !call.url.pathname.endsWith('/messages') || call.body.to));
  });

  it('tells the screens which brands have WhatsApp', async () => {
    const res = await owner.api.get('/leads/config').expect(200);
    assert.deepEqual(res.body.data.whatsapp.brands.sort(), ['durfi', 'springfit']);
  });
});
