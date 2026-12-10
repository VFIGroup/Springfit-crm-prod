/**
 * MyOperator (IVR) calls: Webhooks v2 "call.summary" events posted to /webhooks/myoperator.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

const URL_ = `${API}/webhooks/myoperator`;
const AMORE_KEY = 'a'.repeat(40);
const SERTA_KEY = 'b'.repeat(40);

let server;
let Lead;
let LeadActivity;
let InboundLead;
let IvrCall;
let processInboundLeadsSoon;
let counter = 0;

function summary({
  status = 'bridged',
  direction = 'incoming',
  category = 'incoming',
  number = '9876543210',
  eventType = 'call.summary',
  id,
} = {}) {
  const callId = id ?? `15.17761444${counter++}.2922`;
  return {
    company_id: '6836cad944e39380',
    event_id: `event-${callId}`,
    event_type: eventType,
    event_sequence: 1,
    timestamp: '2026-12-09T05:29:28.838Z',
    channel: 'call',
    direction,
    session_id: callId,
    system_identifier: '',
    customer_identifier: number,
    payload: {
      id: callId,
      direction,
      customer_number: number,
      status,
      started_at: '2026-12-09T05:28:04+00:00',
      ended_at: '2026-12-09T05:29:26+00:00',
      category,
      location: 'KA, IN',
      duration: 82,
      legs: [
        {
          leg_index: 1,
          agent: null,
          result: 'connected',
          type: 'customer',
          department: { id: 'd1', name: 'Sales' },
        },
        {
          leg_index: 2,
          agent: { name: 'Agent One' },
          dial_status: 'BUSY',
          result: 'not_answered',
          type: 'agent',
          department: { id: 'd1', name: 'Sales' },
        },
        ...(status === 'bridged'
          ? [
              {
                leg_index: 3,
                agent: { name: 'Rekha' },
                dial_status: 'ANSWER',
                result: 'answered',
                type: 'agent',
                department: { id: 'd1', name: 'Sales' },
              },
            ]
          : []),
      ],
      comments: [{ content: 'Wants a queen size' }],
    },
  };
}

const send = (body, key = AMORE_KEY) => request(server.app).post(URL_).set('x-crm-key', key).send(body);

async function waitForLeads(count = 1) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    processInboundLeadsSoon();
    const leads = await Lead.find({}).lean();
    if (leads.length >= count) return leads;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error('leads not created');
}

async function waitForCalls(leadId, count) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    processInboundLeadsSoon();
    const calls = await IvrCall.find({ lead: leadId }).sort({ startedAt: 1, _id: 1 }).lean();
    if (calls.length >= count) return calls;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error('calls not stored');
}

describe('MyOperator calls', () => {
  before(async () => {
    server = await startTestServer({
      env: { MYOPERATOR_WEBHOOK_KEYS: `amore=${AMORE_KEY}, serta=${SERTA_KEY}` },
    });
    ({ Lead } = await import('#modules/lead/lead.model.js'));
    ({ LeadActivity } = await import('#modules/lead/lead-activity.model.js'));
    ({ InboundLead } = await import('#modules/integration/inbound-lead.model.js'));
    ({ IvrCall } = await import('#modules/ivr/ivr-call.model.js'));
    ({ processInboundLeadsSoon } = await import('#modules/integration/inbound-lead.worker.js'));
  });
  after(() => server.stop());
  beforeEach(async () => {
    await Promise.all([
      Lead.deleteMany({}),
      InboundLead.deleteMany({}),
      LeadActivity.deleteMany({}),
      IvrCall.deleteMany({}),
    ]);
  });

  it('turns an incoming call into a lead for the account’s brand', async () => {
    await send(summary()).expect(200);
    const [lead] = await waitForLeads();
    assert.equal(lead.brand, 'amore');
    assert.equal(lead.source, 'ivr');
    assert.equal(lead.name, 'Phone caller');
    assert.equal(lead.campaign.formName, 'Phone call');
    assert.equal(lead.campaign.name, 'Sales');
    assert.equal(new Date(lead.receivedAt).toISOString(), '2026-12-09T05:28:04.000Z');
    const answers = Object.fromEntries(lead.formAnswers.map((a) => [a.question, a.answer]));
    assert.equal(answers.Call, 'Answered');
    assert.equal(answers['Answered by'], 'Rekha');
    assert.equal(answers['Talk time'], '1 min 22 s');
    assert.equal(answers['Call note'], 'Wants a queen size');
    assert.ok(!lead.formAnswers.some((a) => a.answer.includes('9876543210')));
  });

  it('records missed calls, and uses the key to pick the brand', async () => {
    await send(summary({ status: 'missed' }), SERTA_KEY).expect(200);
    const [lead] = await waitForLeads();
    assert.equal(lead.brand, 'serta');
    assert.equal(lead.campaign.formName, 'Missed call');
    assert.ok(!lead.formAnswers.some((a) => a.question === 'Answered by'));
  });

  it('merges a second call from the same number, and stores a redelivered event once', async () => {
    const first = summary();
    await send(first).expect(200);
    await send(first).expect(200); // MyOperator retry
    await waitForLeads();
    await send(summary({ status: 'missed' })).expect(200);
    const deadline = Date.now() + 3000;
    let lead;
    while (Date.now() < deadline) {
      processInboundLeadsSoon();
      lead = await Lead.findOne({}).lean();
      if (lead.enquiryCount === 2) break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.equal(await Lead.countDocuments({}), 1);
    assert.equal(lead.enquiryCount, 2);
    assert.equal(await InboundLead.countDocuments({}), 2);
  });

  it('ignores outgoing calls, campaigns and other events', async () => {
    for (const body of [
      summary({ direction: 'outgoing', category: 'oneway' }),
      summary({ category: 'obd' }),
      summary({ eventType: 'call.end' }),
      summary({ eventType: 'call.initiated' }),
    ]) {
      const res = await send(body).expect(200);
      assert.ok(res.body.ignored);
    }
    assert.equal(await InboundLead.countDocuments({}), 0);
  });

  it('puts calls on the IVR desk (not the Leads tab), filterable by call result and department', async () => {
    await send(summary({ number: '9876500001' })).expect(200);
    await send(summary({ number: '9876500002', status: 'missed' })).expect(200);
    await waitForLeads(2);
    const { api } = await server.signedIn({ role: 'super-admin' });
    assert.equal((await api.get('/leads?view=all')).body.data.pagination.total, 0);

    const list = async (query) => (await api.get(`/ivr/leads?${query}`)).body.data.leads.length;
    assert.equal(await list('call=missed'), 1);
    assert.equal(await list('call=answered'), 1);
    assert.equal(await list('department=Sales'), 2);
    assert.equal(await list('department=Nope'), 0);
    assert.equal((await api.get('/ivr/leads?call=bogus')).status, 400);
    const config = (await api.get('/leads/config')).body.data;
    assert.deepEqual(config.ivr.departments, ['Sales']);
    assert.equal(config.ivr.callResults[0].key, 'missed');
  });

  it('stores each call with the agents the IVR rang', async () => {
    const first = summary();
    await send(first).expect(200);
    await send(first).expect(200); // MyOperator retry: still one call
    const [lead] = await waitForLeads();
    const calls = await waitForCalls(lead._id, 1);
    assert.equal(calls[0].status, 'answered');
    assert.equal(calls[0].answeredBy, 'Rekha');
    assert.equal(calls[0].duration, 82);
    assert.equal(calls[0].department, 'Sales');
    assert.equal(new Date(calls[0].endedAt).toISOString(), '2026-12-09T05:29:26.000Z');
    assert.deepEqual(
      calls[0].agentsTried.map(({ name, result }) => ({ name, result })),
      [
        { name: 'Agent One', result: 'not_answered' },
        { name: 'Rekha', result: 'answered' },
      ],
    );

    await send(summary({ status: 'missed' })).expect(200);
    const both = await waitForCalls(lead._id, 2);
    assert.equal(both.length, 2);
    const updated = await Lead.findById(lead._id).lean();
    assert.equal(updated.ivrCallCount, 2);
    assert.equal(updated.lastIvrCall.status, 'missed');
  });

  it('refuses a missing or wrong key', async () => {
    assert.equal((await request(server.app).post(URL_).send(summary())).status, 401);
    assert.equal((await send(summary(), 'c'.repeat(40))).status, 401);
    assert.equal(await InboundLead.countDocuments({}), 0);
  });
});
