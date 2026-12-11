/**
 * The IVR desk: IVR calls are worked apart from the Leads tab, by the people on the desk.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let Lead;
let LeadActivity;
let IvrCall;
let IvrAgent;
let Notification;
let DistributionSettings;
let ingestLead;
let ivr;
let distribution;
let backfillIvrCalls;
let getIvrDesk;
let superAdmin;
let springfit;
let springfitPeople;

let phoneCounter = 0;
let callCounter = 0;
const nextPhone = () => `+91 96${String(++phoneCounter).padStart(8, '0')}`;

/** A MyOperator call arriving (the same steps as processMyOperatorCall). */
async function call({
  phone = nextPhone(),
  brand = 'springfit',
  status = 'missed',
  at = new Date(),
  answeredBy = null,
  agentInfo = null,
} = {}) {
  const callId = `myoperator:test-${++callCounter}`;
  const result = await ingestLead(
    {
      name: 'Phone caller',
      phone,
      brand,
      source: 'ivr',
      sourceRef: callId,
      receivedAt: at,
      campaign: { name: 'Sales', formName: status === 'answered' ? 'Phone call' : 'Missed call' },
    },
    {},
  );
  await ivr.afterIvrCall(
    { status: 'done', lead: result.lead._id, outcome: result.outcome },
    {
      callId,
      status,
      startedAt: at,
      duration: status === 'answered' ? 65 : null,
      agentsTried: [{ name: 'Agent One', result: 'not_answered' }],
      department: 'Sales',
      answeredBy,
      agentInfo,
    },
  );
  await ivr.ivrIdle();
  return { id: String(result.lead._id), phone, outcome: result.outcome };
}

const leadOf = (id) => Lead.findById(id).lean();
const owner = async (id) => String((await leadOf(id)).assignedTo ?? '');

async function deskMember(name) {
  const person = await server.signedIn({ role: 'sales-exec', name });
  const res = await superAdmin.api.post('/ivr/members', { userId: String(person.user._id) });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return person;
}

/** Puts the desk back to a clean state between tests. */
async function resetDesk() {
  const desk = await getIvrDesk();
  await Promise.all([
    Lead.deleteMany({}),
    LeadActivity.deleteMany({}),
    IvrCall.deleteMany({}),
    IvrAgent.deleteMany({}),
    Notification.deleteMany({}),
    server.models.User.updateMany({ team: desk._id }, { $set: { team: null } }),
    server.models.Team.updateOne({ _id: desk._id }, { $set: { autoAssign: true, onlineOnly: false } }),
    DistributionSettings.deleteMany({}),
  ]);
}

before(async () => {
  server = await startTestServer();
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ LeadActivity } = await import('#modules/lead/lead-activity.model.js'));
  ({ IvrCall } = await import('#modules/ivr/ivr-call.model.js'));
  ({ IvrAgent } = await import('#modules/ivr/ivr-agent.model.js'));
  ({ Notification } = await import('#modules/notification/notification.model.js'));
  ({ DistributionSettings } = await import('#modules/distribution/distribution-settings.model.js'));
  ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
  ({ backfillIvrCalls } = await import('#modules/ivr/ivr-backfill.js'));
  ({ getIvrDesk } = await import('#modules/ivr/ivr-desk.js'));
  ivr = await import('#modules/ivr/ivr.service.js');
  distribution = await import('#modules/distribution/distribution.service.js');
  await Promise.all([Lead.init(), IvrCall.init()]);

  superAdmin = await server.signedIn({ role: 'super-admin', name: 'Sam Super' });
  springfit = await server.models.Team.create({
    name: 'Springfit Sales',
    brand: 'springfit',
    autoAssign: true,
  });
  springfitPeople = [
    await server.signedIn({ role: 'sales-exec', team: springfit, name: 'Ravi' }),
    await server.signedIn({ role: 'sales-exec', team: springfit, name: 'Sana' }),
  ];
});

after(async () => {
  await ivr?.ivrIdle();
  await distribution?.distributionIdle();
  await server?.stop();
});

beforeEach(resetDesk);

