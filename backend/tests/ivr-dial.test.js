/**
 * Calling customers from the CRM through MyOperator (click to call, OBD API), and MyOperator's
 * summaries of outgoing calls. MyOperator is faked (globalThis.fetch). See docs/calls.md.
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const WEBHOOK_KEY = 's'.repeat(40);
const OBD_URL = 'https://obd.example/obd-api-v1';
// Springfit has two MyOperator accounts; Serta can't call from the CRM.
const FIRST = {
  companyId: 'company-one',
  apiKey: 'key-one-1234',
  secret: 'secret-one-1234',
  ivr: 'ivr-one-1234',
};
const SECOND = {
  companyId: 'company-two',
  apiKey: 'key-two-1234',
  secret: 'secret-two-1234',
  ivr: 'ivr-two-1234',
};
const account = (brand, a) => `${brand}=${a.companyId}|${a.apiKey}|${a.secret}|${a.ivr}`;

let server;
let Lead;
let IvrAgent;
let OutboundCall;
let InboundLead;
let ingestLead;
let caller;
let phoneCounter = 0;
let callCounter = 0;
let dials;
let obdAnswer;

const nextPhone = () => `98765${String(++phoneCounter).padStart(5, '0')}`;

/** A lead owned by `owner`. */
async function leadFor(owner, { brand = 'springfit', phone = nextPhone() } = {}) {
  const { lead } = await ingestLead(
    { name: 'Asha Demo', phone, brand, source: 'manual', receivedAt: new Date() },
    { placement: { assignedTo: owner.user._id } },
  );
  await Lead.updateOne({ _id: lead._id }, { $set: { assignedTo: owner.user._id } });
  return { id: String(lead._id), phone };
}

/** MyOperator's summary of an outgoing call. */
function outgoing({
  number,
  reference,
  status = 'bridged',
  agentUuid = 'agent-uuid-1',
  category = 'outgoing',
} = {}) {
  const id = `out.${++callCounter}`;
  return {
    company_id: FIRST.companyId,
    event_type: 'call.summary',
    direction: 'outgoing',
    session_id: id,
    customer_identifier: number,
    ...(reference && { reference_id: reference }),
    payload: {
      id,
      direction: 'outgoing',
      category,
      customer_number: number,
      status,
      started_at: new Date().toISOString(),
      ended_at: new Date(Date.now() + 70_000).toISOString(),
      duration: status === 'bridged' ? 64 : 0,
      recording_filename: status === 'bridged' ? 'abc123-v2.mp3' : undefined,
      legs: [
        {
          type: 'agent',
          agent: { uuid: agentUuid, name: 'Ravi MO' },
          result: 'answered',
          dial_status: 'ANSWER',
        },
        { type: 'customer', result: status === 'bridged' ? 'answered' : 'not_answered' },
      ],
    },
  };
}

const webhook = (body) =>
  request(server.app).post(`${API}/webhooks/myoperator`).set('x-crm-key', WEBHOOK_KEY).send(body);

