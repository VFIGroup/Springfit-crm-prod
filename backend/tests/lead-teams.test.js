import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let Lead;
let ingestLead;
let distributionIdle;
let admin;
let team;
let ravi;
let sana;
let tara;
let otherTeamPerson;

let phoneCounter = 0;
const nextPhone = () => `+91 97${String(++phoneCounter).padStart(8, '0')}`;

/** A live Springfit lead, routed by the rotation. */
async function liveLead() {
  const { lead } = await ingestLead({
    name: 'Team Lead',
    phone: nextPhone(),
    brand: 'springfit',
    source: 'meta',
  });
  await distributionIdle();
  return Lead.findById(lead._id).lean();
}

/** A lead given straight to someone. */
async function leadOwnedBy(member) {
  const { lead } = await ingestLead(
    { name: 'Owned Lead', phone: nextPhone(), brand: 'springfit', source: 'meta' },
    { placement: { assignedTo: member.user._id, team: member.user.team, region: null } },
  );
  return lead._id;
}

const openCount = (member) => Lead.countDocuments({ assignedTo: member.user._id, isOpen: true });
const absence = (member, absent) =>
  admin.api.patch(`/leads/people/${member.user._id}/absence`).send({ absent });

before(async () => {
  server = await startTestServer();
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
  ({ distributionIdle } = await import('#modules/distribution/distribution.service.js'));
  const { DistributionSettings } = await import('#modules/distribution/distribution-settings.model.js');
  await Lead.init();
  await DistributionSettings.create({
    enabled: true,
    startFrom: new Date('2020-01-01'),
    officeHours: { enabled: false },
    onlineOnly: false,
  });

  admin = await server.signedIn({ role: 'admin', name: 'Asha Admin' });
  team = await server.models.Team.create({ name: 'Springfit Sales', brand: 'springfit', autoAssign: true });
  ravi = await server.signedIn({ role: 'sales-exec', team, name: 'Ravi' });
  sana = await server.signedIn({ role: 'sales-exec', team, name: 'Sana' });
  tara = await server.signedIn({ role: 'sales-exec', team, name: 'Tara' });
  const serta = await server.models.Team.create({ name: 'Serta Sales', brand: 'serta', autoAssign: true });
  otherTeamPerson = await server.signedIn({ role: 'sales-exec', team: serta, name: 'Omar' });
});

after(async () => {
  await distributionIdle?.();
  await server?.stop();
});

describe('Teams overview', () => {
  it('lists each team with its people and how many open leads each holds', async () => {
    await leadOwnedBy(ravi);
    await leadOwnedBy(ravi);
    await leadOwnedBy(sana);
    const res = await admin.api.get(`/leads/teams`);
    assert.equal(res.status, 200);
    const springfit = res.body.data.teams.find((row) => row.name === 'Springfit Sales');
    assert.deepEqual(
      springfit.people.map((person) => [person.name, person.open, person.fresh]),
      [
        ['Ravi', 2, 2],
        ['Sana', 1, 1],
        ['Tara', 0, 0],
      ],
    );
    assert.equal(springfit.open, 3);
    assert.equal(springfit.absentToday, 0);
    assert.ok(res.body.data.teams.some((row) => row.name === 'Serta Sales'));
  });

  it('shows nothing to a salesperson who only sees their own leads', async () => {
    const res = await ravi.api.get(`/leads/teams`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.teams, []);
  });
});