describe('IVR desk: apart from the Leads tab', () => {
  it('keeps IVR calls out of the Leads tab, even for the Super Admin', async () => {
    const { id } = await call();
    const lead = await leadOf(id);
    assert.equal(lead.handedOverAt, null);
    assert.equal(String(lead.team), String((await getIvrDesk())._id));

    const leads = (await superAdmin.api.get('/leads?view=all')).body.data;
    assert.equal(leads.pagination.total, 0);
    const summary = (await superAdmin.api.get('/leads/summary')).body.data;
    assert.ok(!JSON.stringify(summary).includes(id));
    const desk = (await superAdmin.api.get('/ivr/leads')).body.data; // default: every open call
    assert.deepEqual(
      desk.leads.map((item) => item.id),
      [id],
    );
    assert.equal(desk.leads[0].desk, 'ivr');
  });

  it('lists every kind of call by default, with how many of each', async () => {
    await call({ status: 'answered' });
    await call({ status: 'missed' });
    await call({ status: 'voicemail' });
    const data = (await superAdmin.api.get('/ivr/leads')).body.data;
    assert.deepEqual(data.leads.map((item) => item.lastIvrCall.status).sort(), [
      'answered',
      'missed',
      'voicemail',
    ]);
    assert.deepEqual(data.callCounts, { answered: 1, missed: 1, voicemail: 1 });
    const answered = (await superAdmin.api.get('/ivr/leads?call=answered')).body.data;
    assert.equal(answered.pagination.total, 1);
    assert.deepEqual(answered.callCounts, { answered: 1, missed: 1, voicemail: 1 }); // counts ignore the type filter
    assert.equal((await superAdmin.api.get('/ivr/summary')).body.data.counts.open, 3);
  });

  it('leaves IVR out of the Leads tab source filter', async () => {
    const sources = (await superAdmin.api.get('/leads/config')).body.data.sources;
    const ivr = sources.find((source) => source.key === 'ivr');
    assert.equal(ivr.label, 'Phone call');
    assert.equal(ivr.leadsFilter, false);
    assert.ok(
      sources.filter((source) => source.leadsFilter !== false).every((source) => source.key !== 'ivr'),
    );
  });

  it('filters by when the caller last called', async () => {
    const hour = 60 * 60 * 1000;
    await call({ at: new Date(Date.now() - 30 * hour) });
    await call({ at: new Date(Date.now() - 2 * hour), status: 'answered' });
    const since = new Date(Date.now() - 24 * hour).toISOString();
    const recent = (await superAdmin.api.get(`/ivr/leads?from=${since}`)).body.data;
    assert.equal(recent.pagination.total, 1);
    assert.deepEqual(recent.callCounts, { answered: 1, missed: 0, voicemail: 0 });
    const older = (await superAdmin.api.get(`/ivr/leads?to=${since}`)).body.data;
    assert.equal(older.leads[0].lastIvrCall.status, 'missed');
    assert.equal((await superAdmin.api.get('/ivr/leads?from=nope')).status, 400);
  });

  it('is only for the desk manager and the people on the desk', async () => {
    const outsider = await server.signedIn({ role: 'sales-exec', team: springfit, name: 'Outsider' });
    const { id } = await call();
    assert.equal((await outsider.api.get('/ivr/overview')).status, 403);
    assert.equal((await outsider.api.get(`/leads/${id}`)).status, 404);

    const member = await deskMember('Meera');
    assert.equal((await member.api.get('/ivr/overview')).status, 200);
    assert.equal((await member.api.get(`/leads/${id}`)).status, 200);
    assert.equal((await member.api.patch('/ivr/settings', { autoAssign: false })).status, 403);
    assert.equal((await member.api.get('/ivr/candidates')).status, 403);

    const me = await server.login(member.user.email);
    assert.ok(me.res.body.data.permissions.includes('ivr.desk.work'));
  });

  it('never lets the main distribution touch desk calls', async () => {
    await DistributionSettings.updateOne(
      { key: 'global' },
      {
        $set: {
          enabled: true,
          startFrom: new Date(Date.now() - 60_000),
          onlineOnly: false,
          'officeHours.enabled': false,
        },
      },
      { upsert: true },
    );
    await server.models.Team.updateOne({ kind: 'ivr_desk' }, { $set: { autoAssign: false } });
    const { id } = await call();
    await distribution.triggerDistribution();
    await distribution.distributionIdle();
    const lead = await leadOf(id);
    assert.equal(lead.assignedTo, null);
    assert.equal((await superAdmin.api.get(`/leads/${id}`)).body.data.lead.desk, 'ivr');
  });

  it('locks the desk team against a brand or being switched off', async () => {
    const desk = await getIvrDesk();
    const res = await superAdmin.api.patch(`/org/teams/${desk._id}`, { brand: 'serta' });
    assert.equal(res.status, 400);
    assert.equal(res.body.code ?? res.body.error?.code, 'IVR_DESK_LOCKED');
    assert.equal((await superAdmin.api.patch(`/org/teams/${desk._id}`, { isActive: false })).status, 400);
  });
});

