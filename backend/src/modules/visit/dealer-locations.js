/**
 * Puts shops that have no map location on the map from their address, using OpenStreetMap's free
 * place search (Nominatim). See docs/field-visits.md ("Shops placed from their address").
 *
 * - The spot is the centre of the shop's PIN code area, or its locality when the shop has an area
 *   and OpenStreetMap knows that locality within a few km of the PIN code. Usually 1-3 km from the
 *   real shop. OpenStreetMap does not know most street addresses in India, so we do not try them.
 * - Saved with `locationSource: 'address'`. The first check-in replaces it with the exact spot and
 *   never flags the visit as "far" because of it. A real location (check-in, office, field) is never
 *   touched.
 * - Only the area, city and PIN code are sent, never names, phones or the street address.
 * - Nominatim allows one request a second and asks to be told who is calling (User-Agent), so the
 *   requests go one by one, and a PIN code is looked up once for all its shops.
 */
import { LOCATION_SOURCES } from '#constants/visits.js';
import { Dealer, toPoint } from './dealer.model.js';
import { distanceM } from './visit.helpers.js';

const SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
const USER_AGENT = 'crm-dealer-locations/1.0';
const GAP_MS = 1100; // a little over Nominatim's one request a second
// A locality must be this close to the PIN code's centre to be trusted (same names repeat across India).
const MAX_LOCALITY_M = 5000;
// Results that are an area of a town, not a road, a shop or a whole city.
const LOCALITY_TYPES = new Set([
  'suburb',
  'neighbourhood',
  'quarter',
  'city_district',
  'village',
  'hamlet',
  'locality',
  'town',
  'residential',
]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tidy = (value) => String(value ?? '').trim();

/** Shops that need a spot: no location at all, and a 6-digit PIN code. */
export function shopsToPlace() {
  return { location: { $exists: false }, pincode: /^\d{6}$/ };
}

/**
 * Places shops. `apply: false` only counts them (no requests). Stops at the first refused request
 * (rate limit or block); what was placed before that is kept, and running again carries on.
 */
export async function placeFromAddress({
  apply = false,
  limit = Number.POSITIVE_INFINITY,
  fetchImpl = fetch,
  wait = sleep,
  log = () => {},
} = {}) {
  const dealers = await Dealer.find(shopsToPlace(), 'code area city state pincode')
    .sort({ code: 1 })
    .limit(Number.isFinite(limit) ? limit : 0)
    .lean();
  const summary = {
    shops: dealers.length,
    placed: 0,
    byLocality: 0,
    byPincode: 0,
    notFound: [],
    requests: 0,
  };
  if (!apply) return summary;

  let first = true;
  async function search(params) {
    if (!first) await wait(GAP_MS);
    first = false;
    summary.requests += 1;
    const url = `${SEARCH_URL}?${new URLSearchParams({ format: 'jsonv2', countrycodes: 'in', limit: '1', ...params })}`;
    const response = await fetchImpl(url, { headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en' } });
    if (!response.ok)
      throw new Error(`OpenStreetMap refused the request (HTTP ${response.status}). Try again later.`);
    const [hit] = await response.json();
    if (!hit) return null;
    const lat = Number(hit.lat);
    const lng = Number(hit.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { lat, lng, type: hit.addresstype ?? hit.type ?? '' };
  }

  const pincodes = new Map();
  const localities = new Map();
  const now = new Date();
  for (const dealer of dealers) {
    if (!pincodes.has(dealer.pincode)) {
      pincodes.set(dealer.pincode, await search({ postalcode: dealer.pincode, country: 'India' }));
    }
    const pin = pincodes.get(dealer.pincode);
    if (!pin) {
      summary.notFound.push(dealer.code);
      continue;
    }

    let spot = pin;
    let byLocality = false;
    const area = tidy(dealer.area);
    if (area) {
      const key = `${area}|${tidy(dealer.city)}|${dealer.pincode}`.toLowerCase();
      if (!localities.has(key)) {
        localities.set(
          key,
          await search({ q: [area, tidy(dealer.city), tidy(dealer.state)].filter(Boolean).join(', ') }),
        );
      }
      const place = localities.get(key);
      if (place && LOCALITY_TYPES.has(place.type) && distanceM(pin, place) <= MAX_LOCALITY_M) {
        spot = place;
        byLocality = true;
      }
    }

    const result = await Dealer.updateOne(
      { _id: dealer._id, location: { $exists: false } },
      {
        $set: {
          location: toPoint(spot.lat, spot.lng),
          locationSource: LOCATION_SOURCES.ADDRESS,
          locationSetAt: now,
          locationSetBy: null,
        },
      },
    );
    if (result.modifiedCount === 1) {
      summary.placed += 1;
      summary[byLocality ? 'byLocality' : 'byPincode'] += 1;
      log(summary);
    }
  }
  return summary;
}
