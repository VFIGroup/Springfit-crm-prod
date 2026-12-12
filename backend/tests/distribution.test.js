import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { API, startTestServer } from './helpers.js';

let server;
let Lead;
let LeadActivity;
let DistributionEvent;
let DistributionSettings;
let ingestLead;
let service;
let superAdmin;
let admin;
let springfit;
let members;

// IST is UTC+5:30. 8 Dec 2026 is a Tuesday.
const TUESDAY_MORNING = new Date('2026-12-08T05:30:00Z'); // 11:00 IST
const TUESDAY_NIGHT = new Date('2026-12-08T17:30:00Z'); // 23:00 IST
const WEDNESDAY_10AM = new Date('2026-12-09T04:30:00Z'); // 10:00 IST

let clock = TUESDAY_MORNING;
let phoneCounter = 0;
const nextPhone = () => `+91 95${String(++phoneCounter).padStart(8, '0')}`;

async function newLead(brand, extra = {}, context = {}) {
  const { lead } = await ingestLead(
    { name: 'Asha Verma', phone: nextPhone(), brand, source: 'meta', receivedAt: clock, ...extra },
    context,
  );
  await service.distributionIdle();
  return lead._id;
}

const owner = async (id) => (await Lead.findById(id).lean()).assignedTo;

/** Settings straight in the database (no cycle is triggered). */
const setSettings = (changes) =>
  DistributionSettings.updateOne({ key: 'global' }, { $set: changes }, { upsert: true });

async function teamWith(name, brand, people, extra = {}) {
  const team = await server.models.Team.create({ name, brand, autoAssign: true, ...extra });
  const users = [];
  for (const person of people) {
    users.push(await server.createUser({ role: 'sales-exec', team, name: person.name ?? person }));
    if (person.weight) {
      await server.models.User.updateOne({ _id: users.at(-1)._id }, { distributionWeight: person.weight });
    }
  }
  return { team, users };
}

before(async () => {
  server = await startTestServer();
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ LeadActivity } = await import('#modules/lead/lead-activity.model.js'));
  ({ DistributionEvent } = await import('#modules/distribution/distribution-event.model.js'));
  ({ DistributionSettings } = await import('#modules/distribution/distribution-settings.model.js'));
  ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
  service = await import('#modules/distribution/distribution.service.js');
  service.distributionClock.now = () => clock;
  await Lead.init();

  superAdmin = await server.signedIn({ role: 'super-admin', name: 'Sam Super' });
  // Presence (who has the CRM open) is tested on its own below.
  await setSettings({ onlineOnly: false });
  admin = await server.signedIn({ role: 'admin', name: 'Asha Admin' });
  ({ team: springfit, users: members } = await teamWith('Springfit Sales', 'springfit', [
    'Ravi',
    'Sana',
    'Tara',
  ]));
  await server.models.Team.create({ name: 'Serta Sales', brand: 'serta', autoAssign: true });
});

after(async () => {
  await service?.distributionIdle();
  await server?.stop();
});

describe('Distribution settings', () => {
  it('is for the Super Admin only', async () => {
    assert.equal((await admin.api.get('/distribution/overview')).status, 403);
    const res = await superAdmin.api.get('/distribution/overview');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.settings.enabled, false);
    assert.equal(res.body.data.status, 'off');
    assert.equal(res.body.data.brands.length, 5);
  });

  it('is off by default: leads wait and nothing is logged', async () => {
    const id = await newLead('springfit');
    assert.equal(await owner(id), null);
    assert.equal(await DistributionEvent.countDocuments(), 0);
  });

  it('needs a start date to switch on', async () => {
    const res = await superAdmin.api.patch('/distribution/settings', { enabled: true });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'START_DATE_REQUIRED');
  });
});

