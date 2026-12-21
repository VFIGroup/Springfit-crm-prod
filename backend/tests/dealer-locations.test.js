import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { startTestServer } from './helpers.js';

let server;
let place;
let Dealer;
let calls;

// Made-up places. PIN 110001's centre; a locality 1 km from it; one with the same name 300 km away.
const PIN_CENTRE = { lat: '28.6300', lon: '77.2200', addresstype: 'postcode' };
const NEAR_LOCALITY = { lat: '28.6390', lon: '77.2200', addresstype: 'suburb' };
const FAR_LOCALITY = { lat: '26.9000', lon: '75.8000', addresstype: 'suburb' };

/** A pretend OpenStreetMap: answers by what is asked, and records every request. */
function fakeMap(answers) {
  return async (url, options) => {
    const params = new URL(url).searchParams;
    calls.push({ params, userAgent: options.headers['User-Agent'] });
    const key = params.get('postalcode') ?? params.get('q');
    if (answers.status) return { ok: false, status: answers.status, json: async () => [] };
    return { ok: true, status: 200, json: async () => (answers[key] ? [answers[key]] : []) };
  };
}

const shop = (extra) => ({
  code: `D-9${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}`,
  name: 'Demo Sleep Store',
  type: 'partner',
  status: 'active',
  city: 'Delhi',
  state: 'Delhi',
  pincode: '110001',
  area: '',
  address: '12 Demo Road',
  phone: '+919999900000',
  ...extra,
});

before(async () => {
  server = await startTestServer();
  ({ placeFromAddress: place } = await import('#modules/visit/dealer-locations.js'));
  ({ Dealer } = await import('#modules/visit/dealer.model.js'));
});

after(async () => {
  await server?.stop();
});

beforeEach(async () => {
  calls = [];
  await Dealer.deleteMany({});
});

const noWait = async () => {};

describe('Placing shops from their address', () => {
  it('only counts without --apply, and asks nothing', async () => {
    await Dealer.create([shop({ code: 'D-9001' }), shop({ code: 'D-9002', pincode: '' })]);
    const summary = await place({ apply: false, fetchImpl: fakeMap({}) });
    assert.equal(summary.shops, 1); // the one without a PIN code is left out
    assert.equal(calls.length, 0);
    assert.equal((await Dealer.findOne({ code: 'D-9001' }).lean()).location, undefined);
  });

  it('puts shops at their PIN code area, looks each PIN code up once, and sends no name, phone or street', async () => {
    await Dealer.create([shop({ code: 'D-9001' }), shop({ code: 'D-9002' })]);
    const summary = await place({ apply: true, fetchImpl: fakeMap({ 110001: PIN_CENTRE }), wait: noWait });
    assert.equal(summary.placed, 2);
    assert.equal(summary.byPincode, 2);
    assert.equal(calls.length, 1);
    const sent = calls.map((call) => call.params.toString()).join(' ');
    for (const secret of ['Demo', 'Sleep', '99999', 'Road']) assert.ok(!sent.includes(secret), sent);
    assert.match(calls[0].userAgent, /crm-dealer-locations/);

    const placed = await Dealer.findOne({ code: 'D-9001' }).lean();
    assert.equal(placed.locationSource, 'address');
    assert.deepEqual(placed.location.coordinates, [77.22, 28.63]);
  });

  it('uses the locality when it is near the PIN code, and ignores a same-named place far away', async () => {
    await Dealer.create([
      shop({ code: 'D-9001', area: 'Demo Nagar' }),
      shop({ code: 'D-9002', area: 'Other Nagar' }),
    ]);
    const summary = await place({
      apply: true,
      wait: noWait,
      fetchImpl: fakeMap({
        110001: PIN_CENTRE,
        'Demo Nagar, Delhi, Delhi': NEAR_LOCALITY,
        'Other Nagar, Delhi, Delhi': FAR_LOCALITY,
      }),
    });
    assert.equal(summary.byLocality, 1);
    assert.equal(summary.byPincode, 1);
    assert.deepEqual((await Dealer.findOne({ code: 'D-9001' }).lean()).location.coordinates, [77.22, 28.639]);
    assert.deepEqual((await Dealer.findOne({ code: 'D-9002' }).lean()).location.coordinates, [77.22, 28.63]);
  });

  it('never moves a shop that already has a location, and lists PIN codes it could not find', async () => {
    await Dealer.create([
      shop({
        code: 'D-9001',
        location: { type: 'Point', coordinates: [77.1, 28.5] },
        locationSource: 'check_in',
      }),
      shop({ code: 'D-9002', pincode: '999999' }),
    ]);
    const summary = await place({ apply: true, fetchImpl: fakeMap({ 110001: PIN_CENTRE }), wait: noWait });
    assert.equal(summary.shops, 1);
    assert.deepEqual(summary.notFound, ['D-9002']);
    const kept = await Dealer.findOne({ code: 'D-9001' }).lean();
    assert.equal(kept.locationSource, 'check_in');
    assert.deepEqual(kept.location.coordinates, [77.1, 28.5]);
  });

  it('stops when OpenStreetMap refuses, keeping nothing half-done', async () => {
    await Dealer.create([shop({ code: 'D-9001' })]);
    await assert.rejects(
      place({ apply: true, fetchImpl: fakeMap({ status: 429 }), wait: noWait }),
      /refused the request \(HTTP 429\)/,
    );
    assert.equal((await Dealer.findOne({ code: 'D-9001' }).lean()).location, undefined);
  });
});
