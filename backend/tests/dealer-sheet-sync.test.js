import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let sync;
let Dealer;

const row = (extra = {}) => ({
  code: '',
  name: '',
  googleName: '',
  category: '',
  address: '',
  city: '',
  state: '',
  pincode: '',
  phone: '',
  colour: 'plain',
  ...extra,
});

const crm = (extra = {}) => ({
  _id: extra.code,
  code: 'D-0001',
  name: 'Sharma Furniture',
  type: 'partner',
  status: 'active',
  brands: ['springfit'],
  city: 'Delhi',
  state: '',
  pincode: '',
  address: '',
  area: '',
  phone: null,
  storeKind: '',
  sheetCodes: [],
  ...extra,
});

before(async () => {
  server = await startTestServer();
  sync = await import('#modules/visit/dealer-sheet-sync.js');
  ({ Dealer } = await import('#modules/visit/dealer.model.js'));
});

after(async () => {
  await server?.stop();
});

describe('Reading a sheet row', () => {
  it('takes the city from the Google name for Serta, where the city column holds streets', () => {
    const record = sync.cleanSheetRow(
      'serta',
      row({
        name: 'Demo Mattress House',
        googleName: 'Serta Mattress Store | Mookambika Nagar, Bengaluru',
        city: 'Bangalore',
        pincode: '560085.0',
        state: 'KARNATAKA',
      }),
    );
    assert.equal(record.city, 'Bengaluru');
    assert.equal(record.area, 'Mookambika Nagar');
    assert.equal(record.pincode, '560085');
    assert.equal(record.state, 'Karnataka');
  });

  it('splits "Area, City" in the locality column for other brands', () => {
    const record = sync.cleanSheetRow('springfit', row({ name: 'Demo Decor', city: 'Pandri, Raipur' }));
    assert.equal(record.city, 'Raipur');
    assert.equal(record.area, 'Pandri');
  });

  it('gets the shop name out of a Simmons Google name', () => {
    const record = sync.cleanSheetRow(
      'simmons',
      row({ googleName: 'Simmons Beautyrest Mattress Store - Demo Furnishings', city: 'Pune' }),
    );
    assert.equal(record.name, 'Demo Furnishings');
  });

  it('reads colours and categories: red inactive, green or Exclusive exclusive, kinds kept', () => {
    assert.equal(sync.cleanSheetRow('serta', row({ name: 'A', colour: 'red' })).inactive, true);
    assert.equal(sync.cleanSheetRow('serta', row({ name: 'A', colour: 'green' })).exclusive, true);
    assert.equal(sync.cleanSheetRow('serta', row({ name: 'A', category: 'Exclusive' })).exclusive, true);
    const lounge = sync.cleanSheetRow('springfit', row({ name: 'A', category: 'lounge' }));
    assert.equal(lounge.kind, 'Lounge');
    assert.equal(lounge.exclusive, false);
    assert.equal(sync.cleanSheetRow('serta', row({ name: 'A', category: 'Exclusive' })).kind, '');
  });

  it('skips offices and rows without a name, and drops a bad pincode or phone', () => {
    assert.ok(sync.cleanSheetRow('serta', row({ name: 'Head Office' })).skip);
    assert.ok(sync.cleanSheetRow('serta', row({})).skip);
    const record = sync.cleanSheetRow('serta', row({ name: 'A', pincode: '1234', phone: '12' }));
    assert.equal(record.pincode, '');
    assert.equal(record.phone, null);
  });
});