describe('Calling customers from the CRM (MyOperator click to call)', () => {
  before(async () => {
    server = await startTestServer({
      env: {
        MYOPERATOR_WEBHOOK_KEYS: `springfit=${WEBHOOK_KEY}`,
        MYOPERATOR_API_TOKENS: `springfit=${'t'.repeat(32)}`,
        MYOPERATOR_CALL_ACCOUNTS: `${account('springfit', FIRST)}, ${account('springfit', SECOND)}`,
        MYOPERATOR_OBD_URL: OBD_URL,
      },
    });
    ({ Lead } = await import('#modules/lead/lead.model.js'));
    ({ IvrAgent } = await import('#modules/ivr/ivr-agent.model.js'));
    ({ OutboundCall } = await import('#modules/ivr/outbound-call.model.js'));
    ({ InboundLead } = await import('#modules/integration/inbound-lead.model.js'));
    ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
    caller = await server.signedIn({ role: 'sales-exec', name: 'Ravi Demo' });
  });
  after(() => server.stop());

  beforeEach(async () => {
    await Promise.all([
      Lead.deleteMany({}),
      IvrAgent.deleteMany({}),
      OutboundCall.deleteMany({}),
      InboundLead.deleteMany({}),
    ]);
    await IvrAgent.create({
      uuid: 'agent-uuid-1',
      name: 'Ravi MO',
      nameKey: 'ravi mo',
      user: caller.user._id,
    });
    dials = [];
    obdAnswer = () => new Response(JSON.stringify({ status: 'success', code: 200 }), { status: 200 });
    mock.method(globalThis, 'fetch', async (url, init) => {
      if (String(url) === OBD_URL) {
        dials.push({ headers: init.headers, body: JSON.parse(init.body) });
        return obdAnswer();
      }
      throw new Error(`unexpected fetch ${url}`);
    });
  });
  afterEach(() => mock.restoreAll());

  it('says which brands can call and whether the person is set up', async () => {
    const res = await caller.api.get('/leads/calling').expect(200);
    assert.deepEqual(res.body.data, { brands: ['springfit'], linked: true, callable: ['springfit'] });
    const newcomer = await server.signedIn({ role: 'sales-exec', name: 'New Demo' });
    const none = (await newcomer.api.get('/leads/calling')).body.data;
    assert.deepEqual([none.linked, none.callable], [false, []]);
  });

  it('only calls for a brand the person has a MyOperator user in', async () => {
    const callable = async () => (await caller.api.get('/leads/calling')).body.data.callable;
    const agent = { uuid: 'agent-uuid-1' };
    const lead = await leadFor(caller);
    // Another brand's user: MyOperator would refuse, so nothing is dialled.
    for (const other of [
      { companyIds: ['company-serta'], brands: ['serta'] },
      { companyIds: [], brands: ['serta'] },
    ]) {
      await IvrAgent.updateOne(agent, { $set: other });
      assert.deepEqual(await callable(), []);
      const res = await caller.api.post(`/leads/${lead.id}/call`).expect(409);
      assert.equal(res.body.error?.code ?? res.body.code, 'NOT_A_CALLER');
    }
    assert.equal(dials.length, 0);
    // Seen only in this brand's calls so far, account not known yet: fine.
    await IvrAgent.updateOne(agent, { $set: { companyIds: [], brands: ['springfit'] } });
    assert.deepEqual(await callable(), ['springfit']);
    // Two users: the one for the lead's brand places the call.
    await IvrAgent.create({
      uuid: 'agent-uuid-serta',
      name: 'Ravi Serta',
      nameKey: 'ravi serta',
      user: caller.user._id,
      companyIds: ['company-serta'],
      brands: ['serta'],
    });
    await caller.api.post(`/leads/${lead.id}/call`).expect(201);
    assert.equal(dials[0].body.user_id, 'agent-uuid-1');
  });

  it('asks MyOperator to ring the person, then the customer, without giving the browser the number', async () => {
    const lead = await leadFor(caller);
    const res = await caller.api.post(`/leads/${lead.id}/call`).expect(201);
    assert.equal(res.body.data.call.status, 'dialing');
    assert.equal(res.body.data.call.direction, 'outgoing');
    assert.ok(!JSON.stringify(res.body).includes(lead.phone));

    assert.equal(dials.length, 1);
    const [{ headers, body }] = dials;
    assert.equal(headers['x-api-key'], FIRST.apiKey);
    assert.equal(headers['secret-key'], FIRST.secret);
    assert.equal(body.company_id, FIRST.companyId);
    assert.equal(body.secret_token, FIRST.secret);
    assert.equal(body.type, '1');
    assert.equal(body.user_id, 'agent-uuid-1');
    assert.equal(body.number, `+91${lead.phone}`);
    assert.equal(body.public_ivr_id, FIRST.ivr);
    const stored = await OutboundCall.findOne({}).lean();
    assert.equal(body.reference_id, stored.reference);
    assert.equal(String(stored.placedBy), String(caller.user._id));

    const audit = await server.models.AuditLog.findOne({ action: 'lead.call' }).lean();
    assert.ok(audit, 'the call is in the activity log');
  });

  it('calls through the MyOperator account the person is in', async () => {
    await IvrAgent.updateOne({ uuid: 'agent-uuid-1' }, { $set: { companyIds: [SECOND.companyId] } });
    const lead = await leadFor(caller);
    await caller.api.post(`/leads/${lead.id}/call`).expect(201);
    assert.equal(dials[0].body.company_id, SECOND.companyId);
    assert.equal(dials[0].headers['x-api-key'], SECOND.apiKey);
  });

  it('refuses brands that aren’t set up, people without a MyOperator user, and other people’s leads', async () => {
    const serta = await leadFor(caller, { brand: 'serta' });
    const notSetUp = await caller.api.post(`/leads/${serta.id}/call`).expect(409);
    assert.equal(notSetUp.body.error?.code ?? notSetUp.body.code, 'CALLING_NOT_SET_UP');

    const newcomer = await server.signedIn({ role: 'sales-exec', name: 'Newcomer Demo' });
    const own = await leadFor(newcomer);
    const notLinked = await newcomer.api.post(`/leads/${own.id}/call`).expect(409);
    assert.equal(notLinked.body.error?.code ?? notLinked.body.code, 'NOT_A_CALLER');

    const theirs = await leadFor(newcomer);
    await caller.api.post(`/leads/${theirs.id}/call`).expect(404);
    assert.equal(dials.length, 0);
  });

  it('allows one call at a time, and says when MyOperator refuses', async () => {
    const lead = await leadFor(caller);
    await caller.api.post(`/leads/${lead.id}/call`).expect(201);
    const busy = await caller.api.post(`/leads/${lead.id}/call`).expect(409);
    assert.equal(busy.body.error?.code ?? busy.body.code, 'CALL_IN_PROGRESS');
    assert.equal(dials.length, 1);

    await OutboundCall.deleteMany({});
    obdAnswer = () =>
      new Response(JSON.stringify({ status: 'error', message: 'Invalid public_ivr_id' }), { status: 400 });
    const refused = await caller.api.post(`/leads/${lead.id}/call`).expect(422);
    assert.match(refused.body.message, /Invalid public_ivr_id/);
    const failed = await OutboundCall.findOne({}).lean();
    assert.equal(failed.status, 'failed');
    // A refused call doesn't block the next one.
    obdAnswer = () => new Response(JSON.stringify({ status: 'success' }), { status: 200 });
    await caller.api.post(`/leads/${lead.id}/call`).expect(201);
  });

  it('fills in the result, talk time and recording when MyOperator’s summary comes back', async () => {
    const lead = await leadFor(caller);
    const placed = (await caller.api.post(`/leads/${lead.id}/call`).expect(201)).body.data.call;
    const { reference } = await OutboundCall.findById(placed.id).lean();

    const summary = outgoing({ number: lead.phone, reference });
    await webhook(summary).expect(200);
    await webhook(summary).expect(200); // redelivered: still one call
    await webhook(outgoing({ number: lead.phone, reference })).expect(200); // same call, new id: still one

    const res = await caller.api.get(`/leads/${lead.id}/call/${placed.id}`).expect(200);
    assert.equal(res.body.data.call.status, 'answered');
    assert.equal(res.body.data.call.ended, true);
    assert.equal(res.body.data.call.duration, 64);
    assert.equal(res.body.data.call.hasRecording, true);
    assert.equal(await OutboundCall.countDocuments({}), 1);
    assert.equal(await Lead.countDocuments({}), 1, 'no lead is made from an outgoing call');
    assert.equal(await InboundLead.countDocuments({}), 0);

    const history = (await caller.api.get(`/leads/${lead.id}/ivr-calls`).expect(200)).body.data.calls;
    assert.equal(history.length, 1);
    assert.equal(history[0].direction, 'outgoing');
    assert.equal(history[0].placedBy.name, 'Ravi Demo');
  });

  it('matches a summary without our reference by the person and the number', async () => {
    const lead = await leadFor(caller);
    const placed = (await caller.api.post(`/leads/${lead.id}/call`).expect(201)).body.data.call;
    await webhook(outgoing({ number: lead.phone, status: 'missed' })).expect(200);
    const call = await OutboundCall.findById(placed.id).lean();
    assert.equal(call.status, 'not_answered');
    assert.equal(await OutboundCall.countDocuments({}), 1);
  });

  it('tells talk time from ringing, and a customer who didn’t pick up from our side not picking up', async () => {
    const { outgoingStatus, talkSeconds } = await import('#modules/ivr/ivr-dial.js');
    const read = (call) => [outgoingStatus(call), talkSeconds(call, outgoingStatus(call))];
    // From the MyOperator app our person is "connected", never "answered".
    const ours = { type: 'agent', result: 'connected', dial_status: '', talk_duration: 40 };
    const customer = (result, dial, talk) => ({
      type: 'customer',
      result,
      dial_status: dial,
      talk_duration: talk,
    });
    const answered = { status: 'bridged', duration: 37, legs: [ours, customer('answered', 'ANSWER', 20)] };
    assert.deepEqual(read(answered), ['answered', 20]);
    const noAnswer = {
      status: 'missed',
      duration: 40,
      legs: [ours, customer('not_answered', 'NOANSWER', null)],
    };
    assert.deepEqual(read(noAnswer), ['not_answered', 0]);
    const busy = { status: 'missed', duration: 61, legs: [ours, customer('not_answered', 'BUSY', null)] };
    assert.deepEqual(read(busy), ['busy', 0]);
    // From the CRM, when our person's phone rang out.
    const missedByUs = {
      status: 'missed',
      duration: 30,
      legs: [{ type: 'agent', result: 'not_answered', dial_status: 'NOANSWER' }],
    };
    assert.deepEqual(read(missedByUs), ['agent_missed', 0]);
    assert.deepEqual(read({ status: 'bridged', duration: 64 }), ['answered', 64]); // no legs sent
  });

  it('keeps calls made from the MyOperator app on the lead, and never makes a lead', async () => {
    const lead = await leadFor(caller);
    const res = await webhook(outgoing({ number: lead.phone })).expect(200);
    assert.ok(!res.body.ignored);
    const [call] = await OutboundCall.find({}).lean();
    assert.equal(call.via, 'myoperator_app');
    assert.equal(String(call.lead), lead.id);
    assert.equal(String(call.placedBy), String(caller.user._id));

    // A number with no lead, and an automated campaign: left out.
    assert.ok((await webhook(outgoing({ number: nextPhone() })).expect(200)).body.ignored);
    assert.ok((await webhook(outgoing({ number: lead.phone, category: 'obd' })).expect(200)).body.ignored);
    assert.equal(await OutboundCall.countDocuments({}), 1);
    assert.equal(await Lead.countDocuments({}), 1);
    assert.equal(await InboundLead.countDocuments({}), 0);
  });
});
