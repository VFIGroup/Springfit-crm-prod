/**
 * WhatsApp sending profiles and sending status (sending-profile.js, send-status.js): legacy,
 * independent and disabled brands, the Messaging account on sends, credentials that never cross
 * brands, Meta's refusals and blocks, health checks, ticks in any order, duplicate webhooks,
 * accounts that belong to another brand, template accounts, the emergency switch and the AI's
 * permission. Meta is faked; every id, number and secret here is made up.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const APP_SECRET = 'test-main-app-secret';
const MAIN_TOKEN = 'main-system-user-token-000000';
const DURFI_TOKEN = 'durfi-portfolio-token-000000';
const DURFI_SECRET = 'durfi-app-secret-0000000000';
const SIMMONS_TOKEN = 'simmons-portfolio-token-0000';
const SIMMONS_SECRET = 'simmons-app-secret-000000000';

const SPRINGFIT_A = '1110001110001';
const SPRINGFIT_B = '1110001110002';
const DURFI = '2220002220002';
const DURFI_DUPLICATE = '2220002220099'; // like a second registration of the same number: never used
const SERTA = '4440004440004';
const SIMMONS = '8880008880008';
const AMORE = '9990009990001';

const SPRINGFIT_WABA = '9990009990009';
const DURFI_LEGACY_ACCOUNT = '5550005550005'; // the existing (partner-funded) account
const DURFI_WHATSAPP_ACCOUNT = '6660006660006'; // the number's own WhatsApp account (WAAC)
const DURFI_NEW_ACCOUNT = '7770007770007'; // the new, independently billed Messaging account
const SERTA_WABA = '5550005550006';
const DURFI_APP_ID = '1230001230001';

const WEBHOOK = `${API}/webhooks/whatsapp`;

let server;
let Lead;
let InboundLead;
let WhatsAppConversation;
let WhatsAppMessage;
let Notification;
let AuditLog;
let WhatsAppNumberStatus;
let WhatsAppBrandSending;
let WhatsAppPendingStatus;
let WhatsAppUnhandledEvent;
let processInboundLeadsSoon;
let resetTemplateCache;
let sendStatus;
let applyStatuses;
let MetaGraphError;

// ---- Fake Graph API ----

let graphCalls;
let sendAnswers; // queued answers for POST /messages: { status, body } or 'timeout'
let healthAnswers; // node id -> health_status object
let nextWamid;
let outCounter = 0;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

const TEMPLATE = (name, text) => ({
  name,
  language: 'en',
  status: 'APPROVED',
  category: 'UTILITY',
  components: [{ type: 'BODY', text }],
});
const TEMPLATES = {
  [DURFI_NEW_ACCOUNT]: [TEMPLATE('durfi_new_hello', 'Hello from Durfi')],
  [DURFI_LEGACY_ACCOUNT]: [TEMPLATE('durfi_old_hello', 'Old Durfi template')],
  [SERTA_WABA]: [TEMPLATE('serta_hello', 'Hello from Serta')],
  [SPRINGFIT_WABA]: [TEMPLATE('springfit_hello', 'Hello from Springfit')],
};
const ACCOUNT_NUMBERS = {
  [SPRINGFIT_WABA]: [SPRINGFIT_A, SPRINGFIT_B],
  [DURFI_LEGACY_ACCOUNT]: [DURFI],
  [SERTA_WABA]: [SERTA],
};

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'x-fb-request-id': 'ReqId0001' },
  });
const realFetch = globalThis.fetch;

async function fakeGraph(input, init = {}) {
  const url = new URL(input);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  let body = null;
  if (typeof init.body === 'string') body = JSON.parse(init.body);
  else if (init.body instanceof FormData)
    body = Object.fromEntries([...init.body.entries()].filter(([, v]) => typeof v === 'string'));
  graphCalls.push({
    url,
    method: init.method ?? 'GET',
    body,
    token: url.searchParams.get('access_token'),
    proof: url.searchParams.get('appsecret_proof'),
  });
  const [, , id, edge] = url.pathname.split('/');
  if (edge === 'messages') {
    if (body?.status === 'read') return json(200, { success: true });
    const answer = sendAnswers.shift();
    if (answer === 'timeout')
      throw Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' });
    if (answer) return json(answer.status, answer.body);
    return json(200, {
      messaging_product: 'whatsapp',
      messages: [{ id: nextWamid ?? `wamid.out.${++outCounter}`, message_status: 'accepted' }],
    });
  }
  if (edge === 'media') return json(200, { id: 'uploaded-media-1' });
  if (edge === 'message_templates') return json(200, { data: TEMPLATES[id] ?? [] });
  if (edge === 'phone_numbers')
    return json(200, { data: (ACCOUNT_NUMBERS[id] ?? []).map((n) => ({ id: n })) });
  if (!edge && url.searchParams.get('fields') === 'health_status') {
    return json(200, {
      health_status: healthAnswers[id] ?? { can_send_message: 'AVAILABLE', entities: [] },
      id,
    });
  }
  return json(400, { error: { message: 'Unsupported request', code: 100 } });
}

const proofOf = (token, secret) => createHmac('sha256', secret).update(token).digest('hex');
const sends = () =>
  graphCalls.filter(
    (call) =>
      call.method === 'POST' && call.url.pathname.endsWith('/messages') && call.body?.status !== 'read',
  );
const refusal = (code, subcode, extra = {}) => ({
  status: 400,
  body: {
    error: {
      message: 'Application does not have permission for this action',
      type: 'OAuthException',
      code,
      ...(subcode && { error_subcode: subcode }),
      error_user_title: 'Permission denied',
      fbtrace_id: 'TraceAbc123',
      ...extra,
    },
  },
});

// ---- Webhook payloads ----

let messageCounter = 0;
let phoneCounter = 0;
const nextPhone = () => `9198111${String(10000 + ++phoneCounter).padStart(5, '0')}`;

function incoming({ from, number, account = null, id, text = 'Hi, I want a mattress', at = new Date() }) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        ...(account && { id: account }),
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550000000', phone_number_id: number },
              contacts: [{ profile: { name: 'Asha Verma' }, wa_id: from }],
              messages: [
                {
                  from,
                  id: id ?? `wamid.in.${++messageCounter}`,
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

function statusUpdate(waMessageId, status, { number = DURFI, account = null, errors } = {}) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        ...(account && { id: account }),
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { phone_number_id: number },
              statuses: [
                { id: waMessageId, status, timestamp: '1', recipient_id: '1', ...(errors && { errors }) },
              ],
            },
          },
        ],
      },
    ],
  };
}

/** Conversation Routing webhooks (Meta's "Standby webhooks" and "Thread control" pages). */
function standby(
  kind,
  { number = DURFI, account = DURFI_NEW_ACCOUNT, from, id, waMessageId, at = new Date() } = {},
) {
  const content = {
    messages: {
      contacts: [{ profile: { name: 'Asha Verma' }, wa_id: from, user_id: 'IN.bsuid.1' }],
      messages: [
        {
          from,
          from_user_id: 'IN.bsuid.1',
          id,
          timestamp: String(Math.floor(at.getTime() / 1000)),
          type: 'text',
          text: { body: 'Is the sale still on?' },
        },
      ],
    },
    message_echoes: {
      message_echoes: [
        {
          id: id ?? 'wamid.echo.1',
          timestamp: String(Math.floor(at.getTime() / 1000)),
          message: { messaging_product: 'whatsapp', to: from, type: 'text', text: { body: 'Yes it is' } },
        },
      ],
    },
    statuses: {
      statuses: [{ id: waMessageId, status: 'read', timestamp: '1', recipient_id: from }],
    },
  }[kind];
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: account,
        changes: [
          {
            field: 'standby',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15550000000', phone_number_id: number },
              standby: content,
            },
          },
        ],
      },
    ],
  };
}

function handover(type, { number = DURFI, account = DURFI_NEW_ACCOUNT, from } = {}) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: account,
        changes: [
          {
            field: 'messaging_handovers',
            value: {
              messaging_product: 'whatsapp',
              sender: { phone_number: from },
              recipient: { phone_number_id: number, display_phone_number: '15550000000' },
              type,
              timestamp: String(Math.floor(Date.now() / 1000)),
              [type]: { previous_owner_role: 'customer_service', new_owner_role: 'escalation' },
            },
          },
        ],
      },
    ],
  };
}

