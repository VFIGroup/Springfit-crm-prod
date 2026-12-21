import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import request from 'supertest';
import { API, startTestServer, waitFor } from './helpers.js';

let server;
let uploadDir;
let region;
let team;
let otherTeam;
let manager; // visit.manage + visit.view, team scope
let exec; // Field Sales Executive in `team`
let otherExec; // Field Sales Executive in `otherTeam`
let helpers;
let models;

// A shop in Connaught Place and points near / far from it.
const SHOP = { lat: 28.6315, lng: 77.2167 };
const NEAR = { lat: 28.6317, lng: 77.2169, accuracyM: 12 }; // ~30 m away
const FAR = { lat: 28.6415, lng: 77.2167, accuracyM: 10 }; // ~1.1 km away

const fakeJpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]);

async function uploadPhoto(who, bytes = fakeJpeg(), type = 'image/jpeg') {
  return request(server.app)
    .post(`${API}/visits/photos`)
    .set('Authorization', `Bearer ${who.accessToken}`)
    .set('Content-Type', type)
    .send(bytes);
}

async function addDealer(body) {
  const res = await manager.api.post('/dealers', body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.dealer;
}

before(async () => {
  uploadDir = await mkdtemp(path.join(os.tmpdir(), 'vfi-visits-'));
  server = await startTestServer({ env: { UPLOAD_DIR: uploadDir } });
  helpers = await import('#modules/visit/visit.helpers.js');
  const visitModels = await import('#modules/visit/visit.model.js');
  const { Dealer } = await import('#modules/visit/dealer.model.js');
  const { BeatPlan } = await import('#modules/visit/beat-plan.model.js');
  const { Notification } = await import('#modules/notification/notification.model.js');
  models = { ...visitModels, Dealer, BeatPlan, Notification };

  region = await server.createRegion('North');
  team = await server.createTeam('Delhi Field', region);
  otherTeam = await server.createTeam('Noida Field', region);
  await server.models.Role.create({
    slug: 'field-manager',
    name: 'Field Manager',
    scope: 'team',
    permissions: ['visit.view', 'visit.manage'],
  });
  manager = await server.signedIn({ role: 'field-manager', team, name: 'Meera Manager' });
  exec = await server.signedIn({ role: 'field-exec', team, name: 'Ravi Field' });
  otherExec = await server.signedIn({ role: 'field-exec', team: otherTeam, name: 'Sunil Field' });
});

after(async () => {
  await server?.stop();
  if (uploadDir) await rm(uploadDir, { recursive: true, force: true });
});

describe('Dealers', () => {
  it('managers add dealers for their executives; each executive sees only their own', async () => {
    const dealer = await addDealer({
      name: 'Sharma Furniture',
      city: 'Delhi',
      phone: '98765 43210',
      assignedTo: [String(exec.user._id)],
      ...SHOP,
    });
    assert.match(dealer.code, /^D-\d{4}$/);
    assert.equal(dealer.status, 'active');
    assert.equal(dealer.phone, '+91 98765 43210');
    assert.deepEqual(
      dealer.assignedTo.map((person) => person.name),
      ['Ravi Field'],
    );

    const mine = await exec.api.get('/dealers');
    assert.ok(mine.body.data.dealers.some((item) => item.id === dealer.id));
    const theirs = await otherExec.api.get('/dealers');
    assert.ok(!theirs.body.data.dealers.some((item) => item.id === dealer.id));
    assert.equal((await otherExec.api.get(`/dealers/${dealer.id}`)).status, 404);
  });

  it('lists with sorting, per-type counts and phone search', async () => {
    await addDealer({
      name: 'Aaron Mattress',
      city: 'Zirakpur',
      type: 'exclusive',
      phone: '91234 56789',
      ...SHOP,
    });
    await addDealer({ name: 'Zed Sleep', city: 'Agra', ...SHOP });

    const byName = await manager.api.get('/dealers?sort=name');
    const names = byName.body.data.dealers.map((item) => item.name);
    assert.deepEqual(
      names,
      [...names].sort((a, b) => a.localeCompare(b)),
    );
    const byCity = await manager.api.get('/dealers?sort=-city');
    assert.equal(byCity.body.data.dealers[0].city, 'Zirakpur');
    assert.equal((await manager.api.get('/dealers?sort=price')).status, 400);

    const exclusive = await manager.api.get('/dealers?type=exclusive');
    assert.deepEqual(
      exclusive.body.data.dealers.map((item) => item.name),
      ['Aaron Mattress'],
    );
    const { typeCounts, total } = exclusive.body.data;
    assert.equal(typeCounts.exclusive, 1);
    assert.equal(
      typeCounts.partner + typeCounts.exclusive,
      (await manager.api.get('/dealers')).body.data.total,
    );
    assert.equal(total, 1);

    const byPhone = await manager.api.get('/dealers?q=4567');
    assert.deepEqual(
      byPhone.body.data.dealers.map((item) => item.name),
      ['Aaron Mattress'],
    );
  });

  it('managers can only assign executives from their own teams', async () => {
    const res = await manager.api.post('/dealers', {
      name: 'Outside Shop',
      assignedTo: [String(otherExec.user._id)],
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'EXECUTIVE_OUT_OF_SCOPE');
  });

  it('an executive adds a new shop where they stand', async () => {
    const missing = await exec.api.post('/dealers', { name: 'Gupta Sleep Store' });
    assert.equal(missing.body.code, 'LOCATION_REQUIRED');

    const photo = await uploadPhoto(exec);
    const res = await exec.api.post('/dealers', {
      name: 'Gupta Sleep Store',
      ...NEAR,
      photoId: photo.body.data.photo.id,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const shop = res.body.data.dealer;
    assert.equal(shop.status, 'prospect');
    assert.equal(shop.locationSource, 'field');
    assert.equal(shop.photoId, photo.body.data.photo.id);
    assert.deepEqual(
      shop.assignedTo.map((person) => person.name),
      ['Ravi Field'],
    );
    // Executives can't edit dealers.
    assert.equal((await exec.api.patch(`/dealers/${shop.id}`, { name: 'Renamed' })).status, 403);
  });

  it('imports a spreadsheet: checks first, then saves', async () => {
    const rows = [
      {
        name: 'Import One',
        city: 'Delhi',
        location: 'https://maps.google.com/?q=28.6000,77.2000',
        executive: exec.user.email,
      },
      { name: 'Import Two', type: 'Exclusive  Partner', lat: '28.5', lng: '77.1' },
      { name: '', city: 'Delhi' },
      { name: 'Old Type', type: 'Distributor' },
      { name: 'Bad Brand', brands: 'acme' },
    ];
    const check = await manager.api.post('/dealers/import', { rows });
    assert.equal(check.status, 200);
    assert.equal(check.body.data.errors.length, 3);
    assert.match(
      check.body.data.errors.find((e) => e.name === 'Old Type').message,
      /Partner or Exclusive partner/,
    );
    assert.equal(check.body.data.applied, false);

    const good = rows.slice(0, 2);
    const applied = await manager.api.post('/dealers/import', { rows: good, apply: true });
    assert.equal(applied.body.data.applied, true);
    assert.equal(applied.body.data.create, 2);
    const one = await models.Dealer.findOne({ name: 'Import One' }).lean();
    assert.deepEqual(one.location.coordinates, [77.2, 28.6]);
    assert.equal(String(one.assignedTo[0]), String(exec.user._id));
    const two = await models.Dealer.findOne({ name: 'Import Two' }).lean();
    assert.equal(two.type, 'exclusive');
    assert.equal(one.type, 'partner');
  });
});

describe('Beat plans', () => {
  it('draft -> sent -> approved; nobody approves their own plan; visits appear for today', async () => {
    const shop = await addDealer({ name: 'Plan Shop A', assignedTo: [String(exec.user._id)], ...SHOP });
    const today = helpers.istDay();
    const day = helpers.weekdayOf(today);

    const draft = await exec.api.post('/beat-plans', { stops: [{ day, dealerId: shop.id }] });
    assert.equal(draft.status, 201);
    const plan = draft.body.data.plan;
    assert.equal(plan.status, 'draft');
    assert.equal(plan.days[day][0].name, 'Plan Shop A');
    assert.equal(plan.actions.approve, false);

    // Only one plan in the works at a time.
    const second = await exec.api.post('/beat-plans', {});
    assert.equal(second.body.code, 'PLAN_OPEN');

    const sent = await exec.api.post(`/beat-plans/${plan.id}/submit`);
    assert.equal(sent.body.data.plan.status, 'pending');
    const notice = await models.Notification.findOne({
      user: manager.user._id,
      type: 'beat_plan_submitted',
    }).lean();
    assert.ok(notice, 'the manager is told');

    assert.equal((await exec.api.post(`/beat-plans/${plan.id}/approve`, {})).status, 403);
    assert.equal((await otherExec.api.get(`/beat-plans/${plan.id}`)).status, 404);

    const approved = await manager.api.post(`/beat-plans/${plan.id}/approve`, {});
    assert.equal(approved.body.data.plan.status, 'active');
    const approvedMail = await waitFor(() =>
      server.outbox.find(
        (item) =>
          item.type === 'notice' &&
          item.to === exec.user.email &&
          /approved your beat plan/.test(item.heading),
      ),
    );
    assert.match(approvedMail.link, new RegExp(`/beat-plans/${plan.id}$`));
    const visits = await models.Visit.find({ plan: plan.id, plannedDate: today }).lean();
    assert.equal(visits.length, 1);
    assert.equal(visits[0].status, 'planned');
    // The next 7 days hold the same weekday once more at most, so 1 or 2 visits in all.
    assert.ok((await models.Visit.countDocuments({ plan: plan.id })) >= 1);
  });

  it('changing an active plan makes a new version; the old one runs until approved', async () => {
    const active = await models.BeatPlan.findOne({ assignedTo: exec.user._id, status: 'active' }).lean();
    const shopB = await addDealer({ name: 'Plan Shop B', assignedTo: [String(exec.user._id)], ...SHOP });
    const day = helpers.weekdayOf(helpers.istDay());

    const revision = await exec.api.post('/beat-plans', {});
    assert.equal(revision.body.data.plan.version, 2);
    assert.equal(revision.body.data.plan.previous.id, String(active._id));
    const edited = await exec.api.patch(`/beat-plans/${revision.body.data.plan.id}`, {
      stops: [{ day, dealerId: shopB.id }],
    });
    assert.equal(edited.body.data.plan.days[day][0].name, 'Plan Shop B');
    assert.equal((await models.BeatPlan.findById(active._id).lean()).status, 'active');

    await exec.api.post(`/beat-plans/${revision.body.data.plan.id}/submit`);
    const sentBack = await manager.api.post(`/beat-plans/${revision.body.data.plan.id}/reject`, {
      comment: 'Add Saket',
    });
    assert.equal(sentBack.body.data.plan.status, 'rejected');
    assert.equal(sentBack.body.data.plan.reviewComment, 'Add Saket');

    await exec.api.post(`/beat-plans/${revision.body.data.plan.id}/submit`);
    await manager.api.post(`/beat-plans/${revision.body.data.plan.id}/approve`, {});
    assert.equal((await models.BeatPlan.findById(active._id).lean()).status, 'superseded');
    // Today's not-yet-started visit from the old version is gone; the new shop is planned.
    const today = helpers.istDay();
    const todays = await models.Visit.find({ assignedTo: exec.user._id, plannedDate: today, source: 'plan' })
      .populate('dealer', 'name')
      .lean();
    assert.deepEqual(
      todays.map((visit) => visit.dealer.name),
      ['Plan Shop B'],
    );
  });
});

describe('My day', () => {
  let visitId;

  it('start day, check in with a live photo near the shop, feedback, check out, end day', async () => {
    const myDay = await exec.api.get('/visits/my-day');
    assert.equal(myDay.status, 200);
    assert.equal(myDay.body.data.workDay, null);
    const visit = myDay.body.data.visits.find((item) => item.dealer.name === 'Plan Shop B');
    assert.ok(visit, JSON.stringify(myDay.body.data.visits));
    visitId = visit.id;

    const started = await exec.api.post('/visits/my-day/start', {
      ...NEAR,
      deviceAt: new Date().toISOString(),
    });
    assert.equal(started.status, 200);
    assert.ok(started.body.data.workDay.start.at);

    const noPhoto = await exec.api.post(`/visits/${visitId}/check-in`, {
      ...NEAR,
      photoId: '0123456789abcdef01234567',
    });
    assert.equal(noPhoto.body.code, 'PHOTO_REQUIRED');

    const notJpeg = await uploadPhoto(exec, Buffer.alloc(500, 1));
    assert.equal(notJpeg.body.code, 'PHOTO_TYPE');

    const photo = await uploadPhoto(exec);
    assert.equal(photo.status, 201);
    const photoId = photo.body.data.photo.id;

    // Someone else's visit is invisible.
    assert.equal((await otherExec.api.post(`/visits/${visitId}/check-in`, { ...NEAR, photoId })).status, 404);

    const checkedIn = await exec.api.post(`/visits/${visitId}/check-in`, { ...NEAR, photoId });
    assert.equal(checkedIn.status, 200, JSON.stringify(checkedIn.body));
    const inVisit = checkedIn.body.data.visit;
    assert.equal(inVisit.status, 'in_progress');
    assert.equal(inVisit.checkIn.far, false);
    assert.ok(inVisit.checkIn.distanceM < 60);

    // A photo can only be used once.
    const reused = await exec.api.post('/dealers', { name: 'Reuse', ...NEAR, photoId });
    assert.equal(reused.body.code, 'PHOTO_INVALID');

    // Can't end the day while at a shop.
    assert.equal((await exec.api.post('/visits/my-day/end', NEAR)).body.code, 'VISIT_OPEN');

    const feedback = await exec.api.patch(`/visits/${visitId}/feedback`, {
      said: 'Wants new pillows',
      needs: '10 queen mattresses',
    });
    assert.equal(feedback.body.data.visit.feedback.said, 'Wants new pillows');

    const pings = await exec.api.post('/visits/my-day/pings', {
      points: [
        { lat: 28.635, lng: 77.22, accuracyM: 8, at: new Date(Date.now() - 8 * 60_000).toISOString() },
        { lat: 28.64, lng: 77.23, accuracyM: 8, at: new Date(Date.now() - 4 * 60_000).toISOString() },
      ],
    });
    assert.equal(pings.body.data.tracking, true);

    const out = await exec.api.post(`/visits/${visitId}/check-out`, {
      ...NEAR,
      feedback: { suggestions: 'Weekend offer' },
    });
    assert.equal(out.body.data.visit.status, 'completed');
    assert.equal(out.body.data.visit.feedback.suggestions, 'Weekend offer');
    assert.equal(out.body.data.visit.feedback.said, 'Wants new pillows');

    const shop = await models.Dealer.findOne({ name: 'Plan Shop B' }).lean();
    assert.equal(shop.visitCount, 1);

    const ended = await exec.api.post('/visits/my-day/end', NEAR);
    assert.ok(ended.body.data.workDay.end.at);
    assert.ok(ended.body.data.workDay.distanceKm > 0);
    assert.equal((await exec.api.post('/visits/my-day/pings', { points: [NEAR] })).body.data.tracking, false);
  });

  it('flags a check-in far from the shop, and saves the location of a shop that had none', async () => {
    const farShop = await addDealer({ name: 'Far Check Shop', assignedTo: [String(exec.user._id)], ...SHOP });
    const noLocation = await addDealer({ name: 'No Pin Shop', assignedTo: [String(exec.user._id)] });
    const farVisit = (await exec.api.post('/visits', { dealerId: farShop.id })).body.data.visit;
    const pinVisit = (await exec.api.post('/visits', { dealerId: noLocation.id })).body.data.visit;

    const one = await exec.api.post(`/visits/${farVisit.id}/check-in`, {
      ...FAR,
      photoId: (await uploadPhoto(exec)).body.data.photo.id,
    });
    assert.equal(one.body.data.visit.checkIn.far, true);
    assert.ok(one.body.data.visit.checkIn.distanceM > 1000);

    // One shop at a time.
    const busy = await exec.api.post(`/visits/${pinVisit.id}/check-in`, {
      ...NEAR,
      photoId: (await uploadPhoto(exec)).body.data.photo.id,
    });
    assert.equal(busy.body.code, 'VISIT_OPEN');
    await exec.api.post(`/visits/${farVisit.id}/check-out`, {});

    const two = await exec.api.post(`/visits/${pinVisit.id}/check-in`, {
      ...NEAR,
      photoId: (await uploadPhoto(exec)).body.data.photo.id,
    });
    assert.equal(two.body.data.visit.checkIn.setShopLocation, true);
    const pinned = await models.Dealer.findById(noLocation.id).lean();
    assert.equal(pinned.locationSource, 'check_in');
    assert.deepEqual(pinned.location.coordinates, [NEAR.lng, NEAR.lat]);
    await exec.api.post(`/visits/${pinVisit.id}/check-out`, {});
  });

  it('replaces a rough spot from the address at the first check-in, without flagging it as far', async () => {
    const rough = await addDealer({ name: 'Rough Spot Shop', assignedTo: [String(exec.user._id)] });
    await models.Dealer.updateOne(
      { _id: rough.id },
      { $set: { location: { type: 'Point', coordinates: [FAR.lng, FAR.lat] }, locationSource: 'address' } },
    );
    const shown = await manager.api.get(`/dealers/${rough.id}`);
    assert.equal(shown.body.data.dealer.locationApprox, true);

    const visit = (await exec.api.post('/visits', { dealerId: rough.id })).body.data.visit;
    assert.equal(visit.dealer.locationApprox, true);
    const checkedIn = await exec.api.post(`/visits/${visit.id}/check-in`, {
      ...NEAR,
      photoId: (await uploadPhoto(exec)).body.data.photo.id,
    });
    assert.equal(checkedIn.body.data.visit.checkIn.far, false);
    assert.equal(checkedIn.body.data.visit.checkIn.distanceM, null);
    assert.equal(checkedIn.body.data.visit.checkIn.setShopLocation, true);
    const exact = await models.Dealer.findById(rough.id).lean();
    assert.equal(exact.locationSource, 'check_in');
    assert.deepEqual(exact.location.coordinates, [NEAR.lng, NEAR.lat]);
    await exec.api.post(`/visits/${visit.id}/check-out`, {});
  });

  it('checks in at a store that isn’t a dealer yet: no distance, nothing added to dealers', async () => {
    const dealersBefore = await models.Dealer.countDocuments();
    const visit = await models.Visit.create({
      assignedTo: exec.user._id,
      team: team._id,
      store: { name: 'Lotus Furniture', city: 'Delhi', key: 'LOTUS FURNITURE|DELHI' },
      plannedDate: helpers.istDay(),
      source: 'travel_plan',
      purpose: 'new_shop',
    });
    const shown = await exec.api.get(`/visits/${visit._id}`);
    assert.equal(shown.body.data.visit.dealer.name, 'Lotus Furniture');
    assert.equal(shown.body.data.visit.dealer.newStore, true);
    assert.equal(shown.body.data.visit.dealer.id, null);

    const checkedIn = await exec.api.post(`/visits/${visit._id}/check-in`, {
      ...FAR,
      photoId: (await uploadPhoto(exec)).body.data.photo.id,
    });
    assert.equal(checkedIn.status, 200, JSON.stringify(checkedIn.body));
    assert.equal(checkedIn.body.data.visit.checkIn.distanceM, null);
    assert.equal(checkedIn.body.data.visit.checkIn.far, false);
    assert.equal(checkedIn.body.data.visit.checkIn.setShopLocation, false);
    const done = await exec.api.post(`/visits/${visit._id}/check-out`, {
      feedback: { said: 'Interested, wants a catalogue' },
    });
    assert.equal(done.body.data.visit.status, 'completed');
    assert.equal(await models.Dealer.countDocuments(), dealersBefore);
  });

  it('photos are private: short-lived links for the uploader and the manager, none for others', async () => {
    const visit = await models.Visit.findById(visitId).lean();
    const photoPath = `/visits/photos/${visit.checkIn.photo}`;
    const mine = await exec.api.get(photoPath);
    assert.equal(mine.status, 200);
    const { url, expiresAt } = mine.body.data.photo;
    assert.match(url, /^\/api\/v1\/files\?/);
    const minutesLeft = (new Date(expiresAt) - Date.now()) / 60_000;
    assert.ok(minutesLeft > 9 && minutesLeft <= 20, `link lasts ${minutesLeft} min`);

    // The link itself works without signing in (it's what an <img> loads)…
    const file = await request(server.app).get(url);
    assert.equal(file.status, 200);
    assert.equal(file.headers['content-type'], 'image/jpeg');
    assert.equal(file.body.length, fakeJpeg().length);
    // …but not once changed, or once it has expired.
    const tampered = url.replace(/signature=(.)/, (_, first) => `signature=${first === '0' ? '1' : '0'}`);
    assert.equal((await request(server.app).get(tampered)).status, 404);
    const otherKey = url.replace(/key=[^&]+/, 'key=..%2F..%2Fpackage.json');
    assert.equal((await request(server.app).get(otherKey)).status, 404);
    mock.timers.enable({ apis: ['Date'], now: Date.now() + 21 * 60_000 });
    try {
      assert.equal((await request(server.app).get(url)).status, 404);
    } finally {
      mock.timers.reset();
    }

    assert.equal((await manager.api.get(photoPath)).status, 200);
    assert.equal((await otherExec.api.get(photoPath)).status, 404);
  });
});

describe('Scheduling and the day after', () => {
  it('a manager adds a visit for an executive (who is told), and moves a plan visit', async () => {
    const shop = await addDealer({ name: 'Sched Shop', assignedTo: [String(exec.user._id)], ...SHOP });
    const tomorrow = helpers.addDays(helpers.istDay(), 1);
    const added = await manager.api.post('/visits', {
      dealerId: shop.id,
      assignedTo: String(exec.user._id),
      plannedDate: tomorrow,
      purpose: 'order',
      note: 'Collect the December order',
    });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.ok(await models.Notification.findOne({ user: exec.user._id, type: 'visit_scheduled' }));
    const mail = await waitFor(() =>
      server.outbox.find(
        (item) =>
          item.type === 'notice' && item.to === exec.user.email && /added a visit for you/.test(item.heading),
      ),
    );
    assert.match(mail.lines[0], /^Sched Shop · /);
    assert.equal(mail.buttonLabel, 'Open My day');

    const duplicate = await manager.api.post('/visits', {
      dealerId: shop.id,
      assignedTo: String(exec.user._id),
      plannedDate: tomorrow,
    });
    assert.equal(duplicate.body.code, 'VISIT_EXISTS');

    // Managers can't plan for people outside their teams.
    const outside = await manager.api.post('/visits', {
      dealerId: shop.id,
      assignedTo: String(otherExec.user._id),
    });
    assert.equal(outside.body.code, 'ASSIGNEE_OUT_OF_SCOPE');

    // Move a beat-plan visit: the original is kept as cancelled, so the plan doesn't recreate it.
    const planVisit = await models.Visit.findOne({
      assignedTo: exec.user._id,
      source: 'plan',
      status: 'planned',
    }).lean();
    if (planVisit) {
      const later = helpers.addDays(planVisit.plannedDate, 1);
      const moved = await exec.api.post(`/visits/${planVisit._id}/reschedule`, { plannedDate: later });
      assert.equal(moved.status, 200, JSON.stringify(moved.body));
      assert.equal(moved.body.data.visit.plannedDate, later);
      assert.equal((await models.Visit.findById(planVisit._id).lean()).status, 'cancelled');
      const { generatePlanVisits } = await import('#modules/visit/visit-jobs.js');
      await generatePlanVisits({ userId: exec.user._id, fromDay: planVisit.plannedDate, days: 1 });
      assert.equal(
        await models.Visit.countDocuments({
          plan: planVisit.plan,
          dealer: planVisit.dealer,
          plannedDate: planVisit.plannedDate,
        }),
        1,
      );
    }
  });

  it('after midnight: planned visits become missed, open ones and open days are closed', async () => {
    const { closePastDays } = await import('#modules/visit/visit-jobs.js');
    const shop = await models.Dealer.findOne({ name: 'Sched Shop' }).lean();
    const yesterday = helpers.addDays(helpers.istDay(), -1);
    const missed = await models.Visit.create({
      assignedTo: exec.user._id,
      dealer: shop._id,
      plannedDate: yesterday,
    });
    const open = await models.Visit.create({
      assignedTo: exec.user._id,
      dealer: shop._id,
      plannedDate: yesterday,
      status: 'in_progress',
      checkIn: { at: new Date(Date.now() - 26 * 3600_000) },
    });
    await models.WorkDay.create({
      user: exec.user._id,
      day: yesterday,
      start: { at: new Date(Date.now() - 30 * 3600_000) },
    });

    const result = await closePastDays();
    assert.ok(result.missed >= 1);
    assert.equal((await models.Visit.findById(missed._id).lean()).status, 'missed');
    const closed = await models.Visit.findById(open._id).lean();
    assert.equal(closed.status, 'completed');
    assert.equal(closed.checkOut.auto, true);
    const day = await models.WorkDay.findOne({ user: exec.user._id, day: yesterday }).lean();
    assert.equal(day.end.auto, true);
  });

  it('lists visits with totals, and shows the team map to the manager only', async () => {
    const today = helpers.istDay();
    const list = await manager.api.get(
      `/visits?from=${helpers.addDays(today, -1)}&to=${helpers.addDays(today, 7)}`,
    );
    assert.equal(list.status, 200);
    assert.ok(list.body.data.summary.completed >= 2);
    assert.ok(list.body.data.summary.far >= 1);
    assert.ok(list.body.data.visits.every((visit) => visit.assignedTo.name === 'Ravi Field'));

    const far = await manager.api.get(`/visits?from=${today}&flag=far`);
    assert.ok(far.body.data.visits.length >= 1 && far.body.data.visits.every((visit) => visit.checkIn.far));

    const map = await manager.api.get('/visits/team-map');
    assert.equal(map.status, 200);
    assert.deepEqual(
      map.body.data.people.map((person) => person.name),
      ['Ravi Field'],
    );
    assert.ok(map.body.data.people[0].trail.length >= 2);
    assert.equal((await exec.api.get('/visits/team-map')).status, 200); // visit.view: sees only themselves
    const seller = await server.signedIn({ role: 'sales-exec' });
    assert.equal((await seller.api.get('/visits/team-map')).status, 403);
  });
});
