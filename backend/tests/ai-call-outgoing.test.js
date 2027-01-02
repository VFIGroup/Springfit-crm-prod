/** Calls the Bolna AI places: who may be called, when, and never twice. docs/ai-calls.md */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import { AGENTS, bolnaEnv, execution, fakeBolna } from './fake-bolna.js';
import { startTestServer } from './helpers.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let server;
let m;
let engine;
let results;
let config;
let settings;
let ingestLead;
let bolna;
let boss;
let noon; // today at 12:00 IST: inside calling hours whenever the tests run
let counter = 0;
const nextPhone = () => `98600${String(++counter).padStart(5, '0')}`;

async function enquiry({ brand = 'durfi', source = 'meta', age = 2 * HOUR, set = {}, campaign } = {}) {
  const phone = nextPhone();
  const { lead } = await ingestLead({
    name: 'Asha Demo',
    phone,
    email: `${phone}@example.com`,
    brand,
    source,
    campaign,
    receivedAt: new Date(noon - age),
  });
  await m.Lead.updateOne({ _id: lead._id }, { $set: { receivedAt: new Date(noon - age), ...set } });
  return m.Lead.findById(lead._id).lean();
}
const setLimits = async (set) => {
  await m.AiCallSettings.updateOne({ key: 'default' }, { $set: set }, { upsert: true });
  settings.resetAiCallSettingsCache();
};
const finish = async (call, more) => {
  const at = { ...execution({ incoming: false, ...more }), id: call.executionId };
  bolna.calls.set(call.executionId, at);
  await results.syncExecution(call.executionId);
};