describe('IVR desk: sharing calls out', () => {
  it('shares calls among the desk by round robin, and skips paused people', async () => {
    const meera = await deskMember('Meera');
    const neel = await deskMember('Neel');
    const ids = [];
    for (let i = 0; i < 4; i += 1) ids.push((await call()).id);
    const owners = await Promise.all(ids.map(owner));
    assert.equal(owners.filter((o) => o === String(meera.user._id)).length, 2);
    assert.equal(owners.filter((o) => o === String(neel.user._id)).length, 2);

    const paused = await superAdmin.api.patch(`/ivr/members/${neel.user._id}`, { inRotation: false });
    assert.equal(paused.status, 200);
    for (let i = 0; i < 2; i += 1) assert.equal(await owner((await call()).id), String(meera.user._id));

    const note = await Notification.findOne({ user: meera.user._id }).sort({ createdAt: -1 }).lean();
    assert.match(note.title, /Missed call/);
    assert.equal(note.data.desk, 'ivr');
  });

  it('keeps a call waiting with nobody on the desk, and gives it out once someone joins', async () => {
    const { id } = await call();
    assert.equal((await leadOf(id)).assignedTo, null);
    const unassigned = (await superAdmin.api.get('/ivr/leads?view=unassigned')).body.data;
    assert.equal(unassigned.pagination.total, 1);

    const meera = await deskMember('Meera');
    await ivr.ivrIdle();
    assert.equal(await owner(id), String(meera.user._id));
  });

  it('online only: keeps calls waiting while nobody on the desk has the CRM open', async () => {
    await superAdmin.api.patch('/ivr/settings', { onlineOnly: true });
    await deskMember('Meera');
    const { id } = await call();
    assert.equal((await leadOf(id)).assignedTo, null);
    const overview = (await superAdmin.api.get('/ivr/overview')).body.data;
    assert.equal(overview.waiting, 1);
    assert.equal(overview.desk.onlineOnly, true);
    assert.equal(overview.desk.online, 0);
  });

  it('lets a member take a waiting call, but not one someone else has', async () => {
    await superAdmin.api.patch('/ivr/settings', { autoAssign: false });
    const meera = await deskMember('Meera');
    const neel = await deskMember('Neel');
    const { id } = await call();

    const taken = await meera.api.post(`/ivr/leads/${id}/assign`, {});
    assert.equal(taken.status, 200);
    assert.equal(await owner(id), String(meera.user._id));
    assert.equal((await neel.api.post(`/ivr/leads/${id}/assign`, {})).status, 409);
    const forOthers = await neel.api.post(`/ivr/leads/${id}/assign`, { userId: String(neel.user._id) });
    assert.equal(forOthers.status, 409);
    assert.equal(
      (await meera.api.post(`/ivr/leads/${id}/assign`, { userId: String(neel.user._id) })).status,
      403,
    );

    // The manager can move it to anyone on the desk.
    const moved = await superAdmin.api.post(`/ivr/leads/${id}/assign`, { userId: String(neel.user._id) });
    assert.equal(moved.status, 200);
    assert.equal(await owner(id), String(neel.user._id));
  });

  it('gives the calls of someone taken off the desk back to the others', async () => {
    const meera = await deskMember('Meera');
    const { id } = await call();
    assert.equal(await owner(id), String(meera.user._id));
    const neel = await deskMember('Neel');
    assert.equal((await superAdmin.api.delete(`/ivr/members/${meera.user._id}`)).status, 200);
    await ivr.ivrIdle();
    assert.equal(await owner(id), String(neel.user._id));
    assert.equal((await meera.api.get('/ivr/overview')).status, 403);
  });
});