describe('Absent today', () => {
  it('only managers who can assign leads can mark someone absent', async () => {
    const res = await sana.api.patch(`/leads/people/${ravi.user._id}/absence`).send({ absent: true });
    assert.equal(res.status, 403);
  });

  it('skips an absent person in the rotation until they are marked present', async () => {
    const res = await absence(tara, true);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.person.absentToday, true);

    const owners = new Set();
    for (let i = 0; i < 4; i += 1) owners.add(String((await liveLead()).assignedTo));
    assert.ok(!owners.has(String(tara.user._id)), 'Tara gets nothing while absent');

    const teams = (await admin.api.get(`/leads/teams`)).body.data.teams;
    const springfit = teams.find((row) => row.name === 'Springfit Sales');
    assert.equal(springfit.absentToday, 1);
    assert.equal(springfit.people.find((person) => person.name === 'Tara').absentToday, true);

    assert.equal((await absence(tara, false)).body.data.person.absentToday, false);
    const back = new Set();
    for (let i = 0; i < 3; i += 1) back.add(String((await liveLead()).assignedTo));
    assert.ok(back.has(String(tara.user._id)), 'Tara is back in the rotation');
  });

  it('is only for today', async () => {
    const { User } = server.models;
    await User.updateOne({ _id: tara.user._id }, { absentOn: new Date('2020-01-01T00:00:00Z') });
    const teams = (await admin.api.get(`/leads/teams`)).body.data.teams;
    const person = teams.flatMap((row) => row.people).find((row) => row.name === 'Tara');
    assert.equal(person.absentToday, false);
  });
});

describe('Moving an absent person’s leads', () => {
  it('moves all of them to one chosen teammate', async () => {
    await leadOwnedBy(ravi);
    const before = await openCount(ravi);
    const sanaBefore = await openCount(sana);
    const res = await admin.api
      .post(`/leads/people/${ravi.user._id}/move-leads`)
      .send({ to: 'person', toUserId: String(sana.user._id) });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.moved, before);
    assert.deepEqual(res.body.data.to, ['Sana']);
    assert.equal(await openCount(ravi), 0);
    assert.equal(await openCount(sana), sanaBefore + before);
  });

  it('shares them among the teammates who are present', async () => {
    await absence(ravi, true);
    for (let i = 0; i < 4; i += 1) await leadOwnedBy(sana);
    const total = await openCount(sana);
    const res = await admin.api.post(`/leads/people/${sana.user._id}/move-leads`).send({ to: 'team' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.moved, total);
    assert.deepEqual(res.body.data.to, ['Tara'], 'Ravi is absent, so only Tara takes them');
    assert.equal(await openCount(ravi), 0);
    assert.equal((await openCount(tara)) >= total, true);
    await absence(ravi, false);
  });

  it('splits evenly when several teammates are present', async () => {
    for (let i = 0; i < 4; i += 1) await leadOwnedBy(tara);
    const ravi0 = await openCount(ravi);
    const sana0 = await openCount(sana);
    const total = await openCount(tara);
    const res = await admin.api.post(`/leads/people/${tara.user._id}/move-leads`).send({ to: 'team' });
    assert.equal(res.body.data.moved, total);
    const gotRavi = (await openCount(ravi)) - ravi0;
    const gotSana = (await openCount(sana)) - sana0;
    assert.equal(gotRavi + gotSana, total);
    assert.ok(Math.abs(gotRavi - gotSana) <= 1, 'shared evenly');
  });

  it('refuses a teammate who is absent, or someone from another team', async () => {
    await leadOwnedBy(ravi);
    await absence(sana, true);
    const absent = await admin.api
      .post(`/leads/people/${ravi.user._id}/move-leads`)
      .send({ to: 'person', toUserId: String(sana.user._id) });
    assert.equal(absent.status, 400);
    assert.equal(absent.body.error?.code ?? absent.body.code, 'ASSIGNEE_ABSENT');
    await absence(sana, false);

    const outsider = await admin.api
      .post(`/leads/people/${ravi.user._id}/move-leads`)
      .send({ to: 'person', toUserId: String(otherTeamPerson.user._id) });
    assert.equal(outsider.status, 400);
  });

  it('needs a teammate when moving to one person, and the right permission', async () => {
    const missing = await admin.api.post(`/leads/people/${ravi.user._id}/move-leads`).send({ to: 'person' });
    assert.equal(missing.status, 400);
    const forbidden = await sana.api.post(`/leads/people/${ravi.user._id}/move-leads`).send({ to: 'team' });
    assert.equal(forbidden.status, 403);
  });
});