describe('Switching on', () => {
  const startFrom = new Date('2026-12-08T00:00:00Z');
  let waiting;
  let older;
  let history;
  let serta;

  before(async () => {
    await setSettings({
      officeHours: { enabled: true, days: [1, 2, 3, 4, 5, 6], start: '10:00', end: '19:00' },
    });
    waiting = [await newLead('springfit'), await newLead('springfit')];
    older = await newLead('springfit', { receivedAt: new Date('2026-12-01T06:00:00Z') });
    history = await newLead('springfit', {}, { history: true });
    serta = await newLead('serta');
  });

  it('previews what would happen, with warnings', async () => {
    const res = await superAdmin.api.get(`/distribution/preview?startFrom=${startFrom.toISOString()}`);
    assert.equal(res.status, 200);
    const brands = Object.fromEntries(res.body.data.brands.map((brand) => [brand.key, brand]));
    assert.ok(brands.springfit.waiting >= 2);
    assert.equal(brands.springfit.people, 3);
    assert.equal(brands.springfit.warning, null);
    assert.equal(brands.serta.waiting, 1);
    assert.match(brands.serta.warning, /nobody in its rotation/);
    assert.match(brands.amore.warning, /No team/);
    assert.ok(res.body.data.olderUntouched >= 1);
  });

  it('distributes waiting leads from the start date only, and logs why others wait', async () => {
    const res = await superAdmin.api.patch('/distribution/settings', { enabled: true, startFrom });
    assert.equal(res.status, 200);
    await service.distributionIdle();

    for (const id of waiting) assert.ok(await owner(id), 'waiting lead from the start date is assigned');
    assert.equal(await owner(older), null, 'older lead untouched');
    assert.equal(await owner(history), null, 'History lead untouched');
    assert.equal((await Lead.findById(serta).lean()).queuedReason, 'no_members');

    const activity = await LeadActivity.findOne({ lead: waiting[0], type: 'assigned' }).lean();
    assert.equal(activity.data.via, 'auto_distribution');
    assert.equal(activity.data.method, 'round_robin');
    assert.ok(await DistributionEvent.exists({ lead: waiting[0], outcome: 'assigned' }));
    assert.ok(await DistributionEvent.exists({ lead: serta, outcome: 'queued', reason: 'no_members' }));
    assert.ok(await server.models.AuditLog.exists({ action: 'lead.distribution_update' }));
  });

  it('logs a waiting lead once, not every cycle', async () => {
    await service.runCycle();
    await service.runCycle();
    assert.equal(await DistributionEvent.countDocuments({ lead: serta }), 1);
  });

  it('shows status, today and the rotation in the overview', async () => {
    const { data } = (await superAdmin.api.get('/distribution/overview')).body;
    assert.equal(data.status, 'live');
    const team = data.teams.find((item) => item.id === String(springfit._id));
    assert.equal(team.rotationSize, 3);
    assert.equal(team.members.filter((member) => member.isNext).length, 1);
    assert.ok(data.today.assigned >= 2);
    assert.ok(data.latest.length > 0);
    assert.ok(data.latest.some((lead) => lead.state === 'assigned' && lead.auto));
    assert.ok(data.waiting.total >= 2, 'older and serta leads still wait');
    assert.ok(data.waiting.older >= 1);
    assert.ok(data.waiting.oldestAt);
    assert.equal(data.agents.total, 3);
    assert.equal(data.brands.find((brand) => brand.key === 'serta').waitingReasons.no_members, 1);
  });
});

describe('Office hours', () => {
  it('assigns night leads straight away, and sends one summary when the office opens', async () => {
    const { Notification } = await import('#modules/notification/notification.model.js');
    clock = TUESDAY_NIGHT;
    const before = await Notification.countDocuments({});
    const id = await newLead('springfit');
    const assignee = await owner(id);
    assert.ok(assignee, 'assigned at night');
    assert.equal(await Notification.countDocuments({}), before, 'nobody notified at night');

    const { data } = (await superAdmin.api.get('/distribution/overview')).body;
    assert.equal(data.status, 'live');
    assert.equal(new Date(data.nextShiftAt).toISOString(), WEDNESDAY_10AM.toISOString());
    assert.equal(await service.releaseHeldNotices(), 0, 'held until the office opens');

    clock = WEDNESDAY_10AM;
    assert.equal(await service.releaseHeldNotices(), 1);
    const summary = await Notification.findOne({ user: assignee, 'data.held': true }).lean();
    assert.equal(summary.title, 'You got a new lead outside office hours');
    assert.equal(String(summary.lead), String(id));
    assert.equal(await service.releaseHeldNotices(), 0, 'sent once');
    clock = TUESDAY_MORNING;
  });
});