function post(payload, secret = APP_SECRET) {
  const body = JSON.stringify(payload);
  return request(server.app)
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`)
    .send(body);
}

/** Posts a message and waits until the queue has handled it (done, or held / failed). */
async function receive(payload, secret) {
  const id = payload.entry[0].changes[0].value.messages[0].id;
  const res = await post(payload, secret);
  assert.equal(res.status, 200);
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    await processInboundLeadsSoon();
    const item = await InboundLead.findOne({ externalId: id }).lean();
    if (item && item.status !== 'pending' && item.status !== 'processing') return item;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return InboundLead.findOne({ externalId: id }).lean();
}

before(async () => {
  server = await startTestServer({
    env: {
      META_APP_SECRET: APP_SECRET,
      META_VERIFY_TOKEN: 'meta-verify-token-1234567890',
      WHATSAPP_VERIFY_TOKEN: 'whatsapp-verify-token-123456',
      WHATSAPP_ACCESS_TOKEN: MAIN_TOKEN,
      WHATSAPP_NUMBER_BRANDS: [
        `${SPRINGFIT_A}=springfit`,
        `${SPRINGFIT_B}=springfit`,
        `${DURFI}=durfi`,
        `${DURFI_DUPLICATE}=durfi`,
        `${SERTA}=serta`,
        `${SIMMONS}=simmons`,
        `${AMORE}=amore`,
      ].join(','),
      WHATSAPP_WABA_ID: [SPRINGFIT_WABA, DURFI_LEGACY_ACCOUNT, SERTA_WABA].join(','),
      // Durfi, Serta and Amore share one portfolio's token and app (as on the real server).
      WHATSAPP_BRAND_TOKENS: `durfi=${DURFI_TOKEN},serta=${DURFI_TOKEN},amore=${DURFI_TOKEN},simmons=${SIMMONS_TOKEN}`,
      WHATSAPP_BRAND_APP_SECRETS: `durfi=${DURFI_SECRET},serta=${DURFI_SECRET},amore=${DURFI_SECRET},simmons=${SIMMONS_SECRET}`,
      WHATSAPP_SENDING_MODES: 'durfi=independent,simmons=disabled,amore=independent',
      WHATSAPP_OUTBOUND_NUMBERS: `durfi=${DURFI},amore=${AMORE}`,
      // Amore is independent but has no Messaging account: its profile is invalid (isolated).
      WHATSAPP_MESSAGING_ACCOUNTS: `durfi=${DURFI_NEW_ACCOUNT}`,
      WHATSAPP_ACCOUNT_BRANDS: `${DURFI_LEGACY_ACCOUNT}=durfi,${DURFI_WHATSAPP_ACCOUNT}=durfi,${SERTA_WABA}=serta`,
      WHATSAPP_APP_IDS: `durfi=${DURFI_APP_ID}`,
      WHATSAPP_DENIED_NUMBER_IDS: DURFI_DUPLICATE,
      // Durfi keeps standby copies; Serta has the default (not kept). "nobrand" is a typo: a warning.
      WHATSAPP_STANDBY_LEADS: 'durfi,nobrand',
    },
  });
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ InboundLead } = await import('#modules/integration/inbound-lead.model.js'));
  ({ WhatsAppConversation, WhatsAppMessage } = await import('#modules/whatsapp/whatsapp.model.js'));
  ({ Notification } = await import('#modules/notification/notification.model.js'));
  ({ AuditLog } = await import('#modules/audit/audit-log.model.js'));
  ({ WhatsAppNumberStatus, WhatsAppBrandSending, WhatsAppPendingStatus, WhatsAppUnhandledEvent } =
    await import('#modules/whatsapp/send-status.model.js'));
  ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
  ({ resetTemplateCache, applyStatuses } = await import('#modules/whatsapp/whatsapp.service.js'));
  ({ MetaGraphError } = await import('#modules/integration/meta/meta.graph.js'));
  sendStatus = await import('#modules/whatsapp/send-status.js');
  await Promise.all(
    [
      Lead,
      InboundLead,
      WhatsAppConversation,
      WhatsAppMessage,
      WhatsAppNumberStatus,
      WhatsAppBrandSending,
      WhatsAppPendingStatus,
      WhatsAppUnhandledEvent,
    ].map((model) => model.init()),
  );
  mock.method(globalThis, 'fetch', fakeGraph);
});

beforeEach(async () => {
  graphCalls = [];
  sendAnswers = [];
  healthAnswers = {};
  nextWamid = null;
  resetTemplateCache();
  await Promise.all(
    [
      Lead,
      InboundLead,
      WhatsAppConversation,
      WhatsAppMessage,
      Notification,
      WhatsAppNumberStatus,
      WhatsAppBrandSending,
      WhatsAppPendingStatus,
      WhatsAppUnhandledEvent,
    ].map((model) => model.deleteMany({})),
  );
});

after(async () => {
  await server?.stop();
});

describe('WhatsApp sending profiles', () => {
  let owner;
  let developer;
  let admin;

  before(async () => {
    owner = await server.signedIn({ role: 'sales-exec', name: 'Owner Exec' });
    developer = await server.signedIn({ role: 'developer', name: 'Dev Person' });
    admin = await server.signedIn({ role: 'super-admin', name: 'Admin' });
  });

  /** A customer writes to `number`; the lead is given to the owner. */
  async function chatOn(number, options = {}) {
    const item = await receive(incoming({ from: nextPhone(), number, ...options }));
    assert.equal(item.status, 'done', JSON.stringify(item.error));
    await Lead.updateOne({ _id: item.lead }, { $set: { assignedTo: owner.user._id } });
    return String(item.lead);
  }
  const reply = (leadId, text = 'Hello from the CRM') =>
    owner.api.post(`/whatsapp/leads/${leadId}/messages`, { text });
  const errorOf = (res) => res.body.error ?? res.body;
  const overview = async () => (await developer.api.get('/whatsapp/ai/sending').expect(200)).body.data;
  const brandView = async (brand) => (await overview()).brands.find((entry) => entry.brand === brand);

  // ---- Configuration ----

  it('shows each brand’s profile to Developers only, with numbers masked and no secret anywhere', async () => {
    await owner.api.get('/whatsapp/ai/sending').expect(403);
    const res = await developer.api.get('/whatsapp/ai/sending').expect(200);
    const text = JSON.stringify(res.body);
    for (const secret of [MAIN_TOKEN, DURFI_TOKEN, DURFI_SECRET, SIMMONS_TOKEN, SIMMONS_SECRET, APP_SECRET]) {
      assert.ok(!text.includes(secret), 'no token or secret in the API');
    }
    const brands = Object.fromEntries(res.body.data.brands.map((entry) => [entry.brand, entry]));
    assert.equal(brands.durfi.mode, 'independent');
    assert.equal(brands.durfi.valid, true);
    assert.equal(brands.durfi.outboundNumber, '••••0002');
    assert.equal(brands.durfi.messagingAccountId, DURFI_NEW_ACCOUNT);
    assert.equal(brands.durfi.templateAccountId, DURFI_NEW_ACCOUNT);
    assert.equal(brands.durfi.credentialSource, 'brand');
    assert.equal(brands.durfi.appId, DURFI_APP_ID);
    assert.deepEqual(brands.durfi.accountIdOperations, ['text', 'media', 'template', 'interactive']);
    assert.ok(brands.durfi.warnings.some((warning) => warning.code === 'denied_number'));
    assert.equal(brands.serta.mode, 'legacy');
    assert.equal(brands.serta.messagingAccountId, null);
    assert.equal(brands.simmons.mode, 'disabled');
    assert.equal(brands.amore.valid, false);
    assert.ok(brands.amore.problems.some((problem) => problem.code === 'messaging_account_missing'));
    assert.equal(brands.springfit.outboundNumber, null);
    assert.ok(brands.springfit.warnings.some((warning) => warning.code === 'outbound_number_ambiguous'));
    assert.equal(brands.springfit.credentialSource, 'main');
    // Every number starts unverified: nothing has been accepted yet.
    assert.ok(
      Object.values(brands).every((entry) => entry.numbers.every((number) => number.status === 'unverified')),
    );
  });

  // ---- Legacy ----

  it('keeps legacy sending exactly as before: no messaging_account_id, the brand’s own credentials', async () => {
    const leadId = await chatOn(SERTA);
    await reply(leadId).expect(201);
    const [call] = sends();
    assert.equal(call.url.pathname, `/v26.0/${SERTA}/messages`);
    assert.equal(call.body.messaging_account_id, undefined);
    assert.deepEqual(Object.keys(call.body).sort(), [
      'messaging_product',
      'recipient_type',
      'text',
      'to',
      'type',
    ]);
    assert.equal(call.token, DURFI_TOKEN);
    assert.equal(call.proof, proofOf(DURFI_TOKEN, DURFI_SECRET));
    // Legacy templates: the old lookup over WHATSAPP_WABA_ID, as before.
    const templates = await owner.api.get('/whatsapp/templates').query({ leadId }).expect(200);
    assert.deepEqual(
      templates.body.data.templates.map((template) => template.name),
      ['serta_hello'],
    );
  });

  it('replies from the chat’s own number when a legacy brand has several, and never picks the first one for a new chat', async () => {
    const leadId = await chatOn(SPRINGFIT_B);
    await reply(leadId).expect(201);
    assert.equal(sends()[0].url.pathname, `/v26.0/${SPRINGFIT_B}/messages`);
    assert.equal(sends()[0].token, MAIN_TOKEN);
    assert.equal(sends()[0].proof, proofOf(MAIN_TOKEN, APP_SECRET));

    const created = await admin.api.post('/leads', {
      name: 'Ravi Kumar',
      phone: '9876512399',
      brand: 'springfit',
    });
    assert.equal(created.status, 201);
    const fresh = created.body.data.lead.id;
    graphCalls = [];
    const res = await admin.api.post(`/whatsapp/leads/${fresh}/templates`, {
      name: 'springfit_hello',
      language: 'en',
    });
    assert.equal(res.status, 409);
    assert.equal(errorOf(res).code, 'WHATSAPP_NO_NUMBER');
    assert.match(errorOf(res).message, /several WhatsApp numbers/);
    assert.equal(sends().length, 0);
    const view = (await admin.api.get(`/whatsapp/leads/${fresh}`).expect(200)).body.data.chat;
    assert.equal(view.connected, true);
    assert.equal(view.canSend, false);
    assert.equal(view.sendBlock.reason, 'no_outbound_number');
  });

  // ---- Independent ----

  it('sends Durfi’s text, file and template messages on its new Messaging account, but not reactions, uploads or read receipts', async () => {
    const leadId = await chatOn(DURFI);
    const text = await reply(leadId).expect(201);
    assert.equal(sends()[0].body.messaging_account_id, DURFI_NEW_ACCOUNT);
    assert.equal(sends()[0].token, DURFI_TOKEN);
    assert.equal(sends()[0].proof, proofOf(DURFI_TOKEN, DURFI_SECRET));
    const stored = await WhatsAppMessage.findById(text.body.data.message.id).lean();
    assert.equal(stored.messagingAccountId, DURFI_NEW_ACCOUNT);
    // Phone number id and Messaging account id stay separate: the path has the number.
    assert.equal(sends()[0].url.pathname, `/v26.0/${DURFI}/messages`);

    await owner.api
      .post(`/whatsapp/leads/${leadId}/files`)
      .set('Content-Type', 'image/jpeg')
      .set('X-Caption', 'Our catalogue')
      .send(JPEG)
      .expect(201);
    const upload = graphCalls.find((call) => call.url.pathname.endsWith('/media'));
    assert.equal(upload.body.messaging_account_id, undefined, 'uploads never get it');
    assert.equal(sends().at(-1).body.type, 'image');
    assert.equal(sends().at(-1).body.messaging_account_id, DURFI_NEW_ACCOUNT);

    const templates = await owner.api.get('/whatsapp/templates').query({ leadId }).expect(200);
    assert.deepEqual(
      templates.body.data.templates.map((template) => template.name),
      ['durfi_new_hello'],
    );
    await owner.api
      .post(`/whatsapp/leads/${leadId}/templates`, { name: 'durfi_new_hello', language: 'en' })
      .expect(201);
    assert.equal(sends().at(-1).body.type, 'template');
    assert.equal(sends().at(-1).body.messaging_account_id, DURFI_NEW_ACCOUNT);

    const incomingMessage = await WhatsAppMessage.findOne({ direction: 'in' }).lean();
    await owner.api
      .post(`/whatsapp/leads/${leadId}/messages/${incomingMessage._id}/reaction`, { emoji: '👍' })
      .expect(200);
    assert.equal(sends().at(-1).body.type, 'reaction');
    assert.equal(sends().at(-1).body.messaging_account_id, undefined);

    await Lead.updateOne({ _id: leadId }, { $set: { whatsappUnread: 1 } });
    await owner.api.post(`/whatsapp/leads/${leadId}/read`).expect(200);
    const deadline = Date.now() + 2000;
    while (!graphCalls.some((call) => call.body?.status === 'read') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const read = graphCalls.find((call) => call.body?.status === 'read');
    assert.ok(read, 'blue ticks sent');
    assert.equal(read.body.messaging_account_id, undefined);
    assert.equal(read.token, DURFI_TOKEN);
  });

  it('reads Durfi’s templates only from its own template account, never the old one', async () => {
    const leadId = await chatOn(DURFI);
    await owner.api.get('/whatsapp/templates').query({ leadId }).expect(200);
    const reads = graphCalls.filter((call) => call.url.pathname.endsWith('/message_templates'));
    assert.deepEqual(
      reads.map((call) => call.url.pathname),
      [`/v26.0/${DURFI_NEW_ACCOUNT}/message_templates`],
    );
    assert.ok(
      !graphCalls.some((call) => call.url.pathname.includes(DURFI_LEGACY_ACCOUNT)),
      'no lookup of the old account',
    );
    const res = await owner.api.post(`/whatsapp/leads/${leadId}/templates`, {
      name: 'durfi_old_hello',
      language: 'en',
    });
    assert.equal(res.status, 400);
    assert.equal(errorOf(res).code, 'WHATSAPP_TEMPLATE');
    assert.match(errorOf(res).message, /isn't in Durfi's template account/);
    assert.equal(sends().length, 0);
  });

  it('never sends from the denied duplicate number, though its messages still arrive', async () => {
    const leadId = await chatOn(DURFI_DUPLICATE);
    assert.equal(await WhatsAppMessage.countDocuments({ direction: 'in' }), 1);
    const res = await reply(leadId);
    assert.equal(res.status, 409);
    assert.equal(errorOf(res).code, 'WHATSAPP_SENDING_CONFIG');
    assert.equal(sends().length, 0);
  });

  it('keeps an independent brand with a missing Messaging account from sending, without touching the others', async () => {
    const amore = await chatOn(AMORE);
    const res = await reply(amore);
    assert.equal(res.status, 409);
    assert.equal(errorOf(res).code, 'WHATSAPP_SENDING_CONFIG');
    assert.equal(errorOf(res).details?.reason, 'config_invalid');
    assert.equal(sends().length, 0);
    // Its messages and leads still work, and other brands still send.
    assert.equal(await Lead.countDocuments({ brand: 'amore' }), 1);
    await reply(await chatOn(DURFI)).expect(201);
  });

  // ---- Disabled ----

  it('lets a disabled brand receive, make leads and keep history, but never send (not even blue ticks)', async () => {
    const leadId = await chatOn(SIMMONS);
    const lead = await Lead.findById(leadId).lean();
    assert.equal(lead.brand, 'simmons');
    assert.equal(lead.whatsappUnread, 1);
    const res = await reply(leadId);
    assert.equal(res.status, 409);
    assert.equal(errorOf(res).code, 'WHATSAPP_SENDING_DISABLED');
    const view = (await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200)).body.data;
    assert.equal(view.messages.length, 1, 'history kept');
    assert.equal(view.chat.canSend, false);
    assert.equal(view.chat.sendBlock.reason, 'mode_disabled');
    await owner.api.post(`/whatsapp/leads/${leadId}/read`).expect(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(graphCalls.filter((call) => call.method === 'POST').length, 0, 'nothing posted to Meta');
  });

  // ---- Meta's answers ----

  it('marks a number verified when Meta accepts a message, without allowing the AI', async () => {
    const leadId = await chatOn(DURFI);
    await reply(leadId).expect(201);
    const number = (await brandView('durfi')).numbers.find((entry) => entry.phoneNumberId === DURFI);
    assert.equal(number.status, 'verified');
    assert.ok(number.lastAcceptedAt);
    assert.equal(number.ai, null);
    assert.deepEqual(await sendStatus.aiSendGate(DURFI), { allowed: false, reason: 'ai_not_activated' });
  });

  it('records 10 / 2593181 on an independent send as a refusal, with Meta’s trace id and the account it was sent on', async () => {
    const leadId = await chatOn(DURFI);
    sendAnswers.push(refusal(10, 2593181));
    const res = await reply(leadId);
    assert.equal(res.status, 409);
    assert.equal(errorOf(res).code, 'WHATSAPP_SEND_REFUSED');
    assert.doesNotMatch(errorOf(res).message, /partner|credit|billing|Kaleyra/i);
    const number = (await brandView('durfi')).numbers.find((entry) => entry.phoneNumberId === DURFI);
    assert.equal(number.status, 'refused');
    assert.deepEqual(
      {
        code: number.lastFailure.code,
        subcode: number.lastFailure.subcode,
        type: number.lastFailure.type,
        trace: number.lastFailure.fbtraceId,
        request: number.lastFailure.requestId,
        account: number.lastFailure.messagingAccountId,
        operation: number.lastFailure.operation,
        http: number.lastFailure.http,
      },
      {
        code: 10,
        subcode: 2593181,
        type: 'OAuthException',
        trace: 'TraceAbc123',
        request: 'ReqId0001',
        account: DURFI_NEW_ACCOUNT,
        operation: 'text',
        http: 400,
      },
    );
  });

  it('blocks a number when Meta refuses a reply for payment (131042) or the account (368), not for a customer (131026)', async () => {
    const leadId = await chatOn(DURFI);
    sendAnswers.push(refusal(131026, null, { message: 'Message undeliverable' }));
    assert.equal((await reply(leadId)).status, 409);
    assert.equal(
      (await sendStatus.numberStatus(DURFI)).status,
      'unverified',
      'one customer says nothing about the number',
    );

    // A customer-service reply refused for payment (the free allowance may be used up): blocked.
    sendAnswers.push(refusal(131042, null, { message: 'Business eligibility payment issue' }));
    const res = await reply(leadId);
    assert.equal(errorOf(res).code, 'WHATSAPP_SEND_BLOCKED');
    assert.equal((await sendStatus.numberStatus(DURFI)).status, 'blocked');
    assert.equal((await sendStatus.numberStatus(DURFI)).statusReason, 'send_payment_refused');

    // Any other account error blocks as before.
    const sertaLead = await chatOn(SERTA);
    sendAnswers.push(refusal(368, null, { message: 'Temporarily blocked for policies violations' }));
    assert.equal(errorOf(await reply(sertaLead)).code, 'WHATSAPP_SEND_BLOCKED');
    assert.equal((await sendStatus.numberStatus(SERTA)).statusReason, 'account_blocked');
  });

  it('treats an expired token (190) as an access problem that refuses the number', async () => {
    const leadId = await chatOn(DURFI);
    sendAnswers.push(refusal(190, 463, { message: 'Error validating access token: Session has expired' }));
    const res = await reply(leadId);
    assert.equal(res.status, 503);
    assert.equal(errorOf(res).code, 'WHATSAPP_ACCESS');
    assert.equal((await sendStatus.numberStatus(DURFI)).status, 'refused');
  });

  it('on a timeout says it may or may not have gone, keeps the attempt, and leaves the number as it was', async () => {
    const leadId = await chatOn(DURFI);
    sendAnswers.push('timeout');
    const res = await reply(leadId);
    assert.equal(res.status, 503);
    assert.equal(errorOf(res).code, 'WHATSAPP_UNREACHABLE');
    assert.equal((await sendStatus.numberStatus(DURFI)).status, 'unverified');
    const attempt = await WhatsAppMessage.findOne({ direction: 'out' }).lean();
    assert.equal(attempt.status, 'failed');
    assert.equal(attempt.error.kind, 'network');
    assert.match(attempt.error.title, /may or may not/);
    // The failed attempt never moves the chat or counts as our last word.
    const conversation = await WhatsAppConversation.findOne({ lead: leadId }).lean();
    assert.equal(conversation.lastDirection, 'in');
  });

  it('logs a refusal with Meta’s ids and ours, never the token, the proof, the customer’s number or the text', async () => {
    const { logger } = await import('#config/logger.js');
    const logged = [];
    const spy = mock.method(logger, 'warn', (...args) => {
      logged.push(args);
    });
    try {
      const from = nextPhone();
      const item = await receive(incoming({ from, number: DURFI }));
      await Lead.updateOne({ _id: item.lead }, { $set: { assignedTo: owner.user._id } });
      sendAnswers.push(refusal(10, 2593181, { error_user_msg: `Cannot send to +${from} right now` }));
      await reply(String(item.lead), 'Secret offer text 4242');
    } finally {
      spy.mock.restore();
    }
    const entry = logged.find(([, message]) => message === 'WhatsApp send failed');
    assert.ok(entry, 'one log line for the refusal');
    const line = JSON.stringify(entry);
    for (const secret of [
      DURFI_TOKEN,
      DURFI_SECRET,
      proofOf(DURFI_TOKEN, DURFI_SECRET),
      'Secret offer text',
      'access_token',
    ]) {
      assert.ok(!line.includes(secret), `log has no ${secret.slice(0, 12)}…`);
    }
    assert.ok(!/9198111\d{5}/.test(line), 'no customer number');
    const fields = entry[0].whatsappSend;
    assert.deepEqual(
      [
        fields.brand,
        fields.operation,
        fields.phoneNumberId,
        fields.messagingAccountId,
        fields.code,
        fields.subcode,
        fields.type,
        fields.fbtraceId,
        fields.requestId,
        fields.http,
        fields.kind,
      ],
      [
        'durfi',
        'text',
        DURFI,
        DURFI_NEW_ACCOUNT,
        10,
        2593181,
        'OAuthException',
        'TraceAbc123',
        'ReqId0001',
        400,
        'authorization',
      ],
    );
    assert.ok(fields.at);
  });

  // ---- Health ----

  it('restricts templates when health is BLOCKED for payment only (141006), and never verifies a number from AVAILABLE', async () => {
    healthAnswers[DURFI] = { can_send_message: 'AVAILABLE', entities: [] };
    healthAnswers[DURFI_NEW_ACCOUNT] = { can_send_message: 'AVAILABLE', entities: [] };
    await developer.api.post('/whatsapp/ai/sending/check').expect(200);
    assert.equal((await sendStatus.numberStatus(DURFI)).status, 'unverified', 'AVAILABLE proves nothing');
    // Health checks are GETs only, with the brand's credentials; nothing is posted.
    assert.equal(graphCalls.filter((call) => call.method !== 'GET').length, 0);
    const durfiChecks = graphCalls.filter((call) =>
      [DURFI, DURFI_NEW_ACCOUNT].includes(call.url.pathname.split('/')[2]),
    );
    assert.ok(durfiChecks.length === 2 && durfiChecks.every((call) => call.token === DURFI_TOKEN));

    healthAnswers[DURFI_NEW_ACCOUNT] = {
      can_send_message: 'BLOCKED',
      entities: [
        {
          entity_type: 'WABA',
          id: DURFI_NEW_ACCOUNT,
          can_send_message: 'BLOCKED',
          errors: [{ error_code: 141006, error_description: 'Payment method missing' }],
        },
      ],
    };
    const res = await developer.api.post('/whatsapp/ai/sending/check').expect(200);
    const number = res.body.data.brands
      .find((entry) => entry.brand === 'durfi')
      .numbers.find((entry) => entry.phoneNumberId === DURFI);
    assert.equal(number.status, 'unverified', 'a payment-only block does not block the number');
    assert.equal(number.sendState, 'business_initiated_restricted');
    assert.equal(number.health.blockScope, 'business_initiated');
    assert.deepEqual(number.health.errorCodes, [141006]);
    assert.deepEqual(number.restriction.codes, [141006]);
    assert.equal(number.restriction.source, 'health');

    // Health clearing lifts only what it set: the restriction goes, the number stays unverified.
    healthAnswers[DURFI_NEW_ACCOUNT] = { can_send_message: 'AVAILABLE', entities: [] };
    await developer.api.post('/whatsapp/ai/sending/check').expect(200);
    const cleared = await sendStatus.numberStatus(DURFI);
    assert.equal(cleared.status, 'unverified');
    assert.equal(cleared.restriction, null);

    // Any other blocking error blocks the number, and health clearing lifts that too.
    healthAnswers[DURFI_NEW_ACCOUNT] = {
      can_send_message: 'BLOCKED',
      entities: [
        {
          entity_type: 'WABA',
          id: DURFI_NEW_ACCOUNT,
          can_send_message: 'BLOCKED',
          errors: [{ error_code: 368 }],
        },
      ],
    };
    await developer.api.post('/whatsapp/ai/sending/check').expect(200);
    assert.equal((await sendStatus.numberStatus(DURFI)).statusReason, 'health_blocked');
    healthAnswers[DURFI_NEW_ACCOUNT] = { can_send_message: 'AVAILABLE', entities: [] };
    await developer.api.post('/whatsapp/ai/sending/check').expect(200);
    assert.equal((await sendStatus.numberStatus(DURFI)).statusReason, 'health_cleared');
  });

  it('decides what a health answer blocks: payment-only restricts, anything else blocks, mixed never softens', () => {
    const entity = (canSend, codes) => ({ type: 'WABA', id: '1', canSend, errorCodes: codes });
    const scope = (overall, entities) => sendStatus.healthBlockScope({ overall, entities });
    assert.equal(scope('AVAILABLE', []), null);
    assert.equal(scope('LIMITED', [entity('LIMITED', [141000])]), null);
    assert.equal(scope('BLOCKED', [entity('BLOCKED', [141006])]), 'business_initiated');
    assert.equal(scope('BLOCKED', [entity('BLOCKED', [131042, 141006])]), 'business_initiated');
    // A payment error next to another one, on the same part or on another part: blocked.
    assert.equal(scope('BLOCKED', [entity('BLOCKED', [141006, 368])]), 'all');
    assert.equal(scope('BLOCKED', [entity('BLOCKED', [141006]), entity('BLOCKED', [131031])]), 'all');
    // BLOCKED with nothing saying why: blocked (fail closed).
    assert.equal(scope('BLOCKED', []), 'all');
    assert.equal(scope('BLOCKED', [entity('BLOCKED', [])]), 'all');
    assert.equal(scope('BLOCKED', [entity('LIMITED', [141000])]), 'all');
  });

  // ---- Amore: no payment method (141006), customer-service replies still go ----

  describe('a number whose account has no payment method (Amore, 141006)', () => {
    // As on the real server: legacy, the shared portfolio token, no Messaging account. Its health
    // says the account is BLOCKED with 141006 and the number LIMITED (display name not approved).
    const AMORE_HEALTH = {
      can_send_message: 'BLOCKED',
      entities: [
        { entity_type: 'PHONE_NUMBER', id: AMORE, can_send_message: 'LIMITED', errors: [] },
        {
          entity_type: 'WABA',
          id: '9990009990002',
          can_send_message: 'BLOCKED',
          errors: [
            {
              error_code: 141006,
              error_description:
                'There is an error with the payment method. This will block business initiated conversations.',
            },
          ],
        },
      ],
    };
    const HOURS_AGO = (hours) => new Date(Date.now() - hours * 60 * 60 * 1000);
    let settings;
    let saved;
    let resetSendingProfiles;
    let sendAsAssistant;
    const amoreView = async () =>
      (await brandView('amore')).numbers.find((entry) => entry.phoneNumberId === AMORE);
    const checkHealth = () => developer.api.post('/whatsapp/ai/sending/check').expect(200);
    const template = (leadId, name = 'serta_hello') =>
      owner.api.post(`/whatsapp/leads/${leadId}/templates`, { name, language: 'en' });

    before(async () => {
      ({ resetSendingProfiles } = await import('#modules/whatsapp/sending-profile.js'));
      ({ sendAsAssistant } = await import('#modules/whatsapp/whatsapp.service.js'));
      settings = (await import('#config/env.js')).config.whatsapp.sending;
      saved = { ...settings };
      Object.assign(settings, { modes: 'durfi=independent,simmons=disabled' }); // Amore: legacy
      resetSendingProfiles();
    });
    after(() => {
      Object.assign(settings, saved);
      resetSendingProfiles();
    });

    it('sends a staff reply inside the window, refuses templates, and shows "business-initiated restricted"', async () => {
      assert.equal((await brandView('amore')).mode, 'legacy');
      assert.equal((await brandView('amore')).valid, true);
      healthAnswers[AMORE] = AMORE_HEALTH;
      await checkHealth();
      let number = await amoreView();
      assert.equal(number.status, 'unverified', 'never blocked by 141006 alone');
      assert.equal(number.sendState, 'business_initiated_restricted');
      assert.deepEqual(number.restriction.codes, [141006]);
      assert.equal(number.health.overall, 'BLOCKED');
      assert.equal(number.health.blockScope, 'business_initiated');

      const leadId = await chatOn(AMORE);
      const view = (await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200)).body.data.chat;
      assert.equal(view.canSend, true);
      assert.equal(view.templateBlock.reason, 'business_initiated_restricted');

      await reply(leadId, 'Test').expect(201);
      const sent = sends();
      assert.equal(sent.length, 1);
      assert.equal(sent[0].url.pathname.split('/')[2], AMORE);
      assert.equal(sent[0].token, DURFI_TOKEN, "Amore's own (shared portfolio) token");
      assert.equal(sent[0].proof, proofOf(DURFI_TOKEN, DURFI_SECRET));
      assert.equal(sent[0].body.messaging_account_id, undefined, 'legacy: no Messaging account named');
      assert.equal(sent[0].body.type, 'text');

      number = await amoreView();
      assert.equal(number.status, 'verified');
      assert.equal(number.sendState, 'business_initiated_restricted', 'still no templates');

      // A template is refused before anything reaches Meta (not even the template list).
      const callsBefore = graphCalls.length;
      const refused = await template(leadId);
      assert.equal(refused.status, 409);
      assert.equal(errorOf(refused).code, 'WHATSAPP_BUSINESS_INITIATED_RESTRICTED');
      assert.equal(errorOf(refused).details?.reason, 'business_initiated_restricted');
      assert.equal(graphCalls.length, callsBefore);

      // Other brands are untouched.
      assert.equal((await brandView('serta')).numbers[0].restriction, null);
      await reply(await chatOn(SERTA)).expect(201);
    });

    it('sends nothing once the 24-hour window has closed: no reply, no template, no AI reply', async () => {
      healthAnswers[AMORE] = AMORE_HEALTH;
      await checkHealth();
      const leadId = await chatOn(AMORE, { at: HOURS_AGO(25) });
      const late = await reply(leadId);
      assert.equal(late.status, 409);
      assert.equal(errorOf(late).code, 'WHATSAPP_WINDOW_CLOSED');
      assert.equal(errorOf(await template(leadId)).code, 'WHATSAPP_BUSINESS_INITIATED_RESTRICTED');

      // The AI path checks the window itself too (whatever the caller thought).
      const lead = await Lead.findById(leadId).lean();
      const conversation = await WhatsAppConversation.findOne({ phoneNumberId: AMORE }).lean();
      await assert.rejects(
        sendAsAssistant({ lead, conversation, text: 'Hello', model: 'test-model' }),
        (error) => error.code === 'WHATSAPP_WINDOW_CLOSED' && error.send?.outcome === 'blocked',
      );
      assert.equal(sends().length, 0, 'nothing reached Meta');
    });

    it('keeps AI replies off while restricted: the gate, activation, and an activation made before', async () => {
      // Before any restriction: verified and allowed by a Developer.
      const leadId = await chatOn(AMORE);
      await reply(leadId).expect(201);
      await developer.api
        .post(`/whatsapp/ai/sending/numbers/${AMORE}/ai`, { confirmNoOtherBot: true })
        .expect(200);
      assert.equal((await sendStatus.aiSendGate(AMORE)).allowed, true);

      // Health starts saying 141006: the activation goes, and can't be given again.
      healthAnswers[AMORE] = AMORE_HEALTH;
      await checkHealth();
      assert.equal((await amoreView()).ai, null);
      assert.deepEqual(await sendStatus.aiSendGate(AMORE), {
        allowed: false,
        reason: 'business_initiated_restricted',
      });
      const again = await developer.api.post(`/whatsapp/ai/sending/numbers/${AMORE}/ai`, {
        confirmNoOtherBot: true,
      });
      assert.equal(again.status, 409);
      assert.equal(errorOf(again).code, 'WHATSAPP_PAYMENT_RESTRICTED');
      // Staff replies carry on.
      await reply(leadId).expect(201);
    });

    it('blocks everything when another blocking error is listed with 141006 (same part or another)', async () => {
      const leadId = await chatOn(AMORE);
      for (const entities of [
        [
          {
            entity_type: 'WABA',
            id: '1',
            can_send_message: 'BLOCKED',
            errors: [{ error_code: 141006 }, { error_code: 368 }],
          },
        ],
        [
          { entity_type: 'WABA', id: '1', can_send_message: 'BLOCKED', errors: [{ error_code: 141006 }] },
          { entity_type: 'BUSINESS', id: '2', can_send_message: 'BLOCKED', errors: [{ error_code: 131031 }] },
        ],
      ]) {
        healthAnswers[AMORE] = { can_send_message: 'BLOCKED', entities };
        await checkHealth();
        const number = await amoreView();
        assert.equal(number.status, 'blocked');
        assert.equal(number.sendState, 'blocked');
        assert.equal(number.health.blockScope, 'all');
        const res = await reply(leadId);
        assert.equal(errorOf(res).code, 'WHATSAPP_SEND_BLOCKED');
      }
      assert.equal(sends().length, 0);
      // Health back to payment-only: the health block lifts, the restriction stays.
      healthAnswers[AMORE] = AMORE_HEALTH;
      await checkHealth();
      const number = await amoreView();
      assert.equal(number.status, 'unverified');
      assert.equal(number.sendState, 'business_initiated_restricted');
      await reply(leadId).expect(201);
    });

    it('a reply Meta refuses for payment (free allowance used up) blocks the number: one call, no retry', async () => {
      healthAnswers[AMORE] = AMORE_HEALTH;
      await checkHealth();
      const leadId = await chatOn(AMORE);
      sendAnswers.push(refusal(141006, null, { message: 'Payment method error' }));
      const res = await reply(leadId);
      assert.equal(res.status, 409);
      assert.equal(errorOf(res).code, 'WHATSAPP_SEND_BLOCKED');
      assert.equal(sends().length, 1, 'exactly one request, never retried');
      const number = await amoreView();
      assert.equal(number.status, 'blocked');
      assert.equal(number.statusReason, 'send_payment_refused');
      assert.equal(number.sendState, 'blocked');
      assert.equal(await WhatsAppMessage.countDocuments({ direction: 'out', status: 'failed' }), 1);
      // The next reply never reaches Meta, and the next health check doesn't undo the block.
      await checkHealth();
      assert.equal(errorOf(await reply(leadId)).code, 'WHATSAPP_SEND_BLOCKED');
      assert.equal(sends().length, 1);
      // Only a Developer lets staff try again (the restriction comes back with health).
      await developer.api.post(`/whatsapp/ai/sending/numbers/${AMORE}/reset`).expect(200);
      await checkHealth();
      assert.equal((await amoreView()).sendState, 'business_initiated_restricted');
      await reply(leadId).expect(201);
    });

    it('a template refused for payment restricts templates only; replies keep going; a reset clears it', async () => {
      const leadId = await chatOn(SERTA); // legacy, shared token, templates found from its account
      await reply(leadId).expect(201);
      sendAnswers.push(refusal(141006, null, { message: 'Payment method error' }));
      const res = await template(leadId);
      assert.equal(errorOf(res).code, 'WHATSAPP_BUSINESS_INITIATED_RESTRICTED');
      let number = (await brandView('serta')).numbers[0];
      assert.equal(number.status, 'verified', 'the number is not blocked');
      assert.equal(number.sendState, 'business_initiated_restricted');
      assert.equal(number.restriction.source, 'send');
      const sentBefore = sends().length;
      assert.equal(errorOf(await template(leadId)).details?.reason, 'business_initiated_restricted');
      assert.equal(sends().length, sentBefore, 'the second template never reaches Meta');
      await reply(leadId).expect(201);

      await developer.api.post(`/whatsapp/ai/sending/numbers/${SERTA}/reset`).expect(200);
      await template(leadId).expect(201);
      number = (await brandView('serta')).numbers[0];
      assert.equal(number.restriction, null);
      assert.equal(number.sendState, 'service_replies_eligible');
    });

    it('a failed delivery for payment: a template restricts, a reply blocks', async () => {
      const leadId = await chatOn(SERTA);
      const sentTemplate = (await template(leadId).expect(201)).body.data.message;
      const templateWamid = (await WhatsAppMessage.findById(sentTemplate.id).lean()).waMessageId;
      const errors = [{ code: 131042, title: 'Business eligibility payment issue' }];
      await post(statusUpdate(templateWamid, 'failed', { number: SERTA, errors })).expect(200);
      let number = (await brandView('serta')).numbers[0];
      assert.equal(number.status, 'verified');
      assert.equal(number.restriction.source, 'delivery');

      const sentReply = (await reply(leadId).expect(201)).body.data.message;
      const replyWamid = (await WhatsAppMessage.findById(sentReply.id).lean()).waMessageId;
      await post(statusUpdate(replyWamid, 'failed', { number: SERTA, errors })).expect(200);
      number = (await brandView('serta')).numbers[0];
      assert.equal(number.status, 'blocked');
      assert.equal(number.statusReason, 'delivery_payment_refused');
    });
  });

  // ---- Ticks ----

  it('applies delivered and read ticks in order, and never moves a message backwards', async () => {
    const leadId = await chatOn(DURFI);
    const sent = (await reply(leadId).expect(201)).body.data.message;
    const { waMessageId } = await WhatsAppMessage.findById(sent.id).lean();
    await post(statusUpdate(waMessageId, 'read')).expect(200);
    await post(statusUpdate(waMessageId, 'delivered')).expect(200);
    await post(statusUpdate(waMessageId, 'sent')).expect(200);
    assert.equal((await WhatsAppMessage.findById(sent.id).lean()).status, 'read');
  });

  it('applies a tick that arrives before the message is saved, as soon as it is', async () => {
    const leadId = await chatOn(DURFI);
    nextWamid = 'wamid.early.1';
    await applyStatuses([{ id: 'wamid.early.1', status: 'delivered' }]);
    assert.equal(await WhatsAppPendingStatus.countDocuments(), 1);
    const sent = (await reply(leadId).expect(201)).body.data.message;
    assert.equal(sent.status, 'delivered');
    assert.equal((await WhatsAppMessage.findById(sent.id).lean()).status, 'delivered');
    assert.equal(await WhatsAppPendingStatus.countDocuments(), 0);
  });

  it('marks a message failed after acceptance; only a number-level reason changes the number', async () => {
    const leadId = await chatOn(DURFI);
    const first = (await reply(leadId).expect(201)).body.data.message;
    const firstId = (await WhatsAppMessage.findById(first.id).lean()).waMessageId;
    await post(
      statusUpdate(firstId, 'failed', { errors: [{ code: 131026, title: 'Message undeliverable' }] }),
    ).expect(200);
    assert.equal((await WhatsAppMessage.findById(first.id).lean()).status, 'failed');
    assert.equal((await sendStatus.numberStatus(DURFI)).status, 'verified');

    const second = (await reply(leadId).expect(201)).body.data.message;
    const secondId = (await WhatsAppMessage.findById(second.id).lean()).waMessageId;
    await post(
      statusUpdate(secondId, 'failed', { errors: [{ code: 131042, title: 'Payment issue' }] }),
    ).expect(200);
    assert.equal((await sendStatus.numberStatus(DURFI)).status, 'blocked');
  });

  // ---- Webhooks ----

  it('stores a message delivered twice (also through two accounts) once: one lead, one notification, one turn for the AI', async () => {
    const payload = incoming({ from: nextPhone(), number: DURFI, account: DURFI_LEGACY_ACCOUNT });
    const item = await receive(payload);
    assert.equal(item.payload.accountId, DURFI_LEGACY_ACCOUNT, 'the account is kept');
    await Lead.updateOne({ _id: item.lead }, { $set: { assignedTo: owner.user._id } });
    const again = structuredClone(payload);
    again.entry[0].id = DURFI_WHATSAPP_ACCOUNT;
    await post(again).expect(200);
    await post(payload, DURFI_SECRET).expect(200);
    await processInboundLeadsSoon();
    assert.equal(await InboundLead.countDocuments(), 1);
    assert.equal(await WhatsAppMessage.countDocuments(), 1);
    assert.equal(await Lead.countDocuments(), 1);
    assert.ok((await Notification.countDocuments({ lead: item.lead })) <= 1);
    assert.equal((await WhatsAppConversation.findOne({ lead: item.lead }).lean()).inboundSeq, 1);
  });

  it('holds a message whose account belongs to another brand, and ignores that account’s ticks', async () => {
    const item = await receive(incoming({ from: nextPhone(), number: DURFI, account: SERTA_WABA }));
    assert.equal(item.status, 'failed');
    assert.equal(item.error.code, 'ACCOUNT_BRAND_MISMATCH');
    assert.equal(await Lead.countDocuments(), 0);
    assert.equal(await WhatsAppMessage.countDocuments(), 0);

    const leadId = await chatOn(DURFI);
    const sent = (await reply(leadId).expect(201)).body.data.message;
    const { waMessageId } = await WhatsAppMessage.findById(sent.id).lean();
    await post(statusUpdate(waMessageId, 'delivered', { account: SERTA_WABA })).expect(200);
    assert.equal((await WhatsAppMessage.findById(sent.id).lean()).status, 'pending');
    await post(statusUpdate(waMessageId, 'delivered', { account: DURFI_WHATSAPP_ACCOUNT })).expect(200);
    assert.equal((await WhatsAppMessage.findById(sent.id).lean()).status, 'delivered');
  });

  it('recognises Durfi’s new Messaging account, and files an unknown account’s message under its number’s brand only', async () => {
    // The new account is Durfi's through WHATSAPP_MESSAGING_ACCOUNTS alone (not in WHATSAPP_ACCOUNT_BRANDS).
    const fromNew = await receive(incoming({ from: nextPhone(), number: DURFI, account: DURFI_NEW_ACCOUNT }));
    assert.equal(fromNew.status, 'done');
    // The same account sending for another brand's number is held.
    const crossed = await receive(incoming({ from: nextPhone(), number: SERTA, account: DURFI_NEW_ACCOUNT }));
    assert.equal(crossed.error.code, 'ACCOUNT_BRAND_MISMATCH');

    // An account in no setting: processed as before, but only ever for the number's own brand.
    const UNKNOWN_ACCOUNT = '3330003330003';
    const serta = await receive(incoming({ from: nextPhone(), number: SERTA, account: UNKNOWN_ACCOUNT }));
    const durfi = await receive(incoming({ from: nextPhone(), number: DURFI, account: UNKNOWN_ACCOUNT }));
    assert.equal((await Lead.findById(serta.lead).lean()).brand, 'serta');
    assert.equal((await Lead.findById(durfi.lead).lean()).brand, 'durfi');
    assert.equal((await Lead.findById(fromNew.lead).lean()).brand, 'durfi');
    assert.deepEqual((await Lead.distinct('brand')).sort(), ['durfi', 'serta']);
    assert.equal(await Lead.countDocuments(), 3);
  });

  // ---- Switch and AI permission ----

  it('stops every send for a brand with the emergency switch, records who did it, and takes back the AI’s permission', async () => {
    const leadId = await chatOn(DURFI);
    await reply(leadId).expect(201);
    await developer.api
      .post(`/whatsapp/ai/sending/numbers/${DURFI}/ai`, { confirmNoOtherBot: true })
      .expect(200);
    assert.equal((await sendStatus.aiSendGate(DURFI)).allowed, true);

    await owner.api.patch('/whatsapp/ai/sending/brands/durfi', { enabled: false }).expect(403);
    await developer.api
      .patch('/whatsapp/ai/sending/brands/durfi', { enabled: false, note: 'Provider switch' })
      .expect(200);
    graphCalls = [];
    const res = await reply(leadId);
    assert.equal(res.status, 409);
    assert.equal(errorOf(res).code, 'WHATSAPP_SENDING_DISABLED');
    assert.equal(sends().length, 0);
    assert.equal((await sendStatus.aiSendGate(DURFI)).reason, 'switched_off');
    const audit = await AuditLog.findOne({ action: 'whatsapp.sending_update' })
      .sort({ createdAt: -1 })
      .lean();
    assert.equal(audit.changes.brand.to, 'durfi');
    assert.equal(audit.changes.sending.to, 'off');
    // Serta (same portfolio) is untouched.
    await reply(await chatOn(SERTA)).expect(201);

    await developer.api.patch('/whatsapp/ai/sending/brands/durfi', { enabled: true }).expect(200);
    await reply(leadId).expect(201);
    assert.deepEqual(await sendStatus.aiSendGate(DURFI), { allowed: false, reason: 'ai_not_activated' });
  });

  it('allows the AI only on a verified number, with confirmation that no other bot answers', async () => {
    const res = await developer.api.post(`/whatsapp/ai/sending/numbers/${DURFI}/ai`, {
      confirmNoOtherBot: true,
    });
    assert.equal(res.status, 409);
    assert.equal(errorOf(res).code, 'WHATSAPP_NOT_VERIFIED');
    await reply(await chatOn(DURFI)).expect(201);
    await developer.api.post(`/whatsapp/ai/sending/numbers/${DURFI}/ai`, {}).expect(400);
    await developer.api
      .post(`/whatsapp/ai/sending/numbers/${DURFI}/ai`, { confirmNoOtherBot: true })
      .expect(200);
    assert.equal((await sendStatus.aiSendGate(DURFI)).allowed, true);
    await developer.api.delete(`/whatsapp/ai/sending/numbers/${DURFI}/ai`).expect(200);
    assert.equal((await sendStatus.aiSendGate(DURFI)).reason, 'ai_not_activated');
    // Never on a brand that can't send.
    await developer.api
      .post(`/whatsapp/ai/sending/numbers/${SIMMONS}/ai`, { confirmNoOtherBot: true })
      .expect(409);
  });

  it('keeps everything after a restart, and treats a changed profile as unverified with the AI off', async () => {
    await reply(await chatOn(DURFI)).expect(201);
    await developer.api
      .post(`/whatsapp/ai/sending/numbers/${DURFI}/ai`, { confirmNoOtherBot: true })
      .expect(200);
    // A restart reads the stored status: nothing is reset, nothing is switched on by itself.
    await sendStatus.syncNumberStatuses();
    assert.equal((await sendStatus.numberStatus(DURFI)).status, 'verified');
    assert.equal((await sendStatus.aiSendGate(DURFI)).allowed, true);
    // Simulate a profile change (another account, token or number): the stored fingerprint no
    // longer matches.
    await WhatsAppNumberStatus.updateOne(
      { phoneNumberId: DURFI },
      { $set: { fingerprint: 'an-older-profile' } },
    );
    assert.equal((await sendStatus.numberStatus(DURFI)).status, 'unverified');
    assert.equal((await sendStatus.aiSendGate(DURFI)).allowed, false);
    await sendStatus.syncNumberStatuses();
    const stored = await WhatsAppNumberStatus.findOne({ phoneNumberId: DURFI }).lean();
    assert.equal(stored.status, 'unverified');
    assert.equal(stored.statusReason, 'profile_changed');
    assert.equal(stored.ai, null);
  });

  // ---- The independent lock: no accidental way back to legacy (partner billing) ----

  it('never lets a brand that has been independent fall back to legacy: settings changed or removed, restart, release', async () => {
    const { config } = await import('#config/env.js');
    const { resetSendingProfiles } = await import('#modules/whatsapp/sending-profile.js');
    const settings = config.whatsapp.sending;
    const saved = { ...settings };
    const reconfigure = async (changes) => {
      Object.assign(settings, changes);
      resetSendingProfiles();
      await sendStatus.syncNumberStatuses(); // what a restart does
    };
    const leadId = await chatOn(DURFI);
    await reply(leadId).expect(201); // the first independent send locks Durfi
    const stored = await WhatsAppBrandSending.findOne({ brand: 'durfi' }).lean();
    assert.equal(stored.independentLock.messagingAccountId, DURFI_NEW_ACCOUNT);
    assert.equal(stored.enabled, true, 'the lock never switches sending off by itself');
    const sertaLead = await chatOn(SERTA);
    try {
      // 1. Mode taken away, Messaging account left: legacy with an account is a setup problem.
      await reconfigure({ modes: 'simmons=disabled,amore=independent' });
      const durfi = await brandView('durfi');
      assert.equal(durfi.mode, 'legacy');
      assert.ok(durfi.problems.some((problem) => problem.code === 'legacy_with_messaging_account'));
      const sentBefore = sends().length;
      assert.equal(errorOf(await reply(leadId)).details?.reason, 'config_invalid');

      // 2. Every Durfi setting removed, then a restart: the stored lock still blocks legacy.
      await reconfigure({ messagingAccounts: '', outboundNumbers: `amore=${AMORE}`, appIds: '' });
      assert.equal((await brandView('durfi')).valid, true, 'a plain legacy profile again');
      const refused = await reply(leadId);
      assert.equal(refused.status, 409);
      assert.equal(errorOf(refused).details?.reason, 'independent_lock');
      const view = (await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200)).body.data;
      assert.equal(view.chat.sendBlock.reason, 'independent_lock');
      assert.equal((await sendStatus.aiSendGate(DURFI)).allowed, false);
      assert.equal((await brandView('durfi')).independentLock.blocksSending, true);
      assert.equal(sends().length, sentBefore, 'nothing reached Meta');

      // Incoming messages, leads and other brands carry on.
      const incomingItem = await receive(incoming({ from: nextPhone(), number: DURFI }));
      assert.equal(incomingItem.status, 'done');
      assert.equal((await Lead.findById(incomingItem.lead).lean()).brand, 'durfi');
      await reply(sertaLead).expect(201);

      // 3. Emergency rollback: disabled always stops it.
      await reconfigure({ modes: 'durfi=disabled,simmons=disabled,amore=independent' });
      assert.equal(errorOf(await reply(leadId)).details?.reason, 'mode_disabled');

      // 4. Releasing needs a Developer, a legacy (not independent) brand and a confirmation.
      await reconfigure({ modes: 'simmons=disabled,amore=independent' });
      await owner.api.post('/whatsapp/ai/sending/brands/durfi/release-independent', {}).expect(403);
      const unconfirmed = await developer.api.post(
        '/whatsapp/ai/sending/brands/durfi/release-independent',
        {},
      );
      assert.equal(errorOf(unconfirmed).code, 'CONFIRMATION_REQUIRED');
      await developer.api
        .post('/whatsapp/ai/sending/brands/durfi/release-independent', { confirmPartnerBilling: true })
        .expect(200);
      const audit = await AuditLog.findOne({ 'changes.independentLock.to': 'released' }).lean();
      assert.equal(audit.changes.independentLock.from, DURFI_NEW_ACCOUNT);
      await reply(leadId).expect(201);
      assert.equal(sends().at(-1).body.messaging_account_id, undefined, 'legacy, as released on purpose');
    } finally {
      Object.assign(settings, saved);
      resetSendingProfiles();
    }
    // Independent again: locked again, and there is nothing to release.
    await reply(leadId).expect(201);
    assert.ok((await WhatsAppBrandSending.findOne({ brand: 'durfi' }).lean()).independentLock);
    const stillIndependent = await developer.api.post(
      '/whatsapp/ai/sending/brands/durfi/release-independent',
      {
        confirmPartnerBilling: true,
      },
    );
    assert.equal(errorOf(stillIndependent).code, 'WHATSAPP_STILL_INDEPENDENT');
  });

  it('reports outgoing messages per brand: attempted, accepted, delivered, read, failed, delivery unknown', async () => {
    const leadId = await chatOn(DURFI);
    const delivered = (await reply(leadId).expect(201)).body.data.message;
    const read = (await reply(leadId).expect(201)).body.data.message;
    await reply(leadId).expect(201); // no tick yet
    sendAnswers.push(refusal(131026, null, { message: 'Message undeliverable' }));
    await reply(leadId).expect(409);
    for (const [id, status] of [
      [delivered.id, 'delivered'],
      [read.id, 'read'],
    ]) {
      const { waMessageId } = await WhatsAppMessage.findById(id).lean();
      await post(statusUpdate(waMessageId, status)).expect(200);
    }
    const report = (await overview()).report;
    assert.deepEqual(report.brands.durfi.staff, {
      attempted: 4,
      accepted: 3,
      delivered: 2,
      read: 1,
      failed: 1,
      deliveryUnknown: 1,
    });
  });

  it('never sends an independent message without its Messaging account, whatever the caller asks', async () => {
    const context = await sendStatus.sendingContext(DURFI, 'text');
    assert.equal(context.messagingAccountId, DURFI_NEW_ACCOUNT);
    assert.equal(context.token, DURFI_TOKEN);
    // The legacy brands' contexts never carry one.
    assert.equal((await sendStatus.sendingContext(SERTA, 'text')).messagingAccountId, null);
    // A number of another brand never gets Durfi's credentials.
    assert.equal((await sendStatus.sendingContext(SPRINGFIT_A, 'text')).token, MAIN_TOKEN);
    await assert.rejects(sendStatus.sendingContext(SIMMONS, 'text'), /switched off/);
    assert.ok(new MetaGraphError('x').diagnostics());
  });

  it('keeps WhatsApp leads and follow-up messages working for an independent brand', async () => {
    const from = nextPhone();
    const first = await receive(incoming({ from, number: DURFI }));
    assert.equal(first.outcome, 'created');
    const lead = await Lead.findById(first.lead).lean();
    assert.equal(lead.source, 'whatsapp');
    assert.equal(lead.brand, 'durfi');
    const second = await receive(incoming({ from, number: DURFI, text: 'Any offer?' }));
    assert.equal(second.outcome, 'message');
    assert.equal(String(second.lead), String(first.lead));
  });

  // ---- Conversation Routing (another app may own a chat) ----

  /** Verifies Durfi's number with one accepted reply and allows the AI on it. */
  async function durfiWithAi() {
    const leadId = await chatOn(DURFI);
    await reply(leadId).expect(201);
    await developer.api
      .post(`/whatsapp/ai/sending/numbers/${DURFI}/ai`, { confirmNoOtherBot: true })
      .expect(200);
    assert.equal((await sendStatus.aiSendGate(DURFI)).allowed, true);
    return leadId;
  }

  it('treats 131070 (another app owns the chat) as about that chat: the number stays verified, the AI stops', async () => {
    const leadId = await durfiWithAi();
    sendAnswers.push(
      refusal(131070, null, {
        message: 'Message failed to send because another app is controlling this thread now.',
      }),
    );
    const res = await reply(leadId);
    assert.equal(res.status, 409);
    assert.equal(errorOf(res).code, 'WHATSAPP_NOT_THREAD_OWNER');
    assert.doesNotMatch(errorOf(res).message, /partner|credit|billing|Kaleyra/i);
    const status = await sendStatus.numberStatus(DURFI);
    assert.equal(status.status, 'verified', 'one chat owned by another app says nothing about the number');
    assert.equal(status.lastFailure.kind, 'thread_control');
    assert.deepEqual(await sendStatus.aiSendGate(DURFI), { allowed: false, reason: 'ai_not_activated' });
    const number = (await brandView('durfi')).numbers.find((entry) => entry.phoneNumberId === DURFI);
    assert.equal(number.routing.source, 'send_131070');
    assert.equal(number.routing.count, 1);
    const attempt = await WhatsAppMessage.findOne({ direction: 'out', status: 'failed' }).lean();
    assert.equal(attempt.error.kind, 'thread_control');
    assert.equal(attempt.waMessageId, null);
    // Staff can still try other chats.
    await reply(await chatOn(DURFI)).expect(201);
  });

  /** Posts a webhook and lets the queue finish everything it holds. */
  async function settle(payload) {
    await post(payload).expect(200);
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      await processInboundLeadsSoon();
      if (!(await InboundLead.exists({ status: { $in: ['pending', 'processing'] } }))) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  const chatOf = async (from) => {
    const lead = await Lead.findOne({ source: 'whatsapp' }).sort({ createdAt: -1 }).lean();
    const conversation = await WhatsAppConversation.findOne({ lead: lead._id }).lean();
    return { lead, conversation, leadId: String(lead._id), from };
  };

  it('keeps an enquiry seen only as a standby copy: a lead, a read-only chat, no AI and no reply of any kind', async () => {
    await durfiWithAi();
    const sentBefore = sends().length;
    const from = nextPhone();
    await settle(standby('messages', { from, id: 'wamid.standby.1' }));
    const lead = await Lead.findOne({ source: 'whatsapp', brand: 'durfi' }).sort({ createdAt: -1 }).lean();
    assert.ok(lead, 'the enquiry became a lead');
    const message = await WhatsAppMessage.findOne({ waMessageId: 'wamid.standby.1' }).lean();
    assert.equal(message.origin, 'standby');
    assert.equal(message.direction, 'in');
    const conversation = await WhatsAppConversation.findOne({ lead: lead._id }).lean();
    assert.equal(conversation.standby.source, 'standby');

    await Lead.updateOne({ _id: lead._id }, { $set: { assignedTo: owner.user._id } });
    const view = (await owner.api.get(`/whatsapp/leads/${lead._id}`).expect(200)).body.data;
    assert.equal(view.chat.canSend, false);
    assert.equal(view.chat.sendBlock.code, 'WHATSAPP_READ_ONLY');
    assert.ok(view.chat.readOnly.since);
    assert.equal(view.messages.at(-1).origin, 'standby');

    const refused = await reply(String(lead._id));
    assert.equal(refused.status, 409);
    assert.equal(errorOf(refused).code, 'WHATSAPP_READ_ONLY');
    const template = await owner.api.post(`/whatsapp/leads/${lead._id}/templates`, {
      name: 'durfi_welcome',
      language: 'en',
    });
    assert.equal(errorOf(template).code, 'WHATSAPP_READ_ONLY');
    const reaction = await owner.api.post(`/whatsapp/leads/${lead._id}/messages/${message._id}/reaction`, {
      emoji: '👍',
    });
    assert.equal(errorOf(reaction).code, 'WHATSAPP_READ_ONLY');
    await owner.api.post(`/whatsapp/leads/${lead._id}/read`).expect(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(sends().length, sentBefore, 'nothing reached Meta');
    assert.equal(
      graphCalls.filter((call) => call.body?.status === 'read').length,
      0,
      'no blue ticks on a chat the CRM does not own',
    );
    const { processConversation } = await import('#modules/whatsapp/ai/ai.service.js');
    assert.equal(await processConversation(conversation._id), 'read_only');

    // The number is marked: AI replies stop until a Developer allows them again.
    const status = await sendStatus.numberStatus(DURFI);
    assert.equal(status.status, 'verified');
    assert.equal(status.ai, null);
    assert.equal(status.routing.source, 'standby');
  });

  it('stores a message seen as a standby copy and as a normal message once, in either order, with one lead', async () => {
    const from = nextPhone();
    await settle(standby('messages', { from, id: 'wamid.both.1' }));
    await settle(incoming({ from, number: DURFI, id: 'wamid.both.1' }));
    const second = nextPhone();
    await settle(incoming({ from: second, number: DURFI, id: 'wamid.both.2' }));
    await settle(standby('messages', { from: second, id: 'wamid.both.2' }));
    assert.equal(
      await WhatsAppMessage.countDocuments({ waMessageId: { $in: ['wamid.both.1', 'wamid.both.2'] } }),
      2,
    );
    assert.equal(await Lead.countDocuments(), 2);
    assert.equal(await InboundLead.countDocuments(), 2);
  });

  it('treats a later standby message from the same person as the same enquiry, and holds copies without a phone number', async () => {
    const from = nextPhone();
    await settle(standby('messages', { from, id: 'wamid.re.1' }));
    await settle(standby('messages', { from, id: 'wamid.re.2' }));
    assert.equal(await Lead.countDocuments(), 1, 'one lead for one enquiry');
    assert.equal(await WhatsAppMessage.countDocuments({ origin: 'standby' }), 2);

    const username = standby('messages', { from: undefined, id: 'wamid.re.3' });
    delete username.entry[0].changes[0].value.standby.messages[0].from;
    delete username.entry[0].changes[0].value.standby.contacts[0].wa_id;
    await settle(username);
    const held = await InboundLead.findOne({ externalId: 'wamid.re.3' }).lean();
    assert.equal(held.status, 'failed', 'held in the queue, not dropped');
    assert.equal(held.error.code, 'USERNAME_ONLY');
    assert.ok(held.dataEnc, 'kept (encrypted) so it can be added later');
    assert.equal(held.payload.standby, true);
    assert.equal(await Lead.countDocuments(), 1);
    const counted = await WhatsAppUnhandledEvent.findOne({ reason: 'username_only' }).lean();
    assert.equal(counted.detail, 'standby');
    assert.equal(counted.count, 1);
  });

  it('adds a standby copy from a customer who already has a normal lead to that lead, and leaves other normal leads alone', async () => {
    const from = nextPhone();
    const first = await receive(incoming({ from, number: DURFI, id: 'wamid.mixed.1' }));
    assert.equal(first.outcome, 'created');
    await settle(standby('messages', { from, id: 'wamid.mixed.2', at: new Date(Date.now() + 5000) }));
    assert.equal(await Lead.countDocuments(), 1, 'no second lead for the same customer');
    const item = await InboundLead.findOne({ externalId: 'wamid.mixed.2' }).lean();
    assert.equal(String(item.lead), String(first.lead));
    const chat = await WhatsAppConversation.findOne({ lead: first.lead }).lean();
    assert.equal(chat.standby.source, 'standby', 'the chat is read-only once another app owns it');
    assert.deepEqual(
      (await WhatsAppMessage.find({ conversation: chat._id }).sort({ at: 1 }).lean()).map((m) => m.origin),
      [null, 'standby'],
    );

    // Another customer writing normally at the same time: an ordinary lead and chat, not read-only.
    const other = await receive(incoming({ from: nextPhone(), number: DURFI, id: 'wamid.mixed.3' }));
    assert.equal(other.outcome, 'created');
    const otherChat = await WhatsAppConversation.findOne({ lead: other.lead }).lean();
    assert.equal(otherChat.standby ?? null, null);
    assert.equal(await Lead.countDocuments(), 2);
  });

  // ---- Standby copies of a brand not in WHATSAPP_STANDBY_LEADS (the default) ----

  it('keeps nothing of a standby copy for a brand without standby leads, but makes its existing chat read-only', async () => {
    const sentBefore = sends().length;
    const view = await brandView('serta');
    assert.equal(view.standbyLeads, false);
    assert.equal((await brandView('durfi')).standbyLeads, true);

    // A new customer seen only through standby: no lead, no chat, nothing queued.
    const stranger = nextPhone();
    await settle(
      standby('messages', { number: SERTA, account: SERTA_WABA, from: stranger, id: 'wamid.off.1' }),
    );
    await settle(
      standby('message_echoes', { number: SERTA, account: SERTA_WABA, from: stranger, id: 'wamid.off.2' }),
    );
    assert.equal(await Lead.countDocuments(), 0);
    assert.equal(await WhatsAppConversation.countDocuments(), 0);
    assert.equal(await InboundLead.countDocuments(), 0);

    // A customer the CRM already has a chat with: the copy isn't stored, but the chat is read-only.
    const from = nextPhone();
    const item = await receive(incoming({ from, number: SERTA, account: SERTA_WABA }));
    await Lead.updateOne({ _id: item.lead }, { $set: { assignedTo: owner.user._id } });
    const leadId = String(item.lead);
    await reply(leadId).expect(201);
    const later = new Date(Date.now() + 5000); // after the message the CRM got as the owner
    await settle(
      standby('messages', { number: SERTA, account: SERTA_WABA, from, id: 'wamid.off.3', at: later }),
    );
    await settle(standby('message_echoes', { number: SERTA, account: SERTA_WABA, from, id: 'wamid.off.4' }));
    assert.equal(
      await WhatsAppMessage.countDocuments({ waMessageId: { $in: ['wamid.off.3', 'wamid.off.4'] } }),
      0,
    );
    assert.equal(await InboundLead.countDocuments({ externalId: /off/ }), 0);
    assert.equal(errorOf(await reply(leadId)).code, 'WHATSAPP_READ_ONLY');
    assert.equal(sends().length, sentBefore + 1, 'only the reply sent before the copy reached Meta');
    assert.equal((await sendStatus.numberStatus(SERTA)).routing.source, 'standby');

    // Counted, without who or what.
    const rows = (await overview()).unhandled.filter((row) => row.brand === 'serta');
    const counts = Object.fromEntries(rows.map((row) => [`${row.reason}.${row.detail}`, row.count]));
    assert.deepEqual(counts, { 'standby_not_kept.message': 2, 'standby_not_kept.echo': 2 });
    const stored = JSON.stringify(await WhatsAppUnhandledEvent.find().lean());
    for (const secret of [
      from,
      stranger,
      from.slice(-6),
      'Is the sale still on',
      'Yes it is',
      'Asha',
      'bsuid',
    ]) {
      assert.equal(stored.includes(secret), false, `the counter keeps no ${secret}`);
    }
  });

  it('holds a normal message from a username (no phone number) in the queue instead of dropping it', async () => {
    const payload = incoming({ from: undefined, number: DURFI, id: 'wamid.user.1' });
    const message = payload.entry[0].changes[0].value.messages[0];
    delete message.from;
    message.from_user_id = 'IN.bsuid.2';
    payload.entry[0].changes[0].value.contacts = [{ profile: { name: 'Ravi' }, user_id: 'IN.bsuid.2' }];
    const item = await receive(payload);
    assert.equal(item.status, 'failed');
    assert.equal(item.error.code, 'USERNAME_ONLY');
    assert.ok(item.dataEnc, 'kept (encrypted)');
    assert.equal(item.payload.usernameOnly, true);
    assert.equal(await Lead.countDocuments(), 0);
    const row = (await overview()).unhandled.find((entry) => entry.reason === 'username_only');
    assert.equal(row.brand, 'durfi');
    assert.equal(row.detail, 'messages');
    assert.equal(row.count, 1);
  });

  it('counts handovers for a username, unknown fields and events without ids, and shows a typo in the brand list', async () => {
    await post(handover('control_taken', { from: undefined })).expect(200);
    await post({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: DURFI_NEW_ACCOUNT,
          changes: [
            { field: 'message_template_status_update', value: { metadata: { phone_number_id: DURFI } } },
            { field: 'messages', value: { metadata: {} } },
          ],
        },
      ],
    }).expect(200);
    const rows = (await overview()).unhandled;
    const find = (reason) => rows.find((row) => row.reason === reason);
    assert.equal(find('handover_no_phone').detail, 'control_taken');
    assert.equal(find('handover_no_phone').brand, 'durfi');
    assert.equal(find('unknown_field').detail, 'message_template_status_update');
    assert.equal(find('malformed').detail, 'messages');
    assert.equal(find('malformed').brand, null);
    const { issues } = await overview();
    assert.ok(issues.warnings.some((warning) => warning.message.includes('WHATSAPP_STANDBY_LEADS')));
    assert.equal(issues.problems.length, 0, 'a typo there never stops sending');
  });

  it('keeps the other app’s replies on the chat, read-only, with their ticks, and never starts a chat from one', async () => {
    const from = nextPhone();
    await settle(standby('messages', { from, id: 'wamid.echo.in' }));
    await settle(standby('message_echoes', { from, id: 'wamid.echo.out' }));
    const echo = await WhatsAppMessage.findOne({ waMessageId: 'wamid.echo.out' }).lean();
    assert.equal(echo.direction, 'out');
    assert.equal(echo.origin, 'other_app');
    assert.equal(echo.status, 'sent');
    assert.equal(echo.sentBy, null);
    await post(standby('statuses', { from, waMessageId: 'wamid.echo.out' })).expect(200);
    assert.equal((await WhatsAppMessage.findOne({ waMessageId: 'wamid.echo.out' }).lean()).status, 'read');
    const { leadId } = await chatOf(from);
    await Lead.updateOne({ _id: leadId }, { $set: { assignedTo: owner.user._id } });
    const view = (await owner.api.get(`/whatsapp/leads/${leadId}`).expect(200)).body.data;
    assert.equal(view.messages.at(-1).origin, 'other_app');
    assert.equal(view.messages.at(-1).text, 'Yes it is');
    const inbox = (await owner.api.get('/whatsapp/inbox').expect(200)).body.data.chats;
    assert.equal(inbox[0].lastDirection, 'out');
    assert.equal(inbox[0].lastFromOtherApp, true, 'the inbox says "Other app:", not "You:"');

    // Never counted as a CRM send, and a normal (non-standby) tick for it is ignored.
    const report = await sendStatus.outboundReport({ days: 1 });
    assert.equal(JSON.stringify(report).includes('"attempted":1'), false, 'the echo is not a CRM send');
    await post(
      statusUpdate('wamid.echo.out', 'failed', { errors: [{ code: 131042, title: 'Payment issue' }] }),
    ).expect(200);
    assert.equal((await WhatsAppMessage.findOne({ waMessageId: 'wamid.echo.out' }).lean()).status, 'read');
    assert.notEqual((await sendStatus.numberStatus(DURFI)).status, 'blocked');

    // An echo to someone the CRM has no chat with (e.g. the other app's broadcast) adds nothing.
    const stranger = nextPhone();
    await settle(standby('message_echoes', { from: stranger, id: 'wamid.echo.broadcast' }));
    assert.equal(await WhatsAppMessage.countDocuments({ waMessageId: 'wamid.echo.broadcast' }), 0);
    assert.equal(await Lead.countDocuments(), 1);
    assert.equal(await WhatsAppConversation.countDocuments(), 1);
  });

  it('follows handovers: a chat passed to the CRM can be answered, one taken away is read-only again', async () => {
    const from = nextPhone();
    await settle(standby('messages', { from, id: 'wamid.ho.1' }));
    const { leadId } = await chatOf(from);
    await Lead.updateOne({ _id: leadId }, { $set: { assignedTo: owner.user._id } });
    assert.equal(errorOf(await reply(leadId)).code, 'WHATSAPP_READ_ONLY');

    await post(handover('control_passed', { from })).expect(200);
    await reply(leadId).expect(201);
    await post(handover('control_taken', { from })).expect(200);
    assert.equal(errorOf(await reply(leadId)).code, 'WHATSAPP_READ_ONLY');

    // A customer message that reaches the CRM as the owner makes the chat the CRM's again; an
    // older standby copy arriving late doesn't take it back.
    const now = Date.now();
    await settle(incoming({ from, number: DURFI, id: 'wamid.ho.2', at: new Date(now) }));
    await settle(standby('messages', { from, id: 'wamid.ho.0', at: new Date(now - 60_000) }));
    assert.equal((await WhatsAppConversation.findOne({ lead: leadId }).lean()).standby, null);
    await reply(leadId).expect(201);
  });

  it('never applies a standby tick to our own messages', async () => {
    const leadId = await chatOn(DURFI);
    const sent = (await reply(leadId).expect(201)).body.data.message;
    const { waMessageId } = await WhatsAppMessage.findById(sent.id).lean();
    await post(standby('statuses', { from: nextPhone(), waMessageId })).expect(200);
    assert.equal((await WhatsAppMessage.findById(sent.id).lean()).status, 'pending');
  });

  it('holds routing events from another brand’s account without marking the number', async () => {
    await post(standby('messages', { from: nextPhone(), id: 'wamid.sb.x', account: SERTA_WABA })).expect(200);
    await post(handover('control_passed', { from: nextPhone(), account: SERTA_WABA })).expect(200);
    assert.equal((await sendStatus.numberStatus(DURFI)).routing ?? null, null);
    assert.equal(await InboundLead.countDocuments(), 0);
  });

  it('records a 131070 delivery failure as a routing sign, without refusing the number', async () => {
    const leadId = await durfiWithAi();
    const sent = (await reply(leadId).expect(201)).body.data.message;
    const { waMessageId } = await WhatsAppMessage.findById(sent.id).lean();
    await post(
      statusUpdate(waMessageId, 'failed', {
        errors: [{ code: 131070, title: 'Another app is controlling this thread' }],
      }),
    ).expect(200);
    assert.equal((await WhatsAppMessage.findById(sent.id).lean()).status, 'failed');
    const status = await sendStatus.numberStatus(DURFI);
    assert.equal(status.status, 'verified');
    assert.equal(status.ai, null);
    assert.equal(status.routing.source, 'delivery_131070');
  });
});