describe('Planning', () => {
  it('updates a shop it finds by name and city: the sheet wins on address, pincode and phone', () => {
    const plan = sync.planSheetSync(
      'serta',
      [
        row({
          name: 'Sharma Furniture',
          city: 'Delhi',
          address: '12 Demo Road',
          pincode: '110001',
          phone: '9876500001',
          state: 'Delhi',
        }),
      ],
      [crm({ area: 'Saket' })],
    );
    const [item] = plan.items;
    assert.equal(item.action, 'update');
    const fields = item.changes.map((change) => change.field).sort();
    assert.deepEqual(fields, ['address', 'brands', 'phone', 'pincode', 'state']);
    assert.deepEqual(item.changes.find((change) => change.field === 'brands').to, ['springfit', 'serta']);
    assert.equal(plan.summary.pincodesAdded, 1);
    assert.equal(plan.summary.brandAdded, 1);
  });

  it('keeps the CRM area and treats Bangalore and Bengaluru as the same city', () => {
    const plan = sync.planSheetSync(
      'springfit',
      [row({ name: 'Nair Beds', city: 'Koramangala, Bangalore' })],
      [crm({ code: 'D-0002', name: 'Nair Beds', city: 'Bengaluru', area: 'Jayanagar' })],
    );
    const [item] = plan.items;
    assert.equal(item.action, 'unchanged');
  });

  it('adds a shop that is not in the CRM, inactive when red, exclusive when green', () => {
    const plan = sync.planSheetSync(
      'serta',
      [
        row({ name: 'Brand New Mattress Hub', city: 'Surat', colour: 'red' }),
        row({ name: 'Another Fresh Showroom', city: 'Rajkot', colour: 'green' }),
      ],
      [crm()],
    );
    assert.deepEqual(
      plan.items.map((item) => item.action),
      ['create', 'create'],
    );
    assert.equal(plan.summary.createInactive, 1);
    assert.equal(plan.summary.createExclusive, 1);
  });

  it('marks a red row inactive, never deletes, and leaves an inactive shop inactive when the sheet is active', () => {
    const red = sync.planSheetSync(
      'serta',
      [row({ name: 'Sharma Furniture', city: 'Delhi', colour: 'red' })],
      [crm()],
    );
    assert.ok(red.items[0].changes.some((change) => change.field === 'status' && change.to === 'inactive'));
    const back = sync.planSheetSync(
      'serta',
      [row({ name: 'Sharma Furniture', city: 'Delhi' })],
      [crm({ status: 'inactive', brands: ['serta'] })],
    );
    assert.equal(back.items[0].action, 'unchanged');
    assert.match(back.items[0].note, /left inactive/);
  });

  it('never downgrades an exclusive partner', () => {
    const plan = sync.planSheetSync(
      'serta',
      [row({ name: 'Sharma Furniture', city: 'Delhi' })],
      [crm({ type: 'exclusive', brands: ['serta'] })],
    );
    assert.equal(plan.items[0].action, 'unchanged');
  });

  it('finds a shop again by the store code saved earlier, even if the name changed', () => {
    const plan = sync.planSheetSync(
      'serta',
      [row({ code: 'SERTA_9', name: 'Completely Different Name', city: 'Delhi' })],
      [crm({ brands: ['serta'], sheetCodes: [{ brand: 'serta', code: 'SERTA_9' }] })],
    );
    assert.equal(plan.items[0].action, 'unchanged');
    assert.equal(plan.items[0].dealerCode, 'D-0001');
  });

  it('asks a person when a shop only looks like one we have, and follows the answer', () => {
    const dealers = [crm({ name: 'Anupam Selection Centre', city: 'Patna' })];
    const rows = [row({ name: 'Anupam Selection - Boring Road', city: 'Patna' })];
    const asked = sync.planSheetSync('springfit', rows, dealers);
    assert.equal(asked.items[0].action, 'check');
    assert.equal(asked.items[0].candidates[0].code, 'D-0001');
    assert.equal(
      sync.planSheetSync('springfit', rows, dealers, { 2: 'D-0001' }).items[0].dealerCode,
      'D-0001',
    );
    assert.equal(sync.planSheetSync('springfit', rows, dealers, { 2: 'new' }).items[0].action, 'create');
    assert.equal(sync.planSheetSync('springfit', rows, dealers, { 2: 'skip' }).items[0].action, 'skip');
    assert.equal(sync.planSheetSync('springfit', rows, dealers, { 2: 'D-9999' }).items[0].action, 'check');
  });

  it('ignores a row repeated in the sheet, and does not use a phone shared by many rows', () => {
    const rows = [
      row({ code: 'S1', name: 'Twin Beds', city: 'Pune', pincode: '411001', phone: '9876500002' }),
      row({ code: 'S1', name: 'Twin Beds', city: 'Pune', pincode: '411001', phone: '9876500002' }),
      row({ code: 'S2', name: 'Other Beds One', city: 'Pune', phone: '9876500002' }),
      row({ code: 'S3', name: 'Other Beds Two', city: 'Pune', phone: '9876500002' }),
    ];
    const plan = sync.planSheetSync('serta', rows, []);
    assert.deepEqual(
      plan.items.map((item) => item.action),
      ['create', 'duplicate', 'create', 'create'],
    );
    assert.equal(plan.items[0].record.phone, null); // on 4 rows: the company's number
  });

  it('does not treat a store code that sits on many different shops as a match or a duplicate', () => {
    const rows = [
      row({ code: 'SIMMONS', name: 'Alpha Beds', city: 'Pune' }),
      row({ code: 'SIMMONS', name: 'Beta Beds', city: 'Surat' }),
      row({ code: 'SIMMONS', name: 'Gamma Beds', city: 'Goa' }),
    ];
    const plan = sync.planSheetSync('simmons', rows, []);
    assert.deepEqual(
      plan.items.map((item) => item.action),
      ['create', 'create', 'create'],
    );
    assert.equal(plan.items[0].record.code, '');
  });

  it('keeps a different CRM phone number (and says so), but fills a missing one', () => {
    const rows = [row({ name: 'Sharma Furniture', city: 'Delhi', phone: '9876500004' })];
    const kept = sync.planSheetSync('serta', rows, [crm({ phone: '+919876500009', brands: ['serta'] })]);
    assert.equal(kept.items[0].action, 'unchanged');
    assert.equal(kept.items[0].phoneDiffers, true);
    assert.equal(kept.summary.phoneDiffers, 1);
    const filled = sync.planSheetSync('serta', rows, [crm({ phone: null, brands: ['serta'] })]);
    assert.equal(filled.items[0].changes[0].field, 'phone');
  });

  it('takes the same distinctive name in another city as the same shop, but asks about a generic name', () => {
    const dealers = [
      crm({ code: 'D-0001', name: 'Zahi Homesaaz', city: 'Delhi', brands: ['serta'] }),
      crm({ _id: 'x', code: 'D-0002', name: 'Home Fashion', city: 'Varanasi', brands: ['serta'] }),
    ];
    const plan = sync.planSheetSync(
      'serta',
      [row({ name: 'Zahi Homesaaz', city: 'Okhla' }), row({ name: 'Home Fashion', city: 'Raipur' })],
      dealers,
    );
    assert.equal(plan.items[0].dealerCode, 'D-0001');
    assert.match(plan.items[0].note, /Matched by name only/);
    assert.equal(plan.items[1].action, 'check');
  });
});

