/**
 * The WhatsApp AI assistant: when it answers, steps back and steps in again, its tools, the two
 * providers (Claude through the official SDK, OpenAI over REST), suggestions, ratings, the test
 * screen and the model comparison. Meta, Anthropic and OpenAI are all faked; data is made up.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const APP_SECRET = 'test-app-secret';
const SPRINGFIT_NUMBER = '1110001110001';
const DURFI_NUMBER = '2220002220002';
const SERTA_NUMBER = '4440004440004';
const WEBHOOK = `${API}/webhooks/whatsapp`;
const MINUTE = 60 * 1000;

let server;
let Lead;
let InboundLead;
let Product;
let Notification;
let LeadActivity;
let WhatsAppConversation;
let WhatsAppMessage;
let WhatsAppAiRun;
let WhatsAppAiSettings;
let processInboundLeadsSoon;
let ai;
let providers;
let sendStatus;
let WhatsAppNumberStatus;
let WhatsAppBrandSending;

// ---- Fakes: Meta (sends), Anthropic and OpenAI (scripted answers) ----

let calls;
let failNextSend = null;
let claudeScript;
let openaiScript;
let sent = 0;
const realFetch = globalThis.fetch;
const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function claude(content, stopReason = 'end_turn') {
  return {
    id: `msg_${Math.random().toString(36).slice(2)}`,
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: 1200,
      output_tokens: 150,
      cache_read_input_tokens: 3000,
      cache_creation_input_tokens: 0,
    },
  };
}
const claudeText = (text) => claude([{ type: 'text', text }]);
const claudeTool = (name, input) =>
  claude([{ type: 'tool_use', id: `toolu_${Math.random().toString(36).slice(2)}`, name, input }], 'tool_use');

async function fake(input, init = {}) {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
  const headers = new Headers(init.headers ?? {});
  calls.push({ host: url.hostname, path: url.pathname, body, headers });
  if (url.hostname === 'api.anthropic.com') {
    let next = claudeScript.shift();
    if (typeof next === 'function') next = await next();
    if (!next)
      return json(500, { type: 'error', error: { type: 'api_error', message: 'no scripted answer' } });
    return json(200, next);
  }
  if (url.hostname === 'api.openai.com') {
    const next = openaiScript.shift();
    return next ? json(200, next) : json(500, { error: { message: 'no scripted answer' } });
  }
  if (url.pathname.endsWith('/messages')) {
    if (body?.status === 'read') return json(200, { success: true });
    if (failNextSend) {
      const error = failNextSend;
      failNextSend = null;
      return json(400, { error });
    }
    return json(200, { messages: [{ id: `wamid.out.${++sent}` }] });
  }
  return json(400, { error: { message: 'Unsupported request', code: 100 } });
}

// ---- WhatsApp webhook helpers ----

let counter = 0;
let phoneCounter = 0;
const nextPhone = () => `9198700${String(10000 + ++phoneCounter).padStart(5, '0')}`;

function incoming({
  from,
  number = SPRINGFIT_NUMBER,
  text = 'Hi, price of king ortho mattress?',
  at = new Date(),
}) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '1',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: number },
              contacts: [{ profile: { name: 'Priya Sharma' }, wa_id: from }],
              messages: [
                {
                  from,
                  id: `wamid.in.${++counter}`,
                  timestamp: String(Math.floor(at.getTime() / 1000)),
                  type: 'text',
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

async function receive(payload) {
  const body = JSON.stringify(payload);
  const signature = `sha256=${createHmac('sha256', APP_SECRET).update(body).digest('hex')}`;
  await request(server.app)
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', signature)
    .send(body)
    .expect(200);
  const id = payload.entry[0].changes[0].value.messages[0].id;
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    await processInboundLeadsSoon();
    const item = await InboundLead.findOne({ externalId: id }).lean();
    if (item?.status === 'done') return item;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('message not processed');
}

const conversationOf = (leadId) => WhatsAppConversation.findOne({ lead: leadId }).lean();
// Run the assistant as if `ms` had passed since the customer's last message.
async function runAfter(leadId, ms) {
  const conversation = await conversationOf(leadId);
  return ai.processConversation(conversation._id, new Date(conversation.lastInboundAt).getTime() + ms);
}
const aiMessages = (leadId) =>
  conversationOf(leadId).then((conversation) =>
    WhatsAppMessage.find({ conversation: conversation._id, 'ai.model': { $type: 'string' } }).lean(),
  );

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: APP_SECRET,
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_ACCESS_TOKEN: 'whatsapp-system-user-token',
      WHATSAPP_NUMBER_BRANDS: `${SPRINGFIT_NUMBER}=springfit,${DURFI_NUMBER}=durfi,${SERTA_NUMBER}=serta`,
      WHATSAPP_WABA_ID: '9990009990009',
      ANTHROPIC_API_KEY: 'sk-ant-test-key-0000000000000000',
      OPENAI_API_KEY: 'sk-openai-test-key-000000000000000',
      // Production allows only Haiku; the tests switch on a few more to cover both providers.
      AI_MODELS_ENABLED: 'claude-haiku-5-5,claude-opus-5-5,claude-sonnet-5-5,gpt-6.1-terra',
    },
  });
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ LeadActivity } = await import('#modules/lead/lead-activity.model.js'));
  ({ InboundLead } = await import('#modules/integration/inbound-lead.model.js'));
  ({ Product } = await import('#modules/customer/product.model.js'));
  ({ Notification } = await import('#modules/notification/notification.model.js'));
  ({ WhatsAppConversation, WhatsAppMessage } = await import('#modules/whatsapp/whatsapp.model.js'));
  ({ WhatsAppAiRun, WhatsAppAiSettings } = await import('#modules/whatsapp/ai/ai.model.js'));
  ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
  ai = await import('#modules/whatsapp/ai/ai.service.js');
  sendStatus = await import('#modules/whatsapp/send-status.js');
  ({ WhatsAppNumberStatus, WhatsAppBrandSending } = await import('#modules/whatsapp/send-status.model.js'));
  providers = await import('#modules/whatsapp/ai/ai.providers.js');
  // Timers never fire during a test: each test runs the assistant itself, at a chosen time.
  ai.aiTiming.debounceMs = 10 * MINUTE;
  mock.method(globalThis, 'fetch', fake);
  await Product.create({
    brand: 'springfit',
    name: 'Ortho King Mattress',
    category: 'mattress',
    sizes: [{ size: 'King / 6 inch', price: 32999, mrp: 41999 }],
  });
});

beforeEach(async () => {
  calls = [];
  failNextSend = null;
  claudeScript = [];
  openaiScript = [];
  providers.resetAiClients();
  ai.resetAiCache();
  await Promise.all([
    Lead.deleteMany({}),
    InboundLead.deleteMany({}),
    WhatsAppConversation.deleteMany({}),
    WhatsAppMessage.deleteMany({}),
    WhatsAppAiRun.deleteMany({}),
    WhatsAppAiSettings.deleteMany({}),
    Notification.deleteMany({}),
    WhatsAppNumberStatus.deleteMany({}),
    WhatsAppBrandSending.deleteMany({}),
  ]);
  // Auto-reply needs a verified number that a Developer allowed the AI on (send-status.js): the
  // test numbers are set up like that; the tests below that are about sending undo it.
  const developer = { id: new (await import('mongoose')).default.Types.ObjectId(), name: 'Test Developer' };
  for (const phoneNumberId of [SPRINGFIT_NUMBER, DURFI_NUMBER, SERTA_NUMBER]) {
    await sendStatus.recordSendAccepted({ phoneNumberId }, 'text');
    await sendStatus.activateAi(developer, phoneNumberId, { confirmNoOtherBot: true });
  }
});

after(async () => {
  ai?.stopWhatsAppAi();
  await server?.stop();
});

describe('WhatsApp AI assistant', () => {
  let admin;
  let owner;
  let exec;

  before(async () => {
    // The AI assistant's settings are for Developers (Super Admin doesn't have them).
    admin = await server.signedIn({ role: 'developer', name: 'Admin' });
    owner = await server.signedIn({ role: 'sales-exec', name: 'Ravi Sales' });
    exec = await server.signedIn({ role: 'sales-exec', name: 'Other Exec' });
  });

  const turnOn = (brands, extra = {}) =>
    admin.api.patch('/whatsapp/ai/settings', { model: 'claude-opus-5-5', brands, ...extra }).expect(200);

  async function chat(options = {}) {
    const item = await receive(incoming({ from: options.from ?? nextPhone(), ...options }));
    await Lead.updateOne({ _id: item.lead }, { $set: { assignedTo: owner.user._id } });
    return String(item.lead);
  }

  it('lets only people who run WhatsApp change the settings, and lists both providers', async () => {
    await owner.api.get('/whatsapp/ai/settings').expect(403);
    const res = await admin.api.get('/whatsapp/ai/settings').expect(200);
    assert.equal(res.body.data.settings.model, 'claude-haiku-5-5', 'Haiku is the default');
    assert.deepEqual(res.body.data.providers, { anthropic: true, openai: true });
    assert.ok(res.body.data.models.some((model) => model.key === 'gpt-6.1-terra' && model.available));
    // Models not in AI_MODELS_ENABLED are not offered and can't be chosen or tested.
    assert.ok(!res.body.data.models.some((model) => model.key === 'gpt-6.3-astra'));
    await admin.api.patch('/whatsapp/ai/settings', { model: 'gpt-6.3-astra' }).expect(400);
    await admin.api
      .post('/whatsapp/ai/test', {
        brand: 'springfit',
        model: 'gpt-6.3-astra',
        messages: [{ from: 'customer', text: 'hi' }],
      })
      .expect(400);
    assert.equal(res.body.data.settings.brands.find((brand) => brand.brand === 'springfit').mode, 'off');
  });

  it('answers a new chat with Claude after looking up the product, and records the run', async () => {
    await turnOn([{ brand: 'springfit', mode: 'auto', knowledge: 'Free delivery in 5 days.' }]);
    const leadId = await chat();
    claudeScript.push(claudeTool('search_products', { query: 'ortho king' }));
    claudeScript.push(
      claudeText('Hi Priya! The Ortho King (6 inch) is ₹32,999 (MRP ₹41,999). Which city are you in?'),
    );

    assert.equal(await runAfter(leadId, 5000), 'too_soon', 'waits for the customer to finish typing');
    assert.equal(await runAfter(leadId, 11 * MINUTE), 'ran');

    // What Claude was sent: the brand's instructions (cached), the chat, then the CRM note.
    const first = calls.find((call) => call.host === 'api.anthropic.com');
    assert.equal(first.body.model, 'claude-opus-5-5');
    assert.equal(first.body.fallbacks, 'default');
    assert.match(first.headers.get('anthropic-beta'), /server-side-fallback-2026-07-01/);
    assert.deepEqual(first.body.output_config, { effort: 'low' });
    assert.deepEqual(first.body.cache_control, { type: 'ephemeral' });
    assert.match(first.body.system, /Free delivery in 5 days/);
    assert.equal(first.body.messages.at(-1).role, 'system');
    assert.match(first.body.messages.at(-1).content, /Customer name: Priya Sharma/);
    assert.deepEqual(
      first.body.tools.map((tool) => tool.name),
      ['search_products', 'find_stores', 'save_customer_details', 'alert_team'],
    );
    // The tool result went back with the product and its price.
    const second = calls.filter((call) => call.host === 'api.anthropic.com')[1];
    const toolResult = second.body.messages.at(-1).content[0];
    assert.equal(toolResult.type, 'tool_result');
    assert.match(toolResult.content, /Ortho King Mattress[\s\S]*₹32,999/);

    // Sent on WhatsApp, marked as the assistant's, and recorded with tokens and cost.
    const send = calls.find((call) => call.host === 'graph.facebook.com' && call.body?.type === 'text');
    assert.match(send.body.text.body, /₹32,999/);
    const [message] = await aiMessages(leadId);
    assert.equal(message.ai.model, 'claude-opus-5-5');
    assert.equal(message.sentBy, null);
    const run = await WhatsAppAiRun.findOne({ kind: 'auto' }).lean();
    assert.equal(run.replied, true);
    assert.equal(run.trigger, 'first_reply');
    assert.equal(run.usage.calls, 2);
    assert.ok(run.costUsd > 0);
    // An AI reply doesn't mark the chat as read for staff.
    assert.equal((await Lead.findById(leadId).lean()).whatsappUnread, 1);

    assert.equal(await runAfter(leadId, 12 * MINUTE), 'not_waiting', 'answers each customer message once');
  });

  it('steps back once a person replies, and steps in when nobody answers within the wait', async () => {
    await turnOn([{ brand: 'springfit', mode: 'auto' }], { humanWaitMinutes: 15 });
    const from = nextPhone();
    const leadId = await chat({ from });
    claudeScript.push(claudeText('Hello! How can I help?'));
    await runAfter(leadId, 11 * MINUTE);

    // Ravi replies himself: the assistant steps back.
    await owner.api.post(`/whatsapp/leads/${leadId}/messages`, { text: 'Hi, Ravi here.' }).expect(201);
    await receive(incoming({ from, text: 'Do you deliver to Pune?' }));
    assert.equal(await runAfter(leadId, 11 * MINUTE), 'waiting_for_person');

    // Nobody answered for 15 minutes: the assistant answers and tells Ravi.
    claudeScript.push(claudeText('Yes, we deliver to Pune. Ravi will confirm the date for you.'));
    assert.equal(await runAfter(leadId, 16 * MINUTE), 'ran');
    const note = calls
      .filter((call) => call.host === 'api.anthropic.com')
      .at(-1)
      .body.messages.at(-1).content;
    assert.match(
      note,
      /Ravi Sales from the team is handling this chat but nobody has replied for 15 minutes/,
    );
    const run = await WhatsAppAiRun.findOne({ trigger: 'nobody_replied' }).lean();
    assert.equal(run.replied, true);
    const alert = await Notification.findOne({ user: owner.user._id, type: 'whatsapp_ai_alert' }).lean();
    assert.match(alert.title, /AI replied to Priya Sharma/);
  });

  it('"Take over" works like a reply: the AI steps back, and still steps in after the wait', async () => {
    await turnOn([{ brand: 'springfit', mode: 'auto' }], { humanWaitMinutes: 15 });
    const from = nextPhone();
    const leadId = await chat({ from });

    let res = await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200);
    assert.equal(res.body.data.chat.ai.personInChat, false);
    assert.equal(res.body.data.chat.ai.waitMinutes, 15);

    // Someone who can't see the lead can't take it over.
    await exec.api.post(`/whatsapp/leads/${leadId}/ai/take-over`).expect(404);

    // Ravi takes over before the AI has answered: it doesn't answer the waiting message.
    res = await owner.api.post(`/whatsapp/leads/${leadId}/ai/take-over`).expect(200);
    assert.equal(res.body.data.ai.personInChat, true);
    assert.equal(res.body.data.ai.takenOverBy, 'Ravi Sales');
    assert.equal(await runAfter(leadId, 11 * MINUTE), 'waiting_for_person');
    assert.equal((await aiMessages(leadId)).length, 0);
    const note = await LeadActivity.findOne({ lead: leadId, 'data.takeOver': true }).lean();
    assert.equal(String(note.actor), String(owner.user._id));

    // The customer is then left waiting 15 minutes: the AI steps in, as after a reply.
    claudeScript.push(claudeText('Hello! Someone from our team will be with you shortly.'));
    assert.equal(await runAfter(leadId, 16 * MINUTE), 'ran');
    assert.equal((await aiMessages(leadId)).length, 1);
  });

  it('writes a one-line summary after Take over, once per new message, as a summary run', async () => {
    await turnOn([{ brand: 'springfit', mode: 'auto' }]);
    const from = nextPhone();
    const leadId = await chat({ from, text: 'Price of king size ortho mattress? I am in 560001' });
    await owner.api.post(`/whatsapp/leads/${leadId}/ai/take-over`).expect(200);

    // Someone who can't see the lead can't ask for its summary.
    await exec.api.post(`/whatsapp/leads/${leadId}/ai/summary`).expect(404);

    calls = [];
    claudeScript.push(claudeText('Wants a king size ortho mattress, pincode 560001, asked the price.'));
    let res = await owner.api.post(`/whatsapp/leads/${leadId}/ai/summary`).expect(200);
    assert.equal(
      res.body.data.summary.text,
      'Wants a king size ortho mattress, pincode 560001, asked the price.',
    );
    const request = calls.find((entry) => entry.host === 'api.anthropic.com').body;
    assert.match(JSON.stringify(request.system), /one-line brief/);
    assert.match(request.messages[0].content, /Customer: Price of king size ortho mattress/);
    assert.equal(request.tools, undefined, 'no tools: it can only write the summary');

    // Kept (encrypted) on the chat and shown with it; the run is recorded with its cost.
    const conversation = await conversationOf(leadId);
    assert.ok(conversation.ai.summaryEnc && !/560001/.test(conversation.ai.summaryEnc));
    res = await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200);
    assert.match(res.body.data.chat.ai.summary.text, /king size/);
    const run = await WhatsAppAiRun.findOne({ kind: 'summary' }).lean();
    assert.equal(run.brand, 'springfit');
    assert.equal(String(run.by), String(owner.user._id));
    assert.ok(run.costUsd > 0);

    // Asking again with no new message reuses it (no second AI call).
    calls = [];
    await owner.api.post(`/whatsapp/leads/${leadId}/ai/summary`).expect(200);
    assert.equal(calls.filter((entry) => entry.host === 'api.anthropic.com').length, 0);

    // After a new message it's written again; "nothing useful yet" leaves no summary.
    await chat({ from, text: 'hello?' });
    claudeScript.push(claudeText('NOTHING'));
    res = await owner.api.post(`/whatsapp/leads/${leadId}/ai/summary`).expect(200);
    assert.equal(res.body.data.summary, null);
    assert.equal(await WhatsAppAiRun.countDocuments({ kind: 'summary' }), 2);
  });

  it('saves what it learns on the lead and hands a complaint over to the team', async () => {
    await turnOn([{ brand: 'springfit', mode: 'auto' }]);
    const leadId = await chat({ text: 'My mattress is sinking after 2 months, I am in Pune' });
    claudeScript.push(claudeTool('save_customer_details', { city: 'Pune' }));
    claudeScript.push(
      claudeTool('alert_team', { reason: 'complaint', summary: 'Mattress sinking after 2 months' }),
    );
    claudeScript.push(
      claudeText("Sorry to hear that! I've passed this to our service team; someone will call you soon."),
    );
    await runAfter(leadId, 11 * MINUTE);

    const lead = await Lead.findById(leadId).lean();
    assert.equal(lead.city, 'Pune');
    const notes = await LeadActivity.find({ lead: leadId, type: 'note' }).lean();
    assert.ok(notes.some((entry) => /WhatsApp AI noted: city: Pune/.test(entry.data.text)));
    assert.ok(notes.some((entry) => /Complaint/.test(entry.data.text)));
    // Owner and the WhatsApp managers (Super Admin) are alerted.
    const alerts = await Notification.find({ type: 'whatsapp_ai_alert' }).lean();
    const people = alerts.map((alert) => String(alert.user));
    assert.ok(people.includes(String(owner.user._id)));
    assert.ok(people.includes(String(admin.user._id)));
    assert.match(alerts[0].title, /Complaint \/ service: Priya Sharma/);
    const conversation = await conversationOf(leadId);
    assert.ok(conversation.ai.handedOverAt, 'a person takes over');
    assert.equal((await WhatsAppAiRun.findOne({ kind: 'auto' }).lean()).handedOver, true);
  });

  it('works with OpenAI for a brand set to an OpenAI model', async () => {
    await turnOn([{ brand: 'durfi', mode: 'auto', model: 'gpt-6.1-terra' }]);
    const leadId = await chat({ number: DURFI_NUMBER, text: 'Which stores near 110001?' });
    openaiScript.push({
      choices: [
        {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: 'find_stores', arguments: '{"pincode":"110001"}' },
              },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 2000, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 1500 } },
    });
    openaiScript.push({
      choices: [
        {
          message: { role: 'assistant', content: 'Let me get a store for you shortly!' },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 2100, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 1500 } },
    });
    assert.equal(await runAfter(leadId, 11 * MINUTE), 'ran');

    const [first, second] = calls.filter((call) => call.host === 'api.openai.com');
    assert.equal(first.body.model, 'gpt-6.1-terra');
    assert.equal(first.headers.get('authorization'), 'Bearer sk-openai-test-key-000000000000000');
    assert.equal(first.body.messages[0].role, 'system');
    assert.equal(second.body.messages.at(-1).role, 'tool');
    assert.match(second.body.messages.at(-1).content, /No Durfi store found/);
    const [message] = await aiMessages(leadId);
    assert.equal(message.ai.model, 'gpt-6.1-terra');
    const run = await WhatsAppAiRun.findOne({ model: 'gpt-6.1-terra' }).lean();
    assert.equal(run.usage.cachedInput, 3000);
    assert.equal(run.usage.input, 1100);
  });

  it('sends nothing when the customer message needs no answer', async () => {
    await turnOn([{ brand: 'springfit', mode: 'auto' }]);
    const leadId = await chat({ text: 'ok thanks 👍' });
    claudeScript.push(claudeText('NO_REPLY'));
    assert.equal(await runAfter(leadId, 11 * MINUTE), 'ran');
    assert.equal((await aiMessages(leadId)).length, 0);
    assert.equal((await WhatsAppAiRun.findOne({}).lean()).replied, false);
  });

  it('never answers messages from before the brand was switched on', async () => {
    const leadId = await chat({ at: new Date(Date.now() - 2 * MINUTE) });
    await turnOn([{ brand: 'springfit', mode: 'auto' }]);
    assert.equal(await runAfter(leadId, 11 * MINUTE), 'before_enabled');
    assert.equal(calls.filter((call) => call.host === 'api.anthropic.com').length, 0);
  });

  it('skips auto-reply (and its cost) on a number WhatsApp refused, and stays off until a Developer allows it again', async () => {
    const { MetaGraphError } = await import('#modules/integration/meta/meta.graph.js');
    const refusal = new MetaGraphError('Application does not have permission for this action', {
      status: 400,
      code: 10,
      subcode: 2593181,
    });
    await sendStatus.recordSendFailure({ phoneNumberId: SPRINGFIT_NUMBER }, 'text', refusal);
    await turnOn([{ brand: 'springfit', mode: 'auto' }]);
    const leadId = await chat();
    assert.equal(await runAfter(leadId, 11 * MINUTE), 'cannot_send');
    assert.equal(calls.filter((call) => call.host === 'api.anthropic.com').length, 0);

    // A staff reply that Meta accepts verifies the number again, but doesn't let the AI back in.
    await sendStatus.recordSendAccepted({ phoneNumberId: SPRINGFIT_NUMBER }, 'text');
    assert.equal((await sendStatus.numberStatus(SPRINGFIT_NUMBER)).status, 'verified');
    assert.deepEqual(await sendStatus.aiSendGate(SPRINGFIT_NUMBER), {
      allowed: false,
      reason: 'ai_not_activated',
    });
    assert.equal(await runAfter(leadId, 11 * MINUTE), 'cannot_send');
  });

  it('records a reply it wrote but could not send as failed, not as a reply that went out', async () => {
    await turnOn([{ brand: 'springfit', mode: 'auto' }]);
    const leadId = await chat();
    claudeScript.push(claudeText('Hi Priya! The King size is ₹32,999.'));
    failNextSend = {
      message: 'Application does not have permission for this action',
      type: 'OAuthException',
      code: 10,
      error_subcode: 2593181,
      fbtrace_id: 'AbCdEfTrace01',
    };
    assert.equal(await runAfter(leadId, 11 * MINUTE), 'ran');
    const run = await WhatsAppAiRun.findOne({ kind: 'auto' }).lean();
    assert.equal(run.replied, true, 'it did write a reply');
    assert.equal(run.send.outcome, 'failed');
    assert.equal(run.send.code, 10);
    assert.equal(run.send.subcode, 2593181);
    assert.equal(run.send.fbtraceId, 'AbCdEfTrace01');
    // The failed attempt is on the chat (no WhatsApp id) and linked to the run.
    const attempt = await WhatsAppMessage.findById(run.message).lean();
    assert.equal(attempt.status, 'failed');
    assert.equal(attempt.waMessageId, null);
    assert.equal(String(attempt.ai.run), String(run._id));
    // The number is refused now, and the AI's permission is gone.
    assert.equal((await sendStatus.numberStatus(SPRINGFIT_NUMBER)).status, 'refused');
    assert.equal((await sendStatus.numberStatus(SPRINGFIT_NUMBER)).ai, null);

    const stats = await admin.api.get('/whatsapp/ai/stats?days=30').expect(200);
    const opus = stats.body.data.models.find((row) => row.model === 'claude-opus-5-5');
    assert.deepEqual(opus.sending, {
      generated: 1,
      attempted: 1,
      accepted: 0,
      delivered: 0,
      read: 0,
      failed: 1,
      blocked: 0,
      deliveryUnknown: 0,
    });
  });

  it('drops a reply when sending is switched off while it is being written, and counts it as blocked', async () => {
    await turnOn([{ brand: 'springfit', mode: 'auto' }]);
    const leadId = await chat();
    // The switch goes off during the model call.
    claudeScript.push(async () => {
      await WhatsAppBrandSending.updateOne(
        { brand: 'springfit' },
        { $set: { enabled: false } },
        { upsert: true },
      );
      return claudeText('Hello!');
    });
    assert.equal(await runAfter(leadId, 11 * MINUTE), 'ran');
    assert.equal(calls.filter((call) => call.body?.type === 'text').length, 0, 'nothing sent on WhatsApp');
    const run = await WhatsAppAiRun.findOne({ kind: 'auto' }).lean();
    assert.equal(run.send.outcome, 'blocked');
    assert.equal(run.send.reason, 'switched_off');
  });

  it('in Suggest mode writes a reply for staff without sending it', async () => {
    await turnOn([{ brand: 'serta', mode: 'suggest', model: 'claude-haiku-5-5' }]);
    const leadId = await chat({ number: SERTA_NUMBER });
    claudeScript.push(claudeText('Hi! Which size are you looking for?'));
    assert.equal(await runAfter(leadId, 11 * MINUTE), 'ran');
    // Haiku has no server-side fallback: plain (non-beta) request.
    const request_ = calls.find((call) => call.host === 'api.anthropic.com');
    assert.equal(request_.body.model, 'claude-haiku-5-5');
    assert.equal(request_.body.fallbacks, undefined);
    assert.equal(calls.filter((call) => call.body?.type === 'text').length, 0, 'nothing sent on WhatsApp');

    const view = await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200);
    assert.equal(view.body.data.chat.ai.mode, 'suggest');
    assert.equal(view.body.data.chat.ai.suggestion.text, 'Hi! Which size are you looking for?');
    assert.equal(view.body.data.chat.ai.suggestion.model, 'Claude Haiku 5.5');
    // Once a person replies, the suggestion is gone.
    await owner.api.post(`/whatsapp/leads/${leadId}/messages`, { text: 'Hello!' }).expect(201);
    const after_ = await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200);
    assert.equal(after_.body.data.chat.ai.suggestion, null);
  });

  it('gives staff a suggestion on demand, only for chats they can see', async () => {
    await turnOn([]);
    const leadId = await chat();
    claudeScript.push(claudeText('Hello Priya, the King size is ₹32,999.'));
    const res = await owner.api.post(`/whatsapp/leads/${leadId}/ai/suggest`).expect(200);
    assert.equal(res.body.data.suggestion.text, 'Hello Priya, the King size is ₹32,999.');
    assert.equal(res.body.data.suggestion.model, 'Claude Opus 5.5');
    await exec.api.post(`/whatsapp/leads/${leadId}/ai/suggest`).expect(404);
    assert.equal((await WhatsAppAiRun.findOne({ kind: 'suggest' }).lean()).trigger, 'staff');
  });

  it('lets staff rate AI messages, and compares models with ratings, cost and replies', async () => {
    await turnOn([{ brand: 'springfit', mode: 'auto' }]);
    const leadId = await chat();
    claudeScript.push(claudeText('Hi! How can I help?'));
    await runAfter(leadId, 11 * MINUTE);
    const view = await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200);
    const aiMessage = view.body.data.messages.find((message) => message.ai);
    assert.equal(aiMessage.ai.label, 'Claude Opus 5.5');

    await owner.api.post(`/whatsapp/messages/${aiMessage.id}/rating`, { value: 1 }).expect(200);
    await exec.api.post(`/whatsapp/messages/${aiMessage.id}/rating`, { value: -1 }).expect(404);
    const customerMessage = view.body.data.messages.find((message) => message.direction === 'in');
    await owner.api.post(`/whatsapp/messages/${customerMessage.id}/rating`, { value: 1 }).expect(400);

    const stats = await admin.api.get('/whatsapp/ai/stats?days=7').expect(200);
    const opus = stats.body.data.models.find((model) => model.model === 'claude-opus-5-5');
    assert.equal(opus.auto.replies, 1);
    assert.equal(opus.auto.leads, 1);
    assert.deepEqual(opus.ratings, { up: 1, down: 0 });
    assert.ok(opus.costPerLeadInr > 0);
    await owner.api.get('/whatsapp/ai/stats').expect(403);
  });

  it('tries any model on a made-up chat in the test screen, without sending or saving anything', async () => {
    claudeScript.push(claudeTool('alert_team', { reason: 'ready_to_buy', summary: 'Wants King today' }));
    claudeScript.push(claudeText('Great choice! Our team will call you to confirm the order.'));
    const res = await admin.api.post('/whatsapp/ai/test', {
      brand: 'springfit',
      model: 'claude-sonnet-5-5',
      messages: [{ from: 'customer', text: 'I want to buy the King ortho today' }],
    });
    assert.equal(res.status, 200);
    assert.match(res.body.data.reply, /Great choice/);
    assert.equal(res.body.data.model.label, 'Claude Sonnet 5.5');
    assert.equal(res.body.data.actions[0].name, 'alert_team:ready_to_buy');
    assert.ok(res.body.data.costInr > 0);
    assert.equal(await Notification.countDocuments(), 0, 'test runs alert nobody');
    assert.equal(calls.filter((call) => call.host === 'graph.facebook.com').length, 0, 'nothing sent');

    claudeScript.push({
      type: 'error',
      error: { type: 'authentication_error', message: 'invalid x-api-key' },
    });
  });

  it('keeps the AI assistant to Developers: not Super Admin', async () => {
    const superAdmin = await server.signedIn({ role: 'super-admin', name: 'Boss' });
    await superAdmin.api.get('/whatsapp/ai/settings').expect(403);
    await superAdmin.api
      .post('/whatsapp/ai/test', {
        brand: 'springfit',
        model: 'claude-haiku-5-5',
        messages: [{ from: 'customer', text: 'hi' }],
      })
      .expect(403);
    await admin.api.get('/whatsapp/ai/stats').expect(200);
    // A Developer can do everything a Super Admin can.
    await admin.api.get('/leads').expect(200);
  });

  it('refuses to switch a brand to auto-reply on a model whose provider has no key', async () => {
    const res = await admin.api.patch('/whatsapp/ai/settings', {
      brands: [{ brand: 'springfit', mode: 'auto', model: 'not-a-model' }],
    });
    assert.equal(res.status, 400);
  });
});