describe('Rules and methods', () => {
  it('skips people at the open-lead limit', async () => {
    const { users } = await teamWith('Amore Sales', 'amore', ['Dev']);
    await setSettings({ maxOpenPerPerson: 1 });
    try {
      const first = await newLead('amore');
      const second = await newLead('amore');
      assert.equal(String(await owner(first)), String(users[0]._id));
      assert.equal(await owner(second), null);
      assert.equal((await Lead.findById(second).lean()).queuedReason, 'all_at_cap');
    } finally {
      await setSettings({ maxOpenPerPerson: null });
    }
  });

  it('weighted: weight 2 gets twice as many leads as weight 1', async () => {
    const { users } = await teamWith('Durfi Sales', 'durfi', [{ name: 'Wes', weight: 2 }, 'Wynn'], {
      distributionMethod: 'weighted',
    });
    for (let i = 0; i < 30; i += 1) await newLead('durfi');
    const count = (user) => Lead.countDocuments({ assignedTo: user._id });
    assert.equal(await count(users[0]), 20);
    assert.equal(await count(users[1]), 10);
  });

  it('fewest open: fills up whoever has the fewest leads', async () => {
    const { team, users } = await teamWith('Simmons Sales', 'simmons', ['Faiz', 'Fern'], {
      distributionMethod: 'fewest_open',
    });
    for (let i = 0; i < 3; i += 1) {
      await newLead('simmons', {}, { placement: { assignedTo: users[0]._id, team: team._id, region: null } });
    }
    const ids = [await newLead('simmons'), await newLead('simmons'), await newLead('simmons')];
    for (const id of ids) assert.equal(String(await owner(id)), String(users[1]._id));
  });

  it('never gives a lead twice, even with cycles running at the same time', async () => {
    await setSettings({ enabled: false });
    const ids = [];
    for (let i = 0; i < 10; i += 1) ids.push(await newLead('springfit'));
    await setSettings({ enabled: true });
    await Promise.all([service.runCycle(), service.runCycle(), service.runCycle()]);
    for (const id of ids) {
      assert.ok(await owner(id));
      assert.equal(await LeadActivity.countDocuments({ lead: id, type: 'assigned' }), 1);
      assert.equal(await DistributionEvent.countDocuments({ lead: id, outcome: 'assigned' }), 1);
    }
  });

  it('teams set their method, and members their weight, through the org API', async () => {
    const teamRes = await superAdmin.api.patch(`/org/teams/${springfit._id}`, {
      distributionMethod: 'weighted',
    });
    assert.equal(teamRes.status, 200);
    const memberRes = await superAdmin.api.patch(`/org/teams/${springfit._id}/members/${members[0]._id}`, {
      distributionWeight: 3,
    });
    assert.equal(memberRes.body.data.member.distributionWeight, 3);
    const bad = await superAdmin.api.patch(`/org/teams/${springfit._id}/members/${members[0]._id}`, {
      distributionWeight: 9,
    });
    assert.equal(bad.status, 400);
    await superAdmin.api.patch(`/org/teams/${springfit._id}`, { distributionMethod: 'round_robin' });
  });
});

describe('Dry run and presence', () => {
  it('dry run shows who would get a lead, without assigning it', async () => {
    await setSettings({ enabled: false, dryRun: true });
    const http = server.app.listen(0);
    const { port } = http.address();
    const controller = new AbortController();
    try {
      const res = await fetch(`http://127.0.0.1:${port}${API}/distribution/stream`, {
        headers: { Authorization: `Bearer ${superAdmin.accessToken}` },
        signal: controller.signal,
      });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      const readUntil = async (pattern) => {
        while (!pattern.test(text)) {
          const { value, done } = await reader.read();
          if (done) break;
          text += decoder.decode(value, { stream: true });
        }
      };
      await readUntil(/"type":"ready"/);
      const id = await newLead('springfit', { name: 'Dry Runner' });
      await readUntil(/"type":"lead_simulated"/);
      assert.match(text, /"assignee":\{"id":"[a-f\d]{24}","name":"(Ravi|Sana|Tara)"\}/);
      assert.equal(await owner(id), null, 'nothing assigned in a dry run');
      const status = (await superAdmin.api.get('/distribution/status')).body.data;
      assert.equal(status.status, 'dry_run');
    } finally {
      controller.abort();
      http.close();
      await setSettings({ enabled: true, dryRun: false });
    }
  });

  it('online only: gives leads only to people with the CRM open', async () => {
    await setSettings({ onlineOnly: true });
    const http = server.app.listen(0);
    const { port } = http.address();
    const controller = new AbortController();
    try {
      // Only Sana has the CRM open (a live notification stream).
      const sana = members[1];
      const { accessToken } = await server.login(sana.email);
      const res = await fetch(`http://127.0.0.1:${port}${API}/notifications/stream`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: controller.signal,
      });
      await res.body.getReader().read(); // connected
      const ids = [await newLead('springfit'), await newLead('springfit')];
      for (const id of ids) assert.equal(String(await owner(id)), String(sana._id));

      const { data } = (await superAdmin.api.get('/distribution/overview')).body;
      const team = data.teams.find((item) => item.id === String(springfit._id));
      assert.equal(team.online, 1);
      assert.equal(team.members.find((member) => member.name === 'Sana').online, true);
    } finally {
      controller.abort();
      http.close();
      await setSettings({ onlineOnly: false });
    }
  });

  it('with nobody online, leads wait with a reason', async () => {
    await setSettings({ onlineOnly: true });
    try {
      const realNow = Date.now;
      // Past the 90 s reconnect grace for anyone who was connected.
      Date.now = () => realNow() + 5 * 60 * 1000;
      try {
        const id = await newLead('springfit');
        assert.equal(await owner(id), null);
        assert.equal((await Lead.findById(id).lean()).queuedReason, 'nobody_online');
      } finally {
        Date.now = realNow;
      }
    } finally {
      await setSettings({ onlineOnly: false });
    }
  });
});