describe('Settling the unclear rows by itself (resolveChecks)', () => {
  const dealers = [
    crm({ code: 'D-0001', name: 'Anupam Selection Centre', city: 'Patna', brands: ['serta'] }),
    crm({
      _id: 'x',
      code: 'D-0002',
      name: 'Home Fashion',
      city: 'Varanasi',
      state: 'Uttar Pradesh',
      brands: ['serta'],
    }),
  ];

  it('links a close name in the same city and adds anything else as a new shop', () => {
    const plan = sync.planSheetSync(
      'serta',
      [
        row({ name: 'Anupam Home Selection Patna', city: 'Patna' }),
        row({ name: 'Home Fashion', city: 'Raipur', state: 'Chhattisgarh' }),
      ],
      dealers,
      {},
      { resolveChecks: true },
    );
    assert.equal(plan.items[0].action === 'update' || plan.items[0].action === 'unchanged', true);
    assert.equal(plan.items[0].dealerCode, 'D-0001');
    assert.equal(plan.items[1].action, 'create');
    assert.match(plan.items[1].note, /no clear match/);
    assert.equal(plan.summary.check, 0);
  });

  it('adds a second row for the same dealer as new, not on top of the first', () => {
    const plan = sync.planSheetSync(
      'serta',
      [
        row({ name: 'Anupam Selection Centre', city: 'Patna', pincode: '800001' }),
        row({ name: 'Anupam Selection Centre Annex', city: 'Patna', pincode: '800002' }),
      ],
      dealers,
      {},
      { resolveChecks: true },
    );
    assert.equal(plan.items[0].dealerCode, 'D-0001');
    assert.notEqual(plan.items[1].dealerCode, 'D-0001');
    assert.equal(plan.summary.check, 0);
  });
});

