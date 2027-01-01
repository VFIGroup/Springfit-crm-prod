/** One person taking the leads of two brands: a main team plus other teams (user/user-teams.js). */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let Lead;
let User;
let ingestLead;
let distributionIdle;
let admin;
let durfi;
let amore;
let serta;
let desk;
let jaya; // Durfi, and later Amore too
let rina; // Amore
let omar; // Serta

let phoneCounter = 0;
const nextPhone = () => `+91 96${String(++phoneCounter).padStart(8, '0')}`;
const id = (value) => String(value?._id ?? value);

async function newLead(brand, extra = {}, context) {
  const { lead } = await ingestLead(
    { name: 'Asha Verma', phone: nextPhone(), brand, source: 'meta', ...extra },
    context,
  );
  await distributionIdle();
  return Lead.findById(lead._id).lean();
}

const patchUser = (member, body) => admin.api.patch(`/users/${member.user._id}`, body);

before(async () => {
  server = await startTestServer();
  ({ User } = server.models);
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
  ({ distributionIdle } = await import('#modules/distribution/distribution.service.js'));
  const { ivrDeskId } = await import('#modules/ivr/ivr-desk.js');
  const { DistributionSettings } = await import('#modules/distribution/distribution-settings.model.js');
  await Lead.init();
  await DistributionSettings.create({
    enabled: true,
    startFrom: new Date('2020-01-01'),
    officeHours: { enabled: false },
    onlineOnly: false,
  });
  const { Team } = server.models;
  durfi = await Team.create({ name: 'Durfi Sales', brand: 'durfi', autoAssign: true });
  amore = await Team.create({ name: 'Amore Sales', brand: 'amore', autoAssign: true });
  serta = await Team.create({ name: 'Serta Sales', brand: 'serta', autoAssign: true });
  desk = await ivrDeskId();
  admin = await server.signedIn({ role: 'super-admin', name: 'Sam Super' });
  jaya = await server.signedIn({ role: 'sales-exec', team: durfi, name: 'Jaya' });
  rina = await server.signedIn({ role: 'sales-exec', team: amore, name: 'Rina' });
  omar = await server.signedIn({ role: 'sales-exec', team: serta, name: 'Omar' });
  // An account from before other teams existed has no such field at all.
  await User.collection.updateMany({}, { $unset: { otherTeams: 1 } });
});

after(async () => {
  await distributionIdle?.();
  await server?.stop();
});

describe('Setting other teams', () => {
  it('accounts without the field keep working', async () => {
    assert.equal(id((await newLead('durfi')).assignedTo), id(jaya.user));
    assert.equal((await admin.api.get('/org/teams')).status, 200);
  });

  it('refuses the IVR desk, an unknown team, and other teams without a main one', async () => {
    const onDesk = await patchUser(jaya, { otherTeamIds: [String(desk)] });
    assert.equal(onDesk.status, 400);
    assert.equal(onDesk.body.code, 'INVALID_OTHER_TEAM');
    const noMain = await patchUser(jaya, { teamId: null, otherTeamIds: [amore.id] });
    assert.equal(noMain.status, 400);
    assert.equal(noMain.body.code, 'OTHER_TEAMS_NEED_TEAM');
  });

  it('adds one, drops repeats and the main team, and records it', async () => {
    const res = await patchUser(jaya, { otherTeamIds: [amore.id, amore.id, durfi.id] });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.user.team.name, 'Durfi Sales');
    assert.deepEqual(
      res.body.data.user.otherTeams.map((entry) => entry.team.name),
      ['Amore Sales'],
    );
    const { AuditLog } = await import('#modules/audit/audit-log.model.js');
    const log = await AuditLog.findOne({ targetId: jaya.user._id }).sort({ _id: -1 }).lean();
    assert.deepEqual(log.changes.otherTeams.to.map(String), [amore.id]);
  });

  it('a Team Lead can’t put someone in a team outside their own', async () => {
    const role = await server.models.Role.findOne({ slug: 'sales-exec' });
    const { assertCanManageUser } = await import('#modules/user/user.service.js');
    assert.ok(role && assertCanManageUser);
    const service = await import('#modules/user/user.service.js');
    const { getCachedRole } = await import('#modules/role/role.cache.js');
    const superRole = await getCachedRole(admin.user.role);
    const lead = { ...superRole, id: String(rina.user._id), name: 'Lead', scope: 'team' };
    lead.permissions = superRole.permissions;
    lead.teamId = durfi.id;
    lead.regionId = null;
    await assert.rejects(
      service.updateUser(lead, jaya.user._id, { otherTeamIds: [amore.id, serta.id] }),
      (error) => error.code === 'OUT_OF_SCOPE',
    );
  });
});