describe('Live view', () => {
  it('streams leads arriving and being assigned', async () => {
    const http = server.app.listen(0);
    const { port } = http.address();
    const controller = new AbortController();
    try {
      const forbidden = await fetch(`http://127.0.0.1:${port}${API}/distribution/stream`, {
        headers: { Authorization: `Bearer ${admin.accessToken}` },
      });
      assert.equal(forbidden.status, 403);

      const res = await fetch(`http://127.0.0.1:${port}${API}/distribution/stream`, {
        headers: { Authorization: `Bearer ${superAdmin.accessToken}` },
        signal: controller.signal,
      });
      assert.equal(res.status, 200);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      const readUntil = async (pattern) => {
        while (!pattern.test(text)) {
          const { value, done } = await reader.read();
          if (done) break;
          text += decoder.decode(value, { stream: true });
        }
      };
      await readUntil(/"type":"ready"/);
      await newLead('springfit', { name: 'Priya Sharma' });
      await readUntil(/"type":"lead_assigned"/);
      assert.match(text, /"type":"lead_received"/);
      assert.match(text, /"label":"Priya S\."/);
      assert.doesNotMatch(text, /\+91|phone/i, 'no phone numbers in live events');
    } finally {
      controller.abort();
      http.close();
    }
  });
});

describe('Hotel leads', () => {
  const HOTEL = {
    campaign: {
      name: 'LEAD GEN| Hotel Leads',
      adSetName: 'SPF_Hotel_Markets_Major_Hotel_City',
      formName: 'Hotel lead form 22-06',
    },
  };
  let hotelTeam;
  let hotelPeople;
  const lean = (id) => Lead.findById(id).lean();

  before(async () => {
    clock = TUESDAY_MORNING;
    await setSettings({
      enabled: true,
      startFrom: new Date('2026-12-08T00:00:00Z'),
      dryRun: false,
      onlineOnly: false,
      maxOpenPerPerson: null,
      whenNobodyAvailable: 'central_queue',
    });
  });

  it('marks leads from hotel campaigns as Hotel, and the rest as Retail', async () => {
    const hotel = await lean(await newLead('springfit', HOTEL));
    const website = await lean(
      await newLead('serta', {
        campaign: { formName: 'Hotel Mattress Supplier – Bulk Hospitality | Serta India' },
      }),
    );
    const mattress = await lean(
      await newLead('springfit', { campaign: { name: 'Hotel-like comfort sale' } }),
    );
    const plain = await lean(await newLead('springfit'));
    assert.deepEqual(
      [hotel.leadType, website.leadType, mattress.leadType, plain.leadType],
      ['hotel', 'hotel', 'retail', 'retail'],
    );
  });

  it("without a Hotel team, hotel leads go to the brand's team", async () => {
    const lead = await lean(await newLead('springfit', HOTEL));
    assert.equal(String(lead.team), String(springfit._id));
    assert.ok(lead.assignedTo);
  });

  it('teams take Retail or Hotel leads (set through the org API)', async () => {
    const bad = await superAdmin.api.post('/org/teams', {
      name: 'Odd Team',
      brand: 'springfit',
      leadType: 'vip',
    });
    assert.equal(bad.status, 400);

    const res = await superAdmin.api.post('/org/teams', {
      name: 'Springfit Hotel',
      brand: 'springfit',
      leadType: 'hotel',
      autoAssign: true,
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.team.leadType, 'hotel');
    hotelTeam = await server.models.Team.findById(res.body.data.team.id);
    hotelPeople = [
      await server.createUser({ role: 'sales-exec', team: hotelTeam, name: 'Namrata' }),
      await server.createUser({ role: 'sales-exec', team: hotelTeam, name: 'Pooja' }),
    ];
  });

  it("a brand's Hotel team gets its hotel leads by round robin; retail leads stay with the brand's team", async () => {
    const hotelIds = new Set(hotelPeople.map((person) => String(person._id)));
    const first = await lean(await newLead('springfit', HOTEL));
    const second = await lean(await newLead('springfit', HOTEL));
    for (const lead of [first, second]) {
      assert.equal(String(lead.team), String(hotelTeam._id));
      assert.ok(hotelIds.has(String(lead.assignedTo)));
    }
    assert.notEqual(String(first.assignedTo), String(second.assignedTo), 'shared between the two');

    const retail = await lean(await newLead('springfit'));
    assert.equal(String(retail.team), String(springfit._id));
    assert.ok(!hotelIds.has(String(retail.assignedTo)));
  });

  it("other brands' hotel leads go to their own brand's team", async () => {
    const lead = await lean(await newLead('serta', HOTEL));
    // Serta Sales has nobody in it, so the lead waits for that team (not "no team").
    assert.equal(lead.assignedTo, null);
    assert.equal(lead.queuedReason, 'no_members');
  });

  it('a hotel enquiry makes an open lead Hotel and keeps its owner', async () => {
    const phone = nextPhone();
    const { lead: first } = await ingestLead({
      name: 'Kiran Rao',
      phone,
      brand: 'springfit',
      source: 'meta',
    });
    await service.distributionIdle();
    const ownerBefore = (await lean(first._id)).assignedTo;
    const { outcome } = await ingestLead({
      name: 'Kiran Rao',
      phone,
      brand: 'springfit',
      source: 'meta',
      ...HOTEL,
    });
    await service.distributionIdle();
    const after = await lean(first._id);
    assert.equal(outcome, 'merged');
    assert.equal(after.leadType, 'hotel');
    assert.equal(String(after.assignedTo), String(ownerBefore));
  });

  it('the Leads list shows the type and filters by it', async () => {
    const hotel = await superAdmin.api.get('/leads?leadType=hotel&limit=100');
    assert.equal(hotel.status, 200);
    assert.ok(hotel.body.data.leads.length >= 5);
    assert.ok(hotel.body.data.leads.every((lead) => lead.leadType === 'hotel'));
    const retail = await superAdmin.api.get('/leads?leadType=retail&limit=100');
    assert.ok(retail.body.data.leads.length > 0);
    assert.ok(retail.body.data.leads.every((lead) => lead.leadType === 'retail'));
    assert.equal((await superAdmin.api.get('/leads?leadType=vip')).status, 400);
  });

  it('the Studio shows the Hotel team taking part, and previews hotel leads as their own row', async () => {
    const { data } = (await superAdmin.api.get('/distribution/overview')).body;
    const brand = data.brands.find((item) => item.key === 'springfit');
    assert.equal(brand.teamId, String(springfit._id));
    assert.equal(brand.hotelTeamId, String(hotelTeam._id));
    assert.equal(data.teams.find((team) => team.id === String(hotelTeam._id)).leadType, 'hotel');
    assert.ok(data.agents.total >= 5, 'hotel team counted among the agents');

    const preview = await superAdmin.api.get(
      `/distribution/preview?startFrom=${new Date('2026-12-08').toISOString()}`,
    );
    const rows = Object.fromEntries(preview.body.data.brands.map((row) => [row.key, row]));
    assert.equal(rows['springfit:hotel'].team.name, 'Springfit Hotel');
    assert.equal(rows.springfit.team.name, 'Springfit Sales');
    assert.equal(rows.serta.team.name, 'Serta Sales', 'one row for brands without a Hotel team');
  });
});