describe('Linking a shop the sheet writes with another city (resolveChecks)', () => {
  it('links a same-name shop that no row claimed, but not a generic name, and not when two rows want it', () => {
    const dealers = [
      crm({ code: 'D-0001', name: 'Sai Marketing', city: 'Rajamahendravaram', brands: ['serta'] }),
      crm({ _id: 'b', code: 'D-0002', name: 'The Furnishing Store', city: 'Bengaluru', brands: ['serta'] }),
      crm({ _id: 'c', code: 'D-0003', name: 'Krishna Traders', city: 'Guntur', brands: ['serta'] }),
    ];
    const plan = sync.planSheetSync(
      'serta',
      [
        row({ name: 'Sai Marketing', city: 'Rajahmundry' }),
        row({ name: 'The Furnishing Store', city: 'Ludhiana' }),
        row({ name: 'Krishna Traders', city: 'Vijayawada', pincode: '520001' }),
        row({ name: 'Krishna Traders', city: 'Eluru', pincode: '534001' }),
      ],
      dealers,
      {},
      { resolveChecks: true },
    );
    assert.equal(plan.items[0].dealerCode, 'D-0001');
    assert.match(plan.items[0].note, /Linked by name/);
    assert.ok(plan.items[0].changes.some((change) => change.field === 'city' && change.to === 'Rajahmundry'));
    assert.equal(plan.items[1].action, 'create'); // nothing telling in "The Furnishing Store"
    assert.deepEqual([plan.items[2].action, plan.items[3].action], ['create', 'create']);
  });
});