describe('Calls the AI places', () => {
  before(async () => {
    server = await startTestServer({
      env: {
        ...bolnaEnv('live'),
        MYOPERATOR_CALL_ACCOUNTS: 'durfi=company-one|key-one-1234|secret-one-1234|ivr-one-1234',
      },
    });
    const [lead, activity, outbound, ai, audience] = await Promise.all([
      import('#modules/lead/lead.model.js'),
      import('#modules/lead/lead-activity.model.js'),
      import('#modules/ivr/outbound-call.model.js'),
      import('#modules/ai-call/ai-call.model.js'),
      import('#modules/audience/audience.model.js'),
    ]);
    m = { ...lead, ...activity, ...outbound, ...ai, ...audience };
    engine = await import('#modules/ai-call/ai-call.engine.js');
    results = await import('#modules/ai-call/ai-call.results.js');
    settings = await import('#modules/ai-call/ai-call.settings.js');
    ({ config } = await import('#config/env.js'));
    ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
    const { startOfDayIST } = await import('#modules/distribution/office-hours.js');
    noon = new Date(startOfDayIST().getTime() + 12 * HOUR);
    await m.AiCall.init();
    boss = await server.signedIn({ role: 'super-admin', name: 'Boss Demo' });
  });
  after(() => server.stop());

  beforeEach(async () => {
    await Promise.all(
      [
        m.Lead,
        m.LeadActivity,
        m.OutboundCall,
        m.AiCall,
        m.AiCallOptOut,
        m.AiCallSettings,
        m.AudienceContact,
      ].map((model) => model.deleteMany({})),
    );
    await setLimits({ 'brands.durfi': { outgoing: true, outgoingSince: new Date(noon - 30 * DAY) } });
    bolna = fakeBolna();
  });
  afterEach(() => mock.restoreAll());

  it('calls a new enquiry once, sending Bolna only what the call needs', async () => {
    const lead = await enquiry();
    assert.equal(await engine.callNewEnquiries(noon), 1);
    assert.equal(await engine.callNewEnquiries(noon), 0);
    assert.equal(bolna.placed.length, 1);
    const [sent] = bolna.placed;
    assert.equal(sent.agent_id, AGENTS.durfi.out);
    assert.equal(sent.from_phone_number, AGENTS.durfi.number);
    assert.deepEqual(Object.keys(sent).sort(), [
      'agent_id',
      'from_phone_number',
      'recipient_phone_number',
      'user_data',
    ]);
    assert.deepEqual(Object.keys(sent.user_data).sort(), [
      'brand',
      'city',
      'crm_ref',
      'customer_name',
      'product',
    ]);
    assert.doesNotMatch(JSON.stringify(sent), /example\.com/);

    await finish(await m.AiCall.findOne({ lead: lead._id }).lean(), {
      answers: { Interested: ['very', 'Yes'] },
    });
    const after = await m.Lead.findById(lead._id).lean();
    assert.equal(after.status, 'new', 'staff decide the status');
    assert.equal(after.callAttempts, 0, 'AI calls don’t count towards the 6 attempts');
    assert.equal(await m.LeadActivity.countDocuments({ lead: lead._id, type: 'ai_call' }), 1);
    assert.equal(await engine.callNewEnquiries(new Date(noon.getTime() + 4 * HOUR)), 0, 'already spoken to');
  });

  it('leaves out everyone it must not call', async () => {
    await enquiry({ age: 10 * MINUTE }); // staff still have their 30 minutes
    await enquiry({ age: 8 * DAY }); // TRAI: seven days
    await enquiry({ source: 'whatsapp' });
    await enquiry({ source: 'manual' });
    await enquiry({ brand: 'serta' }); // not switched on
    await enquiry({ campaign: { name: 'LEAD GEN| Hotel Leads' } });
    await enquiry({ set: { isHistory: true } });
    await enquiry({ set: { isOpen: false, status: 'junk' } });
    await enquiry({ set: { status: 'contacted' } });
    await enquiry({ set: { callAttempts: 1 } });
    const called = await enquiry();
    await m.OutboundCall.create({
      lead: called._id,
      brand: 'durfi',
      status: 'not_answered',
      startedAt: noon,
    });
    const refused = await enquiry();
    await m.AiCallOptOut.create({ phoneHash: refused.phoneHash });
    const blocked = await enquiry();
    await m.AudienceContact.collection.insertOne({
      brand: 'serta',
      phoneHash: blocked.phoneHash,
      suppression: { active: true },
    });
    assert.equal(await engine.callNewEnquiries(noon), 0);
    assert.equal(bolna.placed.length, 0);
  });

  it('never calls leads from before the brand was switched on', async () => {
    await setLimits({ 'brands.durfi': { outgoing: true, outgoingSince: new Date(noon - HOUR) } });
    await enquiry({ age: 2 * HOUR });
    assert.equal(await engine.callNewEnquiries(noon), 0);
  });

  it('keeps to the hours, the daily cap, the monthly minutes and the stop switch', async () => {
    await enquiry();
    const at = (hour) => new Date(noon.getTime() + (hour - 12) * HOUR);
    await m.Lead.updateMany({}, { $set: { receivedAt: at(1) } });
    assert.equal(await engine.callNewEnquiries(at(9)), 0);
    assert.equal(await engine.callNewEnquiries(at(19)), 0);
    await setLimits({ stopped: true });
    assert.equal(await engine.callNewEnquiries(noon), 0);
    await setLimits({ stopped: false, maxMinutesPerMonth: 1 });
    const old = await m.AiCall.create({
      direction: 'outgoing',
      brand: 'durfi',
      state: 'done',
      result: 'answered',
      startedAt: noon,
      duration: 61,
    });
    assert.equal(await engine.callNewEnquiries(noon), 0);
    await setLimits({ maxMinutesPerMonth: 500, maxPerDay: 1 });
    assert.equal(await engine.callNewEnquiries(noon), 0);
    await m.AiCall.deleteOne({ _id: old._id });
    assert.equal(await engine.callNewEnquiries(noon), 1);
  });

  it('tries again once, hours later, and not after staff called', async () => {
    const lead = await enquiry();
    await engine.callNewEnquiries(noon);
    await finish(await m.AiCall.findOne().lean(), { status: 'no-answer', seconds: 0, spoke: false });
    const later = new Date(noon.getTime() + 4 * HOUR);
    assert.equal(await engine.callNewEnquiries(new Date(noon.getTime() + HOUR)), 0);
    await m.OutboundCall.create({ lead: lead._id, brand: 'durfi', status: 'answered', startedAt: noon });
    assert.equal(await engine.callNewEnquiries(later), 0);
    await m.OutboundCall.deleteMany({});
    assert.equal(await engine.callNewEnquiries(later), 1);
    await finish(await m.AiCall.findOne({ attempt: 2 }).lean(), { status: 'busy', seconds: 0, spoke: false });
    assert.equal(
      await engine.callNewEnquiries(new Date(noon.getTime() + 6.9 * HOUR)),
      0,
      'two tries at most',
    );
  });

  it('a lost answer never rings the customer twice, and the call is found again', async () => {
    await enquiry();
    bolna.place = (body) => {
      bolna.add(
        execution({ incoming: false, caller: body.recipient_phone_number, ref: body.user_data.crm_ref }),
      );
      throw new DOMException('timed out', 'TimeoutError');
    };
    await engine.callNewEnquiries(noon);
    assert.equal((await m.AiCall.findOne().lean()).state, 'unconfirmed');
    await engine.callNewEnquiries(noon);
    assert.equal(bolna.placed.length, 1);
    await engine.resolveUnconfirmed(new Date(noon.getTime() + 5 * MINUTE));
    const call = await m.AiCall.findOne().lean();
    assert.equal(call.state, 'done');
    assert.equal(call.result, 'answered');
  });

  it('gives up on an unconfirmed call only after Bolna says it has none', async () => {
    await enquiry();
    bolna.place = () => new Response('oops', { status: 502 });
    await engine.callNewEnquiries(noon);
    await engine.resolveUnconfirmed(new Date(noon.getTime() + 5 * MINUTE));
    assert.equal((await m.AiCall.findOne().lean()).state, 'unconfirmed');
    await engine.resolveUnconfirmed(new Date(noon.getTime() + 30 * MINUTE));
    assert.equal((await m.AiCall.findOne().lean()).result, 'failed');
  });

  it('two servers at the same moment place one call', async () => {
    const lead = await enquiry();
    const calls = await Promise.all([1, 2, 3].map(() => engine.callLead(lead, { now: noon })));
    assert.equal(calls.filter(Boolean).length, 1);
    assert.equal(bolna.placed.length, 1);
  });

  it('"don’t call me" stops AI calls for every brand', async () => {
    const lead = await enquiry();
    await engine.callNewEnquiries(noon);
    await finish(await m.AiCall.findOne().lean(), { answers: { 'Do not call': ['asked to stop', 'Yes'] } });
    const serta = { ...lead, _id: new m.Lead()._id, brand: 'serta' };
    assert.match(await engine.leadBlocked(serta, noon, { byHand: true }), /not to be called/);
  });

  it('dry run lists who it would call and contacts nobody; off does nothing', async () => {
    const lead = await enquiry();
    config.bolna.mode = 'dry_run';
    try {
      assert.equal(await engine.callNewEnquiries(noon), 1);
      assert.equal(await engine.callNewEnquiries(noon), 0);
      config.bolna.mode = 'off';
      await enquiry();
      assert.equal(await engine.callNewEnquiries(noon), 0);
      await boss.api.post(`/leads/${lead._id}/ai-call`).expect(409);
    } finally {
      config.bolna.mode = 'live';
    }
    assert.equal(bolna.asked.length, 0);
    const list = await boss.api.get('/ai-calls?view=planned').expect(200);
    assert.equal(list.body.data.calls.length, 1);
    assert.deepEqual((await boss.api.get(`/leads/${lead._id}/ivr-calls`).expect(200)).body.data.calls, []);
    assert.equal(await engine.callNewEnquiries(noon), 1, 'a dry run doesn’t use up the real call');
  });

  it('a brand whose staff calls the CRM can’t see can’t be switched on', async () => {
    const res = await boss.api
      .patch('/ai-calls/settings')
      .send({ brands: { serta: { outgoing: true } } })
      .expect(400);
    assert.equal(res.body.error?.code ?? res.body.code, 'STAFF_CALLS_UNKNOWN');
  });

  it('staff can’t call while the AI is on the phone with the customer', async () => {
    const { aiIsCalling } = await import('#modules/ai-call/ai-call.service.js');
    const lead = await enquiry();
    await engine.callLead(lead, { now: new Date() });
    assert.ok(await aiIsCalling(lead._id));
    await finish(await m.AiCall.findOne().lean());
    assert.equal(await aiIsCalling(lead._id), null);
  });

  it('merging two leads moves their AI calls', async () => {
    const [keep, other] = [await enquiry(), await enquiry()];
    await m.Lead.updateOne({ _id: other._id }, { $set: { emailHash: keep.emailHash } });
    await engine.callLead(other, { now: noon });
    await boss.api
      .post(`/leads/${keep._id}/merge`)
      .send({ otherId: String(other._id) })
      .expect(200);
    assert.equal(await m.AiCall.countDocuments({ lead: keep._id }), 1);
  });
});
