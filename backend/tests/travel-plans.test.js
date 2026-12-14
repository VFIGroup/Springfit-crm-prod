import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer, waitFor } from './helpers.js';

let server;
let region;
let team;
let otherTeam;
let manager; // visit.manage + visit.view, team scope
let exec; // Field Sales Executive in `team`
let otherExec; // in `otherTeam`, outside the manager's scope
let parse;
let helpers;
let models;
const dealers = {};

const dmy = (day) => day.split('-').reverse().join('.'); // "2026-12-15" -> "15.12.2026"

async function addDealer(body) {
  const res = await manager.api.post('/dealers', body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.dealer;
}

const HEADER = [
  'S.NO. ',
  'EMPLOYEE NAME',
  ' BASE LOCATION',
  'STATE',
  'VISIT MONTH',
  'VISIT DATE',
  'VISIT CITY',
  'NAME OF STORE 1',
  'NEW/ROUTINE VISIT',
  'NAME OF STORE 2',
  'NEW/ROUTINE VISIT',
  'NAME OF STORE 3',
  'NEW/ROUTINE VISIT',
  'NAME OF STORE 4',
  'NEW/ROUTINE VISIT',
  'NAME OF STORE 5',
  'NEW/ROUTINE VISIT',
  'TOTAL STORE VISIT',
];

/** A month plan in the managers' format, with days relative to today. */
function planRows(today, who = 'RAVI  FIELD') {
  const on = (offset) => dmy(helpers.addDays(today, offset));
  const row = (number, name, offset, city, ...stops) => {
    const cells = [String(number), name, 'DELHI', 'DELHI ', 'MONTH', on(offset), city];
    for (let index = 0; index < 5; index += 1) cells.push(stops[index * 2] ?? '', stops[index * 2 + 1] ?? '');
    cells.push(String(stops.length / 2));
    return cells;
  };
  return [
    ['TOUR  PLAN  FOR  THE  MONTH'],
    HEADER,
    row(1, who, -1, 'DELHI', 'SHARMA FURNITURE', 'ROUTINE'),
    // Blank name: merged cell, the name above applies.
    row(
      2,
      '',
      1,
      'NEW DELHI ',
      'SHARMA FURNITUR ',
      'ROUTINE',
      'GUPTA SLEEP HOUSE [DISTRIBUTOR PLACE ]',
      'NEW ',
      'NEW DEALER SEARCH ',
      'NEW',
    ),
    [...row(3, who, 2, 'SUNDAY ').slice(0, 7)],
    row(
      4,
      who,
      3,
      'DELHI',
      'GUPTA SLEEP HOUSES',
      'ROUTINE',
      'SHARMA FURNITURE',
      'ROUTINE',
      'SHARMA FURNITURE',
      'ROUTINE',
      'KAPOOR DECOR',
      'ROUTINE',
      'OLD SHOP TRADERS',
      'ROUTINE',
    ),
    row(5, who, 4, 'DELHI', 'MEHTA MATTRESS', 'ROUTINE'),
    row(6, who, 120, 'DELHI', 'SHARMA FURNITURE', 'ROUTINE'),
    ['', 'TOTAL', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '12'],
  ];
}

before(async () => {
  server = await startTestServer();
  parse = await import('#modules/visit/travel-plan.parse.js');
  helpers = await import('#modules/visit/visit.helpers.js');
  const visitModels = await import('#modules/visit/visit.model.js');
  const { Dealer } = await import('#modules/visit/dealer.model.js');
  const { TravelPlan } = await import('#modules/visit/travel-plan.model.js');
  const { Notification } = await import('#modules/notification/notification.model.js');
  models = { ...visitModels, Dealer, TravelPlan, Notification };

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
  await server.createUser({ role: 'field-exec', team, name: 'Ravi Kumar' });
  otherExec = await server.signedIn({ role: 'field-exec', team: otherTeam, name: 'Sunil Field' });

  const mine = { assignedTo: [String(exec.user._id)] };
  dealers.sharma = await addDealer({ name: 'Sharma Furniture', city: 'Delhi', ...mine });
  dealers.saket = await addDealer({ name: 'Kapoor Decor', area: 'Saket', city: 'Delhi', ...mine });
  dealers.rohini = await addDealer({ name: 'Kapoor Decor', area: 'Rohini', city: 'Delhi', ...mine });
  dealers.mehta = await addDealer({ name: 'Mehta Mattress', city: 'Noida', ...mine });
  dealers.old = await addDealer({ name: 'Old Shop Traders', city: 'Delhi', status: 'inactive', ...mine });
  dealers.hidden = await models.Dealer.create({
    code: 'X-1',
    name: 'Hidden Store',
    city: 'Delhi',
    team: otherTeam._id,
  });
});

after(async () => {
  await server?.stop();
});

describe('Travel plans: reading sheets', () => {
  it('reads dates the way managers type them', () => {
    const context = { month: 12, year: 2026, today: '2026-12-14' };
    const cases = {
      '01.12.2026': '2026-12-01',
      '1/12/26': '2026-12-01',
      '2026-12-01': '2026-12-01',
      '1 Dec 2026': '2026-12-01',
      'Dec 1': '2026-12-01',
      '1st Dec': '2026-12-01',
      'Tue 01-12-2026': '2026-12-01',
      46357: '2026-12-01', // an Excel date cell
      5: '2026-12-05', // just the day; month and year from the sheet
      '31.02.2026': null,
      SUNDAY: null,
      '': null,
    };
    for (const [input, expected] of Object.entries(cases)) {
      assert.equal(parse.parseDay(input, context), expected, input);
    }
    // No year anywhere: the nearest one to today.
    assert.equal(parse.parseDay('2 Jan', { today: '2026-12-14' }), '2027-01-02');
  });

  it('finds the columns by their headings', () => {
    const columns = parse.findColumns([['TOUR PLAN'], HEADER]);
    assert.equal(columns.index, 1);
    assert.equal(columns.employee, 1);
    assert.equal(columns.date, 5);
    assert.equal(columns.city, 6); // not BASE LOCATION
    assert.deepEqual(columns.stores[0], { name: 7, flag: 8 });
    assert.equal(columns.stores.length, 5); // TOTAL STORE VISIT is not a store column
    assert.equal(parse.findColumns([['Name', 'Phone']]), null);
  });

  it('splits notes off shop names and spots entries that are not shops', () => {
    assert.deepEqual(parse.splitShopName('A K TRADERS [DISTRUBUTOR PLACE ]'), {
      name: 'A K TRADERS',
      note: 'Distrubutor place',
    });
    for (const text of ['NEW DEALER SEARCH', 'MONTH END CLOSING', 'NEW', 'Sunday', 'n/a']) {
      assert.equal(parse.isNotAShop(text), true, text);
    }
    assert.equal(parse.isNotAShop('NEW CLASSIC FURNITURE'), false);
    assert.equal(parse.purposeOf('NEW '), 'new_shop');
    assert.equal(parse.purposeOf('NEW DEALER SEARCH'), 'new_shop');
    assert.equal(parse.purposeOf('ROUTINE'), 'routine');
  });

  it('matches shop names despite typos, plurals, areas and old city names', () => {
    const list = [
      { code: 'D-0001', name: 'Velvet walls Hosur road', city: 'Bengaluru' },
      { code: 'D-0002', name: 'Velvet walls Koramangala', city: 'Bengaluru' },
      { code: 'D-0003', name: 'Bansal furniture rajajinagar', city: 'Bengaluru' },
      { code: 'D-0004', name: 'Z9 INTERIOR', city: 'Bengaluru' },
      { code: 'D-0005', name: 'Cedar home', city: 'Bengaluru' },
      { code: 'D-0006', name: 'The bedding store', area: 'Begur', city: 'Bengaluru' },
      { code: 'D-0007', name: 'The Bedding Store', area: 'Jayanagar', city: 'Bengaluru' },
      { code: 'D-0008', name: 'Comfort', city: 'Indore' },
      { code: 'D-0009', name: 'Anand furnishing', area: 'Byadarahalli', city: 'Bengaluru' },
    ].map(parse.prepareDealer);
    const match = (name, city = 'BANGALORE ') => parse.matchShop(name, city, list);

    assert.equal(match('BANSAL FURNITURE').dealer?.code, 'D-0003');
    assert.equal(match('Z9 INTERIO').dealer?.code, 'D-0004');
    assert.equal(match('CEDAR HOMES').dealer?.code, 'D-0005');
    assert.equal(match('ANAND FURNISGINGS').dealer?.code, 'D-0009');
    assert.equal(match('D-0005').dealer?.code, 'D-0005'); // a code typed as the name
    // Two branches, and two shops with the same name: a person picks.
    const velvet = match('VELVIT WALLS BSK');
    assert.equal(velvet.kind, 'choose');
    assert.ok(velvet.candidates.some((candidate) => candidate.dealer.code === 'D-0001'));
    const store = match('THE BEDDING STORE');
    assert.equal(store.kind, 'choose');
    assert.deepEqual(
      store.candidates
        .slice(0, 2)
        .map((candidate) => candidate.dealer.code)
        .sort(),
      ['D-0006', 'D-0007'],
    );
    // Only common words in common, or a similar shop in another city: a new shop.
    assert.equal(match('RAHUL FURNITURE').kind, 'new');
    assert.equal(match('COMFORT CONCEPTS').kind, 'new');
    assert.equal(match('BANSAL FURNITURE', 'MYSORE').kind, 'new');
    // The same name is that shop even when a longer name contains it ("Cedar home" in both).
    const branches = [
      ...list,
      parse.prepareDealer({ code: 'D-0010', name: 'Cedar home studio', city: 'Bengaluru' }),
    ];
    assert.equal(parse.matchShop('CEDAR HOME', 'BANGALORE', branches).dealer?.code, 'D-0005');
  });

  it('matches the executive from the name in the sheet', () => {
    const people = [{ name: 'Arun KM' }, { name: 'Arun Prakash' }, { name: 'Ravi Field' }];
    assert.equal(parse.matchPerson('ARUN K M', people).person?.name, 'Arun KM');
    assert.equal(parse.matchPerson('  RAVI  FIELD', people).person?.name, 'Ravi Field');
    const unsure = parse.matchPerson('ARUN', people);
    assert.equal(unsure.person, null);
    assert.deepEqual(unsure.guesses.map((person) => person.name).sort(), ['Arun KM', 'Arun Prakash']);
    assert.equal(parse.matchPerson('Nobody Here', people).person, null);
  });
});

describe('Travel plans: check, schedule, withdraw', () => {
  let today;
  let check;
  let files;

  before(() => {
    today = helpers.istDay();
    files = [
      {
        name: 'TRAVEL PLAN DECEMBER.xlsx',
        sheets: [
          { name: 'ravi field', rows: planRows(today) },
          { name: 'Notes', rows: [['Please follow the plan'], ['Thanks']] },
        ],
      },
    ];
  });

  it('only visit managers can upload travel plans', async () => {
    const res = await exec.api.post('/visits/travel-plans/check', { files });
    assert.equal(res.status, 403);
  });

  it('checks a plan: the executive, each day and each shop, without saving anything', async () => {
    const res = await manager.api.post('/visits/travel-plans/check', { files });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    check = res.body.data;
    assert.equal(check.today, today);
    assert.equal(check.problems.length, 1); // the "Notes" sheet has no plan in it
    assert.equal(check.plans.length, 1);
    const [plan] = check.plans;
    assert.equal(plan.person.name, 'Ravi Field');
    assert.equal(plan.days.length, 6);

    const [past, first, sunday, busy, other, far] = plan.days;
    assert.equal(past.when, 'past');
    assert.equal(first.when, null);
    assert.equal(sunday.off, 'SUNDAY');
    assert.equal(far.when, 'too_far');
    assert.equal(other.when, null);
    assert.deepEqual(
      first.stops.map((stop) => stop.skip),
      [null, null, 'not_a_shop'],
    );
    assert.equal(first.stops[1].note, 'Distributor place');
    assert.equal(first.stops[1].purpose, 'new_shop');
    assert.deepEqual(
      busy.stops.map((stop) => stop.skip),
      [null, null, 'repeat', null, null],
    );

    const shop = (name) => check.shops.find((item) => item.name === name);
    assert.equal(shop('SHARMA FURNITUR').kind, 'matched');
    assert.equal(shop('SHARMA FURNITUR').dealer.id, dealers.sharma.id);
    assert.equal(shop('SHARMA FURNITURE').dealer.id, dealers.sharma.id);
    assert.equal(shop('GUPTA SLEEP HOUSE').kind, 'new');
    assert.equal(shop('GUPTA SLEEP HOUSE').city, 'Delhi'); // "NEW DELHI" -> the CRM's spelling
    assert.deepEqual(shop('GUPTA SLEEP HOUSE').aliases, ['GUPTA SLEEP HOUSES']);
    assert.equal(shop('GUPTA SLEEP HOUSE').visits, 2);
    assert.equal(busy.stops[0].shop, shop('GUPTA SLEEP HOUSE').key); // the other spelling, same shop
    assert.equal(shop('KAPOOR DECOR').kind, 'choose');
    assert.equal(shop('MEHTA MATTRESS').kind, 'choose'); // same name, but in Noida
    assert.equal(shop('MEHTA MATTRESS').candidates[0].sameCity, false);
    assert.equal(shop('OLD SHOP TRADERS').dealer.status, 'inactive');
    assert.equal(
      check.shops.some((item) => item.name === 'Hidden Store'),
      false,
    );
    assert.equal(await models.Visit.countDocuments(), 0);
  });

  it('asks for the executive when the name in the sheet is unclear, and takes the one picked', async () => {
    const unclear = [{ name: 'plan.xlsx', sheets: [{ name: 'Sheet1', rows: planRows(today, 'RAVI') }] }];
    const res = await manager.api.post('/visits/travel-plans/check', { files: unclear });
    const [plan] = res.body.data.plans;
    assert.equal(plan.person, null);
    assert.deepEqual(plan.guesses.map((person) => person.name).sort(), ['Ravi Field', 'Ravi Kumar']);

    const picked = await manager.api.post('/visits/travel-plans/check', {
      files: unclear,
      people: { [plan.key]: String(exec.user._id) },
    });
    assert.equal(picked.body.data.plans[0].person.name, 'Ravi Field');

    // Someone outside the manager's teams is never matched.
    const outside = [{ name: 'p.xlsx', sheets: [{ name: 'x', rows: planRows(today, 'SUNIL FIELD') }] }];
    const res2 = await manager.api.post('/visits/travel-plans/check', { files: outside });
    assert.equal(res2.body.data.plans[0].person, null);
  });

  /** What the page sends: every visit that isn't skipped, with the shops decided. */
  function scheduleBody({ includePast = true } = {}) {
    const [plan] = check.plans;
    const byName = (name) => check.shops.find((item) => item.name === name);
    const shops = {};
    for (const item of check.shops) {
      if (item.kind === 'matched') shops[item.key] = { dealerId: item.dealer.id };
      if (item.kind === 'new')
        shops[item.key] = { store: { name: item.name, city: item.city, state: item.state } };
    }
    shops[byName('KAPOOR DECOR').key] = { dealerId: dealers.saket.id };
    const visits = [];
    for (const day of plan.days) {
      if (day.off || day.when === 'bad_date') continue;
      if (!includePast && day.when) continue;
      day.stops.forEach((stop, order) => {
        if (stop.skip || !shops[stop.shop]) return; // MEHTA MATTRESS: left out
        const name = shops[stop.shop].store ? stop.name : undefined; // a store keeps its name as written
        visits.push({ date: day.date, shop: stop.shop, name, purpose: stop.purpose, note: stop.note, order });
      });
    }
    return {
      plans: [{ assignedTo: plan.person.id, fileName: plan.fileName, sheet: plan.sheet, visits }],
      shops,
    };
  }

  it('says which shop is missing a decision', async () => {
    const body = scheduleBody();
    delete body.shops[check.shops.find((item) => item.name === 'KAPOOR DECOR').key];
    const res = await manager.api.post('/visits/travel-plans', body);
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'SHOP_NOT_CHOSEN');
  });

  it('refuses people and shops outside the manager’s teams', async () => {
    const outsider = scheduleBody();
    outsider.plans[0].assignedTo = String(otherExec.user._id);
    const res = await manager.api.post('/visits/travel-plans', outsider);
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'ASSIGNEE_OUT_OF_SCOPE');

    const hidden = scheduleBody();
    hidden.shops[check.shops.find((item) => item.name === 'KAPOOR DECOR').key] = {
      dealerId: String(dealers.hidden._id),
    };
    const res2 = await manager.api.post('/visits/travel-plans', hidden);
    assert.equal(res2.status, 404);
    assert.equal(await models.Visit.countDocuments(), 0);
    assert.equal(await models.Dealer.countDocuments({ name: 'GUPTA SLEEP HOUSE' }), 0);
  });

  it('schedules the visits, visits new stores as written (no dealer added) and tells the executive', async () => {
    const res = await manager.api.post('/visits/travel-plans', scheduleBody());
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const result = res.body.data;
    // Tomorrow: Sharma + Gupta. Day 3: Gupta, Sharma, Kapoor (Old Shop is inactive).
    assert.equal(result.created, 5);
    assert.equal(result.newStores, 1);
    const [entry] = result.plans;
    assert.deepEqual(entry.skipped, { past: 1, tooFar: 1, duplicate: 0, inactive: 1 });
    assert.equal(entry.from, helpers.addDays(today, 1));
    assert.equal(entry.to, helpers.addDays(today, 3));

    assert.equal(await models.Dealer.countDocuments({ name: /GUPTA/i }), 0);

    const visits = await models.Visit.find({ travelPlan: entry.id })
      .sort({ plannedDate: 1, order: 1 })
      .lean();
    assert.equal(visits.length, 5);
    assert.ok(visits.every((visit) => visit.source === 'travel_plan' && visit.status === 'planned'));
    assert.ok(visits.every((visit) => String(visit.assignedTo) === String(exec.user._id)));
    const stores = visits.filter((visit) => !visit.dealer);
    // Each visit keeps the name as written that day; both spellings are one store.
    assert.deepEqual(
      stores.map((visit) => visit.store.name),
      ['GUPTA SLEEP HOUSE', 'GUPTA SLEEP HOUSES'],
    );
    assert.ok(stores.every((visit) => visit.store.key === 'GUPTA SLEEP HOUSE|DELHI'));
    assert.equal(stores[0].store.city, 'Delhi');
    assert.equal(stores[0].store.state, 'Delhi');
    assert.equal(stores[0].purpose, 'new_shop');
    assert.equal(stores[0].note, 'Distributor place');
    assert.equal(stores[0].order, 501);

    const record = await models.TravelPlan.findById(entry.id).lean();
    assert.equal(record.visitCount, 5);
    assert.equal(record.newStoreCount, 1);
    assert.equal(record.skippedCount, 3);
    assert.equal(record.fileName, 'TRAVEL PLAN DECEMBER.xlsx');

    const note = await models.Notification.findOne({ user: exec.user._id, type: 'visit_scheduled' }).lean();
    assert.match(note.title, /Meera Manager scheduled 5 visits for you/);
    assert.equal(note.data.email, undefined); // the list goes in the email, not the database

    // The executive also gets the schedule by email, day by day in route order.
    const mail = await waitFor(() =>
      server.outbox.find((item) => item.type === 'visit-schedule' && item.to === exec.user.email),
    );
    assert.match(mail.heading, /Meera Manager scheduled 5 visits for you/);
    assert.match(mail.link, /\/field$/);
    assert.equal(mail.days.length, 2);
    assert.deepEqual(
      mail.days.map((day) => day.visits.map((visit) => visit.name)),
      [
        ['Sharma Furniture', 'GUPTA SLEEP HOUSE'],
        ['GUPTA SLEEP HOUSES', 'Sharma Furniture', 'Kapoor Decor'],
      ],
    );
    const [sharma, gupta] = mail.days[0].visits;
    assert.equal(gupta.tag, 'New store');
    assert.equal(gupta.place, 'Delhi');
    assert.equal(gupta.purpose, ''); // the tag says it already
    assert.equal(sharma.tag, '');
    assert.equal(sharma.purpose, 'Routine visit');
    assert.equal(mail.days[1].visits[2].place, 'Saket, Delhi');
    assert.equal(
      server.outbox.some((item) => item.to === manager.user.email),
      false,
    );

    // The executive sees them in their day list.
    const day = await exec.api.get(`/visits?from=${helpers.addDays(today, 3)}`);
    assert.equal(day.body.data.visits.length, 3);
    const store = day.body.data.visits.find((visit) => visit.dealer.newStore);
    assert.equal(store.dealer.name, 'GUPTA SLEEP HOUSES');
    assert.equal(store.dealer.id, null);
    assert.equal(store.dealer.city, 'Delhi');
  });

  it('does not add the same visits twice when a plan is uploaded again', async () => {
    const again = await manager.api.post('/visits/travel-plans/check', { files });
    const shop = again.body.data.shops.find((item) => item.name === 'GUPTA SLEEP HOUSE');
    assert.equal(shop.kind, 'new'); // still not a dealer
    assert.ok(
      again.body.data.plans[0].booked.includes(`store:GUPTA SLEEP HOUSE|DELHI|${helpers.addDays(today, 1)}`),
    );
    // The pick made for "KAPOOR DECOR" (two shops have that name) is remembered.
    const kapoor = again.body.data.shops.find((item) => item.name === 'KAPOOR DECOR');
    assert.equal(kapoor.kind, 'matched');
    assert.equal(kapoor.dealer.id, dealers.saket.id);
    const saket = await models.Dealer.findById(dealers.saket.id).lean();
    assert.deepEqual(saket.aliases, ['KAPOOR DECOR|DELHI']);
    assert.ok(again.body.data.plans[0].booked.length >= 5);

    const res = await manager.api.post('/visits/travel-plans', scheduleBody({ includePast: false }));
    assert.equal(res.status, 201);
    assert.equal(res.body.data.created, 0);
    assert.equal(res.body.data.newStores, 0);
    assert.equal(res.body.data.plans[0].skipped.duplicate, 5);
    assert.equal(res.body.data.plans[0].id, null); // nothing new, so no upload record
    assert.equal(await models.Dealer.countDocuments({ name: /GUPTA/i }), 0);
    assert.equal(await models.TravelPlan.countDocuments(), 1);
  });

  it('lists uploads and withdraws one, keeping visits already done', async () => {
    const list = await manager.api.get('/visits/travel-plans');
    assert.equal(list.status, 200);
    const [upload] = list.body.data.travelPlans;
    assert.equal(upload.person.name, 'Ravi Field');
    assert.equal(upload.visits.planned, 5);
    assert.equal(upload.createdBy.name, 'Meera Manager');

    const done = await models.Visit.findOneAndUpdate(
      { travelPlan: upload.id },
      { $set: { status: 'completed' } },
      { returnDocument: 'after' },
    );
    const res = await manager.api.post(`/visits/travel-plans/${upload.id}/withdraw`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.travelPlan.status, 'withdrawn');
    assert.equal(res.body.data.travelPlan.withdrawnVisits, 4);
    assert.equal(res.body.data.travelPlan.visits.cancelled, 4);
    assert.equal(res.body.data.travelPlan.visits.completed, 1);
    assert.equal((await models.Visit.findById(done._id)).status, 'completed');
    const cancelled = await models.Visit.findOne({ travelPlan: upload.id, status: 'cancelled' }).lean();
    assert.equal(cancelled.cancelledReason, 'Travel plan withdrawn');

    const note = await models.Notification.findOne({ user: exec.user._id, type: 'visit_cancelled' }).lean();
    assert.match(note.title, /withdrew your travel plan/);
    const mail = await waitFor(() =>
      server.outbox.find(
        (item) => item.type === 'notice' && item.to === exec.user.email && /withdrew/.test(item.heading),
      ),
    );
    assert.deepEqual(mail.lines, ['4 planned visits cancelled']);

    const twice = await manager.api.post(`/visits/travel-plans/${upload.id}/withdraw`);
    assert.equal(twice.status, 409);
  });

  it('keeps other teams’ uploads out of sight', async () => {
    const record = await models.TravelPlan.create({ assignedTo: otherExec.user._id, team: otherTeam._id });
    const list = await manager.api.get('/visits/travel-plans');
    assert.equal(
      list.body.data.travelPlans.some((item) => item.id === String(record._id)),
      false,
    );
    const res = await manager.api.post(`/visits/travel-plans/${record._id}/withdraw`);
    assert.equal(res.status, 404);
  });

  it('moves a new store visit, but not onto a day that already has that store', async () => {
    const store = { name: 'Lotus Furniture', city: 'Delhi', key: 'LOTUS FURNITURE|DELHI' };
    const base = { assignedTo: exec.user._id, team: team._id, source: 'travel_plan', store };
    const [first] = await models.Visit.create([
      { ...base, plannedDate: helpers.addDays(today, 1) },
      { ...base, plannedDate: helpers.addDays(today, 2) },
    ]);
    const clash = await manager.api.post(`/visits/${first._id}/reschedule`, {
      plannedDate: helpers.addDays(today, 2),
    });
    assert.equal(clash.body.code, 'VISIT_EXISTS');
    const moved = await manager.api.post(`/visits/${first._id}/reschedule`, {
      plannedDate: helpers.addDays(today, 5),
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.data.visit.plannedDate, helpers.addDays(today, 5));
    assert.equal(moved.body.data.visit.dealer.name, 'Lotus Furniture');
    // Moved by the manager: the executive is told, in the app and by email.
    const mail = await waitFor(() =>
      server.outbox.find(
        (item) =>
          item.type === 'notice' && item.to === exec.user.email && /moved your visit/.test(item.heading),
      ),
    );
    assert.equal(mail.heading, 'Meera Manager moved your visit to Lotus Furniture');

    // An unclear name the manager said isn't a dealer is not asked about again.
    const checked = await manager.api.post('/visits/travel-plans/check', { files });
    const mehta = checked.body.data.shops.find((item) => item.name === 'MEHTA MATTRESS');
    assert.equal(mehta.kind, 'choose'); // a Mehta Mattress dealer exists, but in Noida
    const date = checked.body.data.plans[0].days.find((day) => day.stops[0]?.shop === mehta.key).date;
    const res = await manager.api.post('/visits/travel-plans', {
      plans: [
        {
          assignedTo: String(exec.user._id),
          visits: [{ date, shop: mehta.key, name: 'MEHTA MATTRESS' }],
        },
      ],
      shops: { [mehta.key]: { store: { name: 'MEHTA MATTRESS', city: 'Delhi', state: 'Delhi' } } },
    });
    assert.equal(res.body.data.created, 1);
    const again = await manager.api.post('/visits/travel-plans/check', { files });
    assert.equal(again.body.data.shops.find((item) => item.name === 'MEHTA MATTRESS').kind, 'new');

    // A visit always needs a shop: a dealer or a store's name.
    await assert.rejects(
      models.Visit.create({ assignedTo: exec.user._id, plannedDate: today }),
      /needs a shop/,
    );
  });
});