describe('Saving', () => {
  it('writes nothing without apply; with apply it updates, adds, and keeps what staff added', async () => {
    const existing = await Dealer.create({
      code: 'D-0500',
      name: 'Gupta Mattress Centre',
      city: 'Lucknow',
      brands: ['springfit'],
      notes: 'Visit on Mondays',
      aliases: ['GUPTA|LUCKNOW'],
      location: { type: 'Point', coordinates: [80.95, 26.85] },
    });
    const rows = [
      row({
        code: 'SF1',
        name: 'Gupta Mattress Centre',
        city: 'Lucknow',
        pincode: '226001',
        phone: '9876500003',
        category: 'Lounge',
        colour: 'green',
      }),
      row({ code: 'SF2', name: 'Fresh Sleep Gallery', city: 'Kanpur', pincode: '208001', colour: 'red' }),
    ];

    const dry = await sync.syncSheet({ brand: 'serta', rows });
    assert.equal(dry.applied, false);
    assert.equal(await Dealer.countDocuments({ name: 'Fresh Sleep Gallery' }), 0);
    assert.equal((await Dealer.findById(existing._id).lean()).pincode, '');

    const done = await sync.syncSheet({ brand: 'serta', rows, apply: true });
    assert.equal(done.applied, true);
    assert.equal(done.summary.update, 1);
    assert.equal(done.summary.create, 1);

    const updated = await Dealer.findById(existing._id).lean();
    assert.equal(updated.pincode, '226001');
    assert.equal(updated.phone, '+919876500003');
    assert.equal(updated.type, 'exclusive');
    assert.equal(updated.storeKind, 'Lounge');
    assert.deepEqual(updated.brands, ['springfit', 'serta']);
    assert.deepEqual(updated.sheetCodes, [{ brand: 'serta', code: 'SF1' }]);
    assert.equal(updated.notes, 'Visit on Mondays');
    assert.deepEqual(updated.aliases, ['GUPTA|LUCKNOW']);
    assert.deepEqual(updated.location.coordinates, [80.95, 26.85]);

    const fresh = await Dealer.findOne({ name: 'Fresh Sleep Gallery' }).lean();
    assert.equal(fresh.status, 'inactive');
    assert.deepEqual(fresh.brands, ['serta']);
    assert.match(fresh.code, /^D-\d{4}$/);

    // A second run finds both by their saved store codes and changes nothing.
    const again = await sync.syncSheet({ brand: 'serta', rows, apply: true });
    assert.equal(again.summary.update, 0);
    assert.equal(again.summary.create, 0);
    assert.equal(again.summary.unchanged, 2);
    assert.equal(await Dealer.countDocuments({ name: 'Fresh Sleep Gallery' }), 1);
  });

  it('drops a rough spot from the address when the sheet gives a new PIN code, but keeps a real one', async () => {
    const rough = await Dealer.create({
      code: 'D-0601',
      name: 'Demo Rough Spot Store',
      city: 'Pune',
      pincode: '411001',
      brands: ['springfit'],
      location: { type: 'Point', coordinates: [73.85, 18.52] },
      locationSource: 'address',
    });
    const real = await Dealer.create({
      code: 'D-0602',
      name: 'Demo Checked In Store',
      city: 'Pune',
      pincode: '411001',
      brands: ['springfit'],
      location: { type: 'Point', coordinates: [73.86, 18.53] },
      locationSource: 'check_in',
    });
    const rows = [
      row({ name: 'Demo Rough Spot Store', city: 'Pune', pincode: '411045' }),
      row({ name: 'Demo Checked In Store', city: 'Pune', pincode: '411045' }),
    ];
    await sync.syncSheet({ brand: 'springfit', rows, apply: true });
    const moved = await Dealer.findById(rough._id).lean();
    assert.equal(moved.pincode, '411045');
    assert.equal(moved.location, undefined);
    assert.equal(moved.locationSource, undefined);
    const kept = await Dealer.findById(real._id).lean();
    assert.deepEqual(kept.location.coordinates, [73.86, 18.53]);
  });
});

describe('Retiring shops that are on no list', () => {
  it('makes untouched shops inactive with a note, keeps everything else, and does nothing without apply', async () => {
    await Dealer.deleteMany({});
    await Dealer.create({
      code: 'D-0801',
      name: 'Old Shop',
      city: 'Agra',
      notes: 'Mondays',
      assignedTo: [],
      location: { type: 'Point', coordinates: [78, 27] },
    });
    await Dealer.create({ code: 'D-0802', name: 'On A List', city: 'Agra', sheetSyncedAt: new Date() });
    await Dealer.create({ code: 'D-0803', name: 'Already Inactive', city: 'Agra', status: 'inactive' });

    const dry = await sync.retireMissing();
    assert.equal(dry.count, 1);
    assert.equal((await Dealer.findOne({ code: 'D-0801' }).lean()).status, 'active');

    const done = await sync.retireMissing({ apply: true });
    assert.equal(done.count, 1);
    const old = await Dealer.findOne({ code: 'D-0801' }).lean();
    assert.equal(old.status, 'inactive');
    assert.match(old.notes, /^Mondays \[Not on the store lists/);
    assert.deepEqual(old.location.coordinates, [78, 27]);
    assert.equal((await Dealer.findOne({ code: 'D-0802' }).lean()).status, 'active');
    assert.equal((await sync.retireMissing()).count, 0);
  });
});
