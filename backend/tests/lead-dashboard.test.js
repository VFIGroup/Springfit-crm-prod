import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let Lead;
let ingestLead;
let rangeBuckets;
let admin;
let ravi;
let sana;
let lead;
let seema;
let raviSale;

let phoneCounter = 0;
const nextPhone = () => `+91 95${String(++phoneCounter).padStart(8, '0')}`;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A lead given directly to someone, received now unless `receivedAt` says otherwise. */
async function leadFor(member, brand, { source = 'meta', receivedAt } = {}) {
  const { lead: created } = await ingestLead(
    { name: `Dash ${brand} ${phoneCounter}`, phone: nextPhone(), brand, source, city: 'Pune' },
    { placement: { assignedTo: member.user._id, team: member.user.team, region: null } },
  );
  if (receivedAt) await Lead.updateOne({ _id: created._id }, { receivedAt });
  return String(created._id);
}

const dashboard = async (who, query = '') => {
  const res = await who.api.get(`/leads/dashboard${query}`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
};

before(async () => {
  server = await startTestServer();
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  ({ ingestLead } = await import('#modules/lead/lead-intake.service.js'));
  ({ rangeBuckets } = await import('#modules/lead/lead-dashboard.service.js'));
  await Lead.init();

  const springfit = await server.models.Team.create({
    name: 'Springfit Dash',
    brand: 'springfit',
    autoAssign: false,
  });
  const serta = await server.models.Team.create({ name: 'Serta Dash', brand: 'serta', autoAssign: false });
  admin = await server.signedIn({ role: 'admin', name: 'Asha Admin' });
  ravi = await server.signedIn({ role: 'sales-exec', team: springfit, name: 'Ravi' });
  sana = await server.signedIn({ role: 'sales-exec', team: springfit, name: 'Sana' });
  lead = await server.signedIn({ role: 'team-lead', team: springfit, name: 'Lata Lead' });
  seema = await server.signedIn({ role: 'sales-exec', team: serta, name: 'Seema' });

  // This week: Ravi 2 Springfit (one sold after a call), Sana 1 Springfit (junk), Seema 1 Serta (overdue call back).
  raviSale = await leadFor(ravi, 'springfit');
  await leadFor(ravi, 'springfit', { source: 'google' });
  const sanaJunk = await leadFor(sana, 'springfit');
  const seemaLead = await leadFor(seema, 'serta');
  // The week before: one more for Ravi (only in "previous").
  await leadFor(ravi, 'springfit', { receivedAt: new Date(Date.now() - 9 * DAY_MS) });

  assert.equal(
    (await ravi.api.post(`/leads/${raviSale}/calls`, { outcome: 'busy', note: 'Busy' })).status,
    200,
  );
  assert.equal(
    (
      await ravi.api.post(`/leads/${raviSale}/status`, {
        status: 'sale',
        note: 'Bought',
        sale: { items: [{ name: 'Test mattress', unitPrice: 20000 }] },
      })
    ).status,
    200,
  );
  const junk = await sana.api.post(`/leads/${sanaJunk}/status`, {
    status: 'junk',
    junkReason: 'budget_issue',
    note: 'Too expensive',
  });
  assert.equal(junk.status, 200, JSON.stringify(junk.body));
  await Lead.updateOne({ _id: seemaLead }, { nextFollowUpAt: new Date(Date.now() - DAY_MS) });
});

after(async () => {
  await server?.stop();
});

describe('Lead dashboard', () => {
  it('shows the headline numbers, charts and lists for everyone an admin can see', async () => {
    const data = await dashboard(admin, '?range=7d');
    assert.equal(data.scope, 'all');
    assert.equal(data.kpis.received.value, 4);
    assert.equal(data.kpis.received.previous, 1);
    assert.equal(data.kpis.sales.value, 1);
    assert.equal(data.kpis.conversion.value, 50, 'one sale, one junk');
    assert.equal(data.kpis.conversion.closed, 2);
    assert.equal(data.kpis.calls.value, 1);
    assert.equal(data.series.length, 7);
    assert.equal(data.series.at(-1).received, 4);
    assert.deepEqual(Object.fromEntries(data.brands.map((row) => [row.key, row.count])), {
      springfit: 3,
      serta: 1,
    });
    assert.deepEqual(Object.fromEntries(data.sources.map((row) => [row.key, row.count])), {
      meta: 3,
      google: 1,
    });
    assert.equal(data.pipeline.open, 3, 'sale and junk are closed');
    assert.equal(data.followUps.overdue, 1);
    assert.equal(data.followUps.leads[0].owner.name, 'Seema');
    assert.ok(data.recent.length >= 4 && data.recent.length <= 6);

    const raviRow = data.team.find((row) => row.name === 'Ravi');
    assert.deepEqual(
      {
        received: raviRow.received,
        calls: raviRow.calls,
        sales: raviRow.sales,
        conversion: raviRow.conversion,
      },
      { received: 2, calls: 1, sales: 1, conversion: 100 },
    );
    assert.equal(data.team[0].name, 'Ravi', 'most sales first');
  });

  it('never sends phone numbers or emails', async () => {
    const body = JSON.stringify(await dashboard(admin, '?range=30d'));
    assert.ok(!body.includes('+91'), 'no phone numbers');
    assert.ok(!/"(phone|email|phoneEnc|emailEnc)"/.test(body), 'no contact fields');
  });

  it('limits a sales exec to their own leads, without the team table', async () => {
    const data = await dashboard(ravi, '?range=7d');
    assert.equal(data.scope, 'own');
    assert.equal(data.kpis.received.value, 2);
    assert.equal(data.kpis.received.previous, 1);
    assert.equal(data.kpis.sales.value, 1);
    assert.equal(data.team, null);
    assert.ok(data.recent.every((row) => row.owner.name === 'Ravi'));

    const seemaView = await dashboard(seema, '?range=7d');
    assert.equal(seemaView.kpis.calls.value, 0, "Ravi's calls are not Seema's");
  });

  it('limits a team lead to their team', async () => {
    const data = await dashboard(lead, '?range=7d');
    assert.equal(data.scope, 'team');
    assert.equal(data.kpis.received.value, 3);
    const names = data.team.map((row) => row.name);
    assert.ok(names.includes('Ravi') && names.includes('Sana'));
    assert.ok(!names.includes('Seema'));
  });

  it('filters by brand, calls included', async () => {
    const serta = await dashboard(admin, '?range=7d&brand=serta');
    assert.equal(serta.kpis.received.value, 1);
    assert.equal(serta.kpis.calls.value, 0, 'the only call was on a Springfit lead');
    assert.equal(serta.kpis.sales.value, 0);
    const springfit = await dashboard(admin, '?range=7d&brand=springfit');
    assert.equal(springfit.kpis.calls.value, 1);
  });

  it('uses hours for today and days for longer ranges', async () => {
    const today = await dashboard(admin, '?range=today');
    assert.equal(today.range.unit, 'hour');
    assert.equal(today.kpis.received.value, 4);
    assert.equal((await dashboard(admin, '?range=90d')).series.length, 90);

    // 15:30 IST: hours 00 to 15.
    const { buckets, unit } = rangeBuckets('today', new Date('2026-12-19T10:00:00Z'));
    assert.equal(unit, 'hour');
    assert.equal(buckets.length, 16);
    assert.equal(buckets[0].start.toISOString(), '2026-12-18T18:30:00.000Z');
    const week = rangeBuckets('7d', new Date('2026-12-19T10:00:00Z'));
    assert.equal(week.buckets.at(-1).key, '2026-12-19');
    assert.equal(week.previousTo.toISOString(), week.from.toISOString());
  });

  it('rejects an unknown range or brand', async () => {
    assert.equal((await admin.api.get('/leads/dashboard?range=decade')).status, 400);
    assert.equal((await admin.api.get('/leads/dashboard?brand=acme')).status, 400);
  });
});
