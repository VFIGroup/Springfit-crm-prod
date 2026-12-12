import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startTestServer } from './helpers.js';

const run = promisify(execFile);
const BACKEND = fileURLToPath(new URL('..', import.meta.url));
const script = (...args) =>
  run(process.execPath, ['scripts/hotel-leads.js', '--team', 'Springfit Hotel', ...args], {
    cwd: BACKEND,
    env: process.env,
  });

const START = new Date('2026-12-10T07:00:00Z');
const HOTEL = { name: 'LEAD GEN| Hotel Leads', adSetName: 'SPF_Hotel_Markets_Major_Hotel_City' };

let server;
let Lead;
let hotelTeam;
let salesTeam;
let ravi;
let hotelPeople;
const leads = {};
let phoneCounter = 0;

/** A lead as it is in the database before lead types existed (no leadType). */
async function lead(key, fields) {
  phoneCounter += 1;
  const received = fields.lastEnquiryAt ?? new Date('2026-12-11T06:00:00Z');
  const doc = await Lead.create({
    name: `Lead ${key}`,
    nameKeys: [`lead ${key}`],
    phoneEnc: 'x',
    phoneHash: `hash-${phoneCounter}`,
    phoneMasked: '+91 •••• 0000',
    brand: 'springfit',
    source: 'meta',
    receivedAt: received,
    lastEnquiryAt: received,
    ...fields,
  });
  await Lead.updateOne({ _id: doc._id }, { $unset: { leadType: 1 } });
  leads[key] = doc._id;
}
const load = (key) => Lead.findById(leads[key]).lean();

before(async () => {
  server = await startTestServer();
  ({ Lead } = await import('#modules/lead/lead.model.js'));
  const { DistributionSettings } = await import('#modules/distribution/distribution-settings.model.js');
  await Lead.init();
  await DistributionSettings.create({ key: 'global', enabled: false, startFrom: START });

  await server.createUser({ role: 'super-admin', name: 'Sam Super' });
  salesTeam = await server.models.Team.create({
    name: 'Springfit Sales',
    brand: 'springfit',
    autoAssign: true,
  });
  hotelTeam = await server.models.Team.create({ name: 'Springfit Hotel', brand: 'springfit' });
  ravi = await server.createUser({ team: salesTeam, name: 'Ravi' });
  hotelPeople = [
    await server.createUser({ team: hotelTeam, name: 'Namrata' }),
    await server.createUser({ team: hotelTeam, name: 'Pooja' }),
  ];
  const withRavi = { assignedTo: ravi._id, team: salesTeam._id };

  await lead('uncalled1', { campaign: HOTEL, ...withRavi });
  await lead('uncalled2', { campaign: { formName: 'Hotel lead form 22-06' }, ...withRavi });
  await lead('called', { campaign: HOTEL, ...withRavi, callAttempts: 1 });
  await lead('older', { campaign: HOTEL, lastEnquiryAt: new Date('2026-12-05T06:00:00Z') });
  await lead('olderInSalesQueue', {
    campaign: HOTEL,
    team: salesTeam._id,
    lastEnquiryAt: new Date('2026-12-09T18:00:00Z'),
  });
  await lead('newer', { campaign: HOTEL });
  await lead('history', {
    campaign: HOTEL,
    isHistory: true,
    lastEnquiryAt: new Date('2026-11-01T06:00:00Z'),
  });
  await lead('retail', { campaign: { name: 'Diwali sale' }, ...withRavi });
  await lead('serta', { brand: 'serta', campaign: { formName: 'Bulk Hospitality | Serta India' } });
});

after(async () => {
  await server?.stop();
});

describe('Hotel leads setup script', () => {
  it('dry run: shows what it would do and changes nothing', async () => {
    const { stdout } = await script();
    assert.match(stdout, /Dry run/);
    assert.match(stdout, /Mark Hotel\s+8 leads/);
    assert.match(stdout, /Team queue\s+2 older/);
    assert.match(stdout, /Round robin\s+2 uncalled/);
    assert.match(stdout, /In rotation:\s+2 people/);
    assert.equal((await server.models.Team.findById(hotelTeam._id).lean()).leadType, 'retail');
    assert.equal(await Lead.countDocuments({ leadType: 'hotel' }), 0);
  });

  it('--apply: switches the team, marks leads, queues older ones and moves uncalled ones', async () => {
    const { stdout } = await script('--apply');
    assert.match(stdout, /Done/);

    const team = await server.models.Team.findById(hotelTeam._id).lean();
    assert.equal(team.leadType, 'hotel');
    assert.equal(team.autoAssign, true);

    const hotelIds = hotelPeople.map((person) => String(person._id));
    const [uncalled1, uncalled2] = [await load('uncalled1'), await load('uncalled2')];
    for (const item of [uncalled1, uncalled2]) {
      assert.equal(item.leadType, 'hotel');
      assert.equal(String(item.team), String(hotelTeam._id));
      assert.ok(hotelIds.includes(String(item.assignedTo)));
    }
    assert.notEqual(String(uncalled1.assignedTo), String(uncalled2.assignedTo), 'round robin');

    const called = await load('called');
    assert.equal(String(called.assignedTo), String(ravi._id), 'worked leads stay with their owner');
    assert.equal(called.leadType, 'hotel');

    const older = await load('older');
    assert.equal(older.assignedTo, null);
    assert.equal(String(older.team), String(hotelTeam._id), 'older ones wait in the team queue');
    const fromSales = await load('olderInSalesQueue');
    assert.equal(fromSales.assignedTo, null);
    assert.equal(
      String(fromSales.team),
      String(hotelTeam._id),
      "older ones in another team's queue move too",
    );

    const newer = await load('newer');
    assert.equal(newer.team, null, 'left for distribution');
    assert.equal(newer.leadType, 'hotel');

    const history = await load('history');
    assert.equal(history.isHistory, true);
    assert.equal(history.team, null);
    assert.equal(history.leadType, 'hotel');

    assert.equal((await load('retail')).leadType, undefined, 'retail leads untouched');
    assert.equal(String((await load('retail')).assignedTo), String(ravi._id));
    assert.equal((await load('serta')).leadType, 'hotel');
    assert.equal((await load('serta')).team, null);

    assert.equal(await server.models.AuditLog.countDocuments({ action: 'team.update' }), 1);
    assert.equal(await server.models.AuditLog.countDocuments({ action: 'lead.bulk_assign' }), 2);
  });

  it('is safe to run again', async () => {
    await script('--apply');
    assert.equal(
      await server.models.AuditLog.countDocuments({ action: 'team.update' }),
      1,
      'team not switched twice',
    );
    const { stdout } = await script();
    assert.match(stdout, /Mark Hotel\s+0 leads/);
    assert.match(stdout, /Team queue\s+0 older/);
    assert.match(stdout, /Round robin\s+0 uncalled/);
  });
});