describe('Lead distribution', () => {
  it('gives them both brands’ leads, each in its own team, sharing turns with teammates', async () => {
    const before = await Lead.countDocuments({ brand: 'amore' });
    assert.equal(before, 0);
    const leads = [];
    for (let i = 0; i < 6; i += 1) leads.push(await newLead('amore'));
    assert.ok(leads.every((lead) => id(lead.team) === amore.id));
    const toJaya = leads.filter((lead) => id(lead.assignedTo) === id(jaya.user)).length;
    assert.equal(toJaya, 3, 'equal turns with Rina');
  });

  it('keeps a separate turn per team, so a busy brand doesn’t cost turns in the other', async () => {
    for (let i = 0; i < 5; i += 1) {
      const lead = await newLead('durfi');
      assert.equal(id(lead.assignedTo), id(jaya.user));
      assert.equal(id(lead.team), durfi.id);
    }
    const owners = [];
    for (let i = 0; i < 4; i += 1) owners.push(id((await newLead('amore')).assignedTo));
    assert.equal(owners.filter((owner) => owner === id(jaya.user)).length, 2);
  });

  it('never gives them a third brand’s leads', async () => {
    assert.equal(id((await newLead('serta')).assignedTo), id(omar.user));
  });

  it('pausing stops both brands; resuming brings both back', async () => {
    const pause = (inRotation) =>
      admin.api.patch(`/org/teams/${amore.id}/members/${jaya.user._id}`, { inRotation });
    assert.equal((await pause(false)).status, 200);
    for (let i = 0; i < 3; i += 1) {
      assert.equal(id((await newLead('amore')).assignedTo), id(rina.user));
    }
    assert.equal((await newLead('durfi')).assignedTo, null);
    assert.equal((await pause(true)).status, 200);
    await distributionIdle();
    const owners = [];
    for (let i = 0; i < 2; i += 1) owners.push(id((await newLead('amore')).assignedTo));
    assert.ok(owners.includes(id(jaya.user)), 'rejoins at the team’s current turn');
  });

  it('shows them in both teams on the Teams page and in the Studio', async () => {
    const teams = (await admin.api.get('/org/teams')).body.data.teams;
    for (const team of [durfi, amore]) {
      const row = teams.find((item) => item.id === team.id);
      assert.ok(row.members.some((member) => member.id === id(jaya.user)));
      assert.equal(row.userCount, row.members.length);
    }
    const studio = (await admin.api.get('/distribution/overview')).body.data.teams;
    const today = (team) =>
      studio.find((item) => item.id === team.id).members.find((member) => member.id === id(jaya.user))
        .assignedToday;
    const { DistributionEvent } = await import('#modules/distribution/distribution-event.model.js');
    for (const team of [durfi, amore]) {
      assert.equal(
        today(team),
        await DistributionEvent.countDocuments({
          assignee: jaya.user._id,
          team: team._id,
          outcome: 'assigned',
        }),
      );
    }
  });
});