describe('IVR desk: calls and handovers', () => {
  it('keeps every call from a caller, and tells the owner they called again', async () => {
    const meera = await deskMember('Meera');
    const first = await call({ status: 'answered', at: new Date(Date.now() - 3_600_000) });
    const again = await call({ phone: first.phone, status: 'missed' });
    assert.equal(again.id, first.id);
    assert.equal(again.outcome, 'merged');

    const lead = await leadOf(first.id);
    assert.equal(lead.ivrCallCount, 2);
    assert.equal(lead.lastIvrCall.status, 'missed');
    const calls = (await meera.api.get(`/leads/${first.id}/ivr-calls`)).body.data.calls;
    assert.deepEqual(
      calls.map((item) => item.status),
      ['missed', 'answered'],
    );
    assert.equal(calls[1].duration, 65);
    assert.deepEqual(calls[0].agentsTried, [{ name: 'Agent One', result: 'not_answered' }]);

    const note = await Notification.findOne({ user: meera.user._id, 'data.repeatCall': true }).lean();
    assert.match(note.title, /called again/);

    // Missed and not called back yet: on Meera's "to call back" list.
    const toCallBack = (await meera.api.get('/ivr/leads?view=to_call_back')).body.data;
    assert.equal(toCallBack.pagination.total, 1);
    assert.equal((await meera.api.get('/ivr/summary')).body.data.badge, 1);
  });

  it('lets the desk person work the call with the ordinary lead actions', async () => {
    const meera = await deskMember('Meera');
    const { id } = await call();
    const logged = await meera.api.post(`/leads/${id}/calls`, { outcome: 'connected', note: 'Wants a demo' });
    assert.ok([200, 201].includes(logged.status), JSON.stringify(logged.body));
    const toCallBack = (await meera.api.get('/ivr/leads?view=to_call_back')).body.data;
    assert.equal(toCallBack.pagination.total, 0); // called back
  });

  it('hands a call to a brand team: it joins the Leads tab and the team rotation', async () => {
    const meera = await deskMember('Meera');
    const { id } = await call({ at: new Date(Date.now() - 2 * 86_400_000) }); // before the start date
    await DistributionSettings.updateOne(
      { key: 'global' },
      {
        $set: {
          enabled: true,
          startFrom: new Date(Date.now() - 60_000),
          onlineOnly: false,
          'officeHours.enabled': false,
        },
      },
      { upsert: true },
    );

    const res = await meera.api.post(`/ivr/leads/${id}/handover`, {
      to: 'brand_team',
      note: 'Wants a queen bed',
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    await distribution.distributionIdle();

    const lead = await leadOf(id);
    assert.ok(lead.handedOverAt);
    assert.equal(lead.source, 'ivr');
    assert.equal(String(lead.handedOverBy), String(meera.user._id));
    const people = springfitPeople.map((person) => String(person.user._id));
    assert.ok(people.includes(String(lead.assignedTo)), 'given to someone in the Springfit team');

    const types = (await LeadActivity.find({ lead: id }).lean()).map((item) => item.type);
    assert.ok(types.includes('handed_over'));
    assert.ok(types.includes('note'));
    const withSales = (await meera.api.get('/ivr/leads?view=with_sales')).body.data;
    assert.equal(withSales.pagination.total, 1);
    assert.equal((await meera.api.get(`/leads/${id}`)).status, 404); // it's sales' lead now
  });

  it('with distribution off, a handed-over call waits in Leads → Unassigned', async () => {
    const meera = await deskMember('Meera');
    const { id } = await call();
    await meera.api.post(`/ivr/leads/${id}/handover`, { to: 'brand_team' }).expect(200);
    const unassigned = (await superAdmin.api.get('/leads?view=unassigned')).body.data;
    assert.deepEqual(
      unassigned.leads.map((item) => item.id),
      [id],
    );
  });

  it('hands a call to a named person, who is told', async () => {
    const meera = await deskMember('Meera');
    const [ravi] = springfitPeople;
    const { id } = await call();
    const missing = await meera.api.post(`/ivr/leads/${id}/handover`, { to: 'person' });
    assert.equal(missing.status, 400);

    await meera.api
      .post(`/ivr/leads/${id}/handover`, { to: 'person', userId: String(ravi.user._id) })
      .expect(200);
    const lead = await leadOf(id);
    assert.equal(String(lead.assignedTo), String(ravi.user._id));
    assert.equal(String(lead.team), String(springfit._id));
    const mine = (await ravi.api.get('/leads?view=all')).body.data;
    assert.deepEqual(
      mine.leads.map((item) => item.id),
      [id],
    );
    const note = await Notification.findOne({ user: ravi.user._id }).lean();
    assert.match(note.title, /IVR lead for you/);
  });

  it('only the person handling a call (or the manager) can hand it over', async () => {
    const meera = await deskMember('Meera');
    const { id } = await call();
    const neel = await deskMember('Neel');
    assert.equal(await owner(id), String(meera.user._id));
    assert.equal((await neel.api.post(`/ivr/leads/${id}/handover`, { to: 'brand_team' })).status, 403);
    assert.equal((await superAdmin.api.post(`/ivr/leads/${id}/handover`, { to: 'brand_team' })).status, 200);
  });

  it('adds a call from someone already with sales to their lead, and tells the owner', async () => {
    const meera = await deskMember('Meera');
    const [ravi] = springfitPeople;
    const first = await call();
    await meera.api.post(`/ivr/leads/${first.id}/handover`, { to: 'person', userId: String(ravi.user._id) });
    const again = await call({ phone: first.phone });
    assert.equal(again.id, first.id);
    const lead = await leadOf(first.id);
    assert.ok(lead.handedOverAt);
    assert.equal(String(lead.assignedTo), String(ravi.user._id));
    assert.equal(lead.ivrCallCount, 2);
    assert.ok(await Notification.findOne({ user: ravi.user._id, 'data.repeatCall': true }).lean());
    assert.equal((await ravi.api.get(`/leads/${first.id}/ivr-calls`)).body.data.calls.length, 2);
  });
});

describe('IVR desk: IVR leads from before the desk', () => {
  /** An IVR lead as an older version stored it: no call records, maybe with a salesperson. */
  async function oldLead({ isOpen = true, assignedTo = null, status = 'new', team = null } = {}) {
    const { lead } = await ingestLead(
      {
        name: 'Phone caller',
        phone: nextPhone(),
        brand: 'serta',
        source: 'ivr',
        sourceRef: `myoperator:old-${++callCounter}`,
        receivedAt: new Date(Date.now() - 86_400_000),
        formAnswers: [
          { question: 'Call', answer: 'Answered' },
          { question: 'Talk time', answer: '2 min 5 s' },
          { question: 'Answered by', answer: 'Rekha' },
          { question: 'Call note', answer: 'Asked about prices' },
        ],
        campaign: { name: 'Sales', formName: 'Phone call' },
      },
      {},
    );
    await Lead.updateOne(
      { _id: lead._id },
      {
        $set: { isOpen, status, assignedTo, team: team?._id ?? null },
        $unset: { ivrCallCount: 1, lastIvrCall: 1 },
      },
    );
    return String(lead._id);
  }

  it('shows every IVR lead on the desk only, whoever has it, without changing it', async () => {
    const [ravi] = springfitPeople;
    const open = await oldLead();
    const withSales = await oldLead({ assignedTo: ravi.user._id, team: springfit });
    const closed = await oldLead({ isOpen: false, status: 'junk' });
    const before = await leadOf(withSales);

    for (const who of [superAdmin, ravi]) {
      const leads = (await who.api.get('/leads?view=all')).body.data;
      assert.equal(leads.pagination.total, 0, 'no IVR lead in the Leads tab');
      assert.equal((await who.api.get(`/leads/${withSales}`)).status, who === ravi ? 404 : 200);
    }
    const all = (await superAdmin.api.get('/ivr/leads?view=open')).body.data.leads;
    assert.deepEqual(new Set(all.map((item) => item.id)), new Set([open, withSales]));
    assert.equal(all.find((item) => item.id === withSales).assignedTo.name, 'Ravi');
    const closedList = (await superAdmin.api.get('/ivr/leads?view=closed')).body.data.leads;
    assert.deepEqual(
      closedList.map((item) => item.id),
      [closed],
    );

    // Nothing about the lead itself was changed.
    const after = await leadOf(withSales);
    assert.equal(String(after.assignedTo), String(before.assignedTo));
    assert.equal(String(after.team), String(springfit._id));
  });

  it('the main distribution leaves old IVR leads alone', async () => {
    const id = await oldLead();
    await DistributionSettings.updateOne(
      { key: 'global' },
      {
        $set: {
          enabled: true,
          startFrom: new Date(Date.now() - 2 * 86_400_000),
          onlineOnly: false,
          'officeHours.enabled': false,
        },
      },
      { upsert: true },
    );
    await distribution.triggerDistribution();
    await distribution.distributionIdle();
    assert.equal((await leadOf(id)).assignedTo, null);
  });

  it('rebuilds their call history once, without doubling calls already stored', async () => {
    const id = await oldLead();
    await LeadActivity.create({
      lead: id,
      type: 're_enquired',
      data: { source: 'ivr', formName: 'Missed call', campaignName: 'Sales' },
      createdAt: new Date(Date.now() - 3_600_000),
    });
    // A later call that was stored as it happened: also in the timeline, must not be added twice.
    const liveAt = new Date(Date.now() - 600_000);
    await LeadActivity.create({
      lead: id,
      type: 're_enquired',
      data: { source: 'ivr', formName: 'Phone call' },
      createdAt: liveAt,
    });
    await IvrCall.create({
      lead: id,
      brand: 'serta',
      callId: 'myoperator:live-1',
      status: 'answered',
      startedAt: liveAt,
    });

    assert.deepEqual(await backfillIvrCalls(), { calls: 2, leads: 1 });
    const calls = await IvrCall.find({ lead: id }).sort({ startedAt: 1 }).lean();
    assert.deepEqual(
      calls.map((item) => item.status),
      ['answered', 'missed', 'answered'],
    );
    assert.equal(calls[0].duration, 125);
    assert.equal(calls[0].answeredBy, 'Rekha');
    assert.deepEqual(calls[0].notes, ['Asked about prices']);
    const lead = await leadOf(id);
    assert.equal(lead.ivrCallCount, 3);
    assert.equal(lead.lastIvrCall.status, 'answered');

    assert.deepEqual(await backfillIvrCalls(), { calls: 0, leads: 0 });
    assert.equal(await IvrCall.countDocuments({ lead: id }), 3);
  });

  it('the desk rotation fills in history for leads that came in without it', async () => {
    const id = await oldLead();
    await ivr.triggerIvrAssignment();
    await ivr.ivrIdle();
    const lead = await leadOf(id);
    assert.equal(lead.ivrCallCount, 1);
    assert.equal(lead.lastIvrCall.status, 'answered');
  });
});

describe('IVR: answered calls go to the person who answered', () => {
  it('gives an answered call to the CRM person with the agent’s email', async () => {
    const khushnuma = await server.signedIn({
      role: 'sales-exec',
      team: springfit,
      name: 'Khushnuma Springfit',
      email: 'khushnuma.agent@example.com',
    });
    const { id } = await call({
      status: 'answered',
      answeredBy: 'Khushnuma',
      agentInfo: { uuid: 'agent-k', email: 'Khushnuma.Agent@example.com', contact: '+919800000001' },
    });
    const lead = await leadOf(id);
    assert.equal(String(lead.assignedTo), String(khushnuma.user._id));
    assert.ok(lead.handedOverAt, 'off the desk');
    assert.equal(lead.ivrHandover, 'answered');

    const mine = (await khushnuma.api.get('/leads?view=mine')).body.data.leads;
    assert.deepEqual(
      mine.map((item) => item.id),
      [id],
    );
    const note = await Notification.findOne({ user: khushnuma.user._id, 'data.answered': true }).lean();
    assert.match(note.body, /You answered this call/);
    const handedOver = await LeadActivity.findOne({ lead: id, type: 'handed_over' }).lean();
    assert.equal(handedOver.data.via, 'ivr_answered');
    assert.equal(handedOver.data.agent, 'Khushnuma');
  });

  it('keeps calls of an agent nobody is linked to on the desk, and gives them out once linked', async () => {
    const laxmi = await server.signedIn({ role: 'sales-exec', team: springfit, name: 'Laxmi Durfi' });
    const { id } = await call({ status: 'answered', answeredBy: 'Laxmi', agentInfo: { uuid: 'agent-l' } });
    assert.equal(await owner(id), '', 'nobody matched yet');

    const { agents, people } = (await superAdmin.api.get('/ivr/agents')).body.data;
    const agent = agents.find((item) => item.name === 'Laxmi');
    assert.equal(agent.user, null);
    assert.equal(agent.waiting, 1);
    assert.deepEqual(
      agent.suggestions.map((item) => item.name),
      ['Laxmi Durfi'],
    );
    assert.ok(people.some((person) => person.id === String(laxmi.user._id)));

    assert.equal(
      (await springfitPeople[0].api.patch(`/ivr/agents/${agent.id}`, { userId: null })).status,
      403,
    );
    const linked = await superAdmin.api.patch(`/ivr/agents/${agent.id}`, { userId: String(laxmi.user._id) });
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    assert.equal(linked.body.data.agent.given, 1);
    assert.equal(await owner(id), String(laxmi.user._id));

    // Her next answered call goes to her straight away.
    const next = await call({ status: 'answered', answeredBy: 'Laxmi', agentInfo: { uuid: 'agent-l' } });
    assert.equal(await owner(next.id), String(laxmi.user._id));
  });

  it('rebuilds agents from calls stored before agents were kept', async () => {
    const { id } = await call({ status: 'answered', answeredBy: 'Rekha' });
    await IvrCall.updateMany({}, { $set: { agent: null } });
    await IvrAgent.deleteMany({});
    const { agents } = (await superAdmin.api.get('/ivr/agents')).body.data;
    const rekha = agents.find((item) => item.name === 'Rekha');
    assert.equal(rekha.answered, 1);
    assert.equal(rekha.waiting, 1);
    const stored = await IvrCall.findOne({ lead: id }).lean();
    assert.equal(String(stored.agent), rekha.id);
  });
});

describe('IVR: Missed IVR list for sales teams', () => {
  it('shows a salesperson the missed calls of their brand, to pick up as their own', async () => {
    const [ravi, sana] = springfitPeople;
    const missed = await call({ status: 'missed' });
    await call({ status: 'missed', brand: 'serta' });

    const list = (await ravi.api.get('/leads/missed-ivr')).body.data;
    assert.equal(list.brand, 'springfit');
    assert.deepEqual(
      list.leads.map((lead) => lead.id),
      [missed.id],
      'only their brand',
    );
    assert.equal((await ravi.api.get('/leads/summary')).body.data.missedIvr, 1);
    assert.equal((await ravi.api.get('/leads')).body.data.leads.length, 0, 'not in their leads yet');

    const picked = await ravi.api.post(`/leads/${missed.id}/pick-up`);
    assert.equal(picked.status, 200, JSON.stringify(picked.body));
    assert.equal(picked.body.data.lead.assignedTo.id, String(ravi.user._id));
    assert.equal(picked.body.data.lead.ivrHandover, 'picked_up');
    assert.equal((await ravi.api.get('/leads/missed-ivr')).body.data.leads.length, 0, 'gone from the list');
    assert.equal((await ravi.api.get('/leads?view=mine')).body.data.leads[0].id, missed.id);

    const late = await sana.api.post(`/leads/${missed.id}/pick-up`);
    assert.equal(late.status, 409);
    assert.equal(late.body.code, 'ALREADY_TAKEN');
    const activity = await LeadActivity.findOne({ lead: missed.id, type: 'handed_over' }).lean();
    assert.equal(activity.data.via, 'ivr_pickup');
  });

  it('is only for people in a brand team, and only for calls nobody has', async () => {
    const loner = await server.signedIn({ role: 'sales-exec', name: 'Lone Ranger' });
    const missed = await call({ status: 'missed' });
    assert.equal((await loner.api.get('/leads/summary')).body.data.missedIvr, null);
    assert.equal((await loner.api.post(`/leads/${missed.id}/pick-up`)).status, 403);
    const serta = await call({ status: 'missed', brand: 'serta' });
    assert.equal((await springfitPeople[0].api.post(`/leads/${serta.id}/pick-up`)).status, 404);
  });
});