describe('Working both brands', () => {
  it('sees all their leads of both brands, and nobody else’s', async () => {
    const res = await jaya.api.get('/leads?limit=100');
    assert.equal(res.status, 200);
    const { leads } = res.body.data;
    assert.deepEqual([...new Set(leads.map((lead) => lead.brand))].sort(), ['amore', 'durfi']);
    assert.ok(leads.every((lead) => lead.assignedTo.id === id(jaya.user)));
    assert.equal(leads.length, await Lead.countDocuments({ assignedTo: jaya.user._id }));
  });

  it('a lead given by hand goes to the team of its brand', async () => {
    const lead = await newLead('amore', {}, { placement: { assignedTo: rina.user._id, team: amore._id } });
    const res = await admin.api.post('/leads/assign', {
      leadIds: [id(lead)],
      assigneeId: id(jaya.user),
    });
    assert.equal(res.status, 200);
    const after = await Lead.findById(lead._id).lean();
    assert.equal(id(after.assignedTo), id(jaya.user));
    assert.equal(id(after.team), amore.id);
  });

  it('a returning customer of either brand comes back to them', async () => {
    const phone = nextPhone();
    const first = await newLead(
      'amore',
      { phone },
      { placement: { assignedTo: jaya.user._id, team: amore._id } },
    );
    await Lead.updateOne({ _id: first._id }, { status: 'junk', isOpen: false, closedAt: new Date() });
    const again = await newLead('amore', { phone });
    assert.notEqual(id(again), id(first));
    assert.equal(id(again.assignedTo), id(jaya.user));
    assert.equal(id(again.team), amore.id);
  });

  it('sees and picks up missed calls of both brands, not a third', async () => {
    const calls = {};
    for (const brand of ['durfi', 'amore', 'serta']) calls[brand] = await newLead(brand, { source: 'ivr' });
    const list = (await jaya.api.get('/leads/missed-ivr')).body.data;
    assert.deepEqual(list.leads.map((lead) => lead.brand).sort(), ['amore', 'durfi']);
    const summary = (await jaya.api.get('/leads/summary')).body.data;
    assert.equal(summary.missedIvr, 2);
    const picked = await jaya.api.post(`/leads/${id(calls.amore)}/pick-up`);
    assert.equal(picked.status, 200);
    const after = await Lead.findById(calls.amore._id).lean();
    assert.equal(id(after.assignedTo), id(jaya.user));
    assert.equal(id(after.team), amore.id);
    assert.equal((await jaya.api.post(`/leads/${id(calls.serta)}/pick-up`)).status, 404);
  });

  it('can transfer with teammates of either team', async () => {
    const targets = (await jaya.api.get('/leads/transfer-targets')).body.data;
    assert.ok(JSON.stringify(targets).includes('Rina'));
    assert.ok(!JSON.stringify(targets).includes('Omar'));
    const lead = await newLead('amore', {}, { placement: { assignedTo: rina.user._id, team: amore._id } });
    const asked = await rina.api.post(`/leads/${id(lead)}/transfers`, { toUserId: id(jaya.user) });
    assert.equal(asked.status, 201);
    const { LeadTransfer } = await import('#modules/lead/lead-transfer.model.js');
    const transfer = await LeadTransfer.findOne({ lead: lead._id }).lean();
    assert.equal((await jaya.api.post(`/transfers/${id(transfer)}/accept`)).status, 200);
    const after = await Lead.findById(lead._id).lean();
    assert.equal(id(after.assignedTo), id(jaya.user));
    assert.equal(id(after.team), amore.id);
  });

  it('managers see them under each team with that team’s leads, and move one team’s leads only', async () => {
    const row = async (team) =>
      (await admin.api.get('/leads/teams')).body.data.teams
        .find((item) => item.id === team.id)
        .people.find((person) => person.id === id(jaya.user));
    const open = (brand) => Lead.countDocuments({ assignedTo: jaya.user._id, isOpen: true, brand });
    const durfiOpen = await open('durfi');
    const amoreOpen = await open('amore');
    assert.equal((await row(durfi)).open, durfiOpen);
    assert.equal((await row(amore)).open, amoreOpen);

    const res = await admin.api.post(`/leads/people/${id(jaya.user)}/move-leads`, {
      to: 'team',
      teamId: amore.id,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.moved, amoreOpen);
    assert.deepEqual(res.body.data.to, ['Rina']);
    assert.equal(await open('amore'), 0);
    assert.equal(await open('durfi'), durfiOpen, 'Durfi leads stay');
  });
});

describe('Changing teams', () => {
  it('moving the main team keeps the other team; leaving the main team makes the other one main', async () => {
    assert.equal((await patchUser(jaya, { teamId: serta.id })).status, 200);
    let user = await User.findById(jaya.user._id).lean();
    assert.equal(id(user.team), serta.id);
    assert.deepEqual(
      user.otherTeams.map((entry) => id(entry.team)),
      [amore.id],
    );

    assert.equal((await patchUser(jaya, { teamId: null })).status, 200);
    user = await User.findById(jaya.user._id).lean();
    assert.equal(id(user.team), amore.id);
    assert.deepEqual(user.otherTeams, []);
  });

  it('a deactivated person leaves both rotations and their leads are shared out', async () => {
    assert.equal((await patchUser(jaya, { teamId: durfi.id, otherTeamIds: [amore.id] })).status, 200);
    await newLead('durfi');
    assert.equal((await patchUser(jaya, { isActive: false })).status, 200);
    await distributionIdle();
    assert.equal(await Lead.countDocuments({ assignedTo: jaya.user._id, isOpen: true }), 0);
    assert.equal(id((await newLead('amore')).assignedTo), id(rina.user));
  });
});
