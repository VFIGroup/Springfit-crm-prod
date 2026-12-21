/**
 * Brings the dealers in line with a brand's store list (the Google Business Profile sheets for
 * Springfit, Serta and Simmons).
 *
 * The sheet is read into plain rows by the caller (`scripts/dealer-sheets.js`); this file decides
 * what each row means:
 *   - the shop is found in the CRM (by the store code saved earlier, else by name and city with the
 *     same matcher the travel plans use), and then updated; or it is not there, and is added;
 *   - a shop that might be one we have (a close name) is left for a person to decide;
 *   - the sheet wins for address, pincode, city, state and phone. Everything staff added stays:
 *     executives, visits, map location, notes, aliases;
 *   - a red row marks the shop Inactive (never deleted: it may come back); green, or a category of
 *     Exclusive, marks it an Exclusive partner;
 *   - the brand is added to the shop's brands, so a shop on two lists carries both.
 *
 * `syncSheet` always plans first. Nothing is written unless `apply` is true, and then only what the
 * plan shows.
 */
import { DEALER_STATUSES, DEALER_TYPES, LOCATION_SOURCES } from '#constants/visits.js';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import { normalizePhone } from '#utils/phone.js';
import { Dealer, dealerCode, nextSequence } from './dealer.model.js';
import { cityKey, matchShop, normalizeName, prepareDealer, prepareName, tidy } from './travel-plan.parse.js';

export const SHEET_BRANDS = Object.freeze(['springfit', 'serta', 'simmons']);
/** Store kinds the lists use besides Exclusive (which is the dealer's type, not a kind). */
export const STORE_KINDS = Object.freeze([
  'MBO',
  'Lounge',
  'Studio',
  'Distributor',
  'My Sleep Store',
  'Foam Dealer',
]);
const NOT_A_SHOP = /corporate office|head office|warehouse|test store/i;
const SHARED_PHONE_ROWS = 3; // a number on this many rows is the company's, not the shop's
const LINK_SCORE = 0.8; // with resolveChecks: a same-city name this close is linked, anything less is added as new
const SAME_NAME_SCORE = 0.95; // a name this close, in another city, is taken as the same shop (see below)

const titleCase = (value) =>
  tidy(value)
    .toLowerCase()
    .replace(/(^|[\s(-])([a-z])/g, (_, before, letter) => before + letter.toUpperCase());

/** "Bangalore", "BENGALURU " -> "Bengaluru". */
export function cityName(value) {
  const key = cityKey(value);
  return key ? titleCase(key) : '';
}

/**
 * One sheet row -> the fields the CRM keeps, or { skip } when the row is not a shop.
 * `raw`: { code, name, googleName, category, city, state, pincode, phone, address, colour } where
 * `colour` is 'red', 'green' or anything else, `name` is the shop's own name (when the list has one),
 * `googleName` the name on Google ("Serta Mattress Store | Locality, City") and `city` the list's
 * locality/city column.
 */
export function cleanSheetRow(brand, raw) {
  const googleName = tidy(raw.googleName);
  let name = tidy(raw.name);
  if (!name) {
    // Simmons lists only "Simmons Beautyrest Mattress Store - Seating World".
    const parts = googleName.split(/\s+[-–]\s+/);
    name = parts.length > 1 ? parts.slice(1).join(' - ') : googleName;
  }
  if (!name) return { skip: 'no shop name' };
  if (NOT_A_SHOP.test(`${googleName} ${name}`)) return { skip: 'not a shop (office or warehouse)' };

  // Serta's city column often holds a street or sector; the Google name ends in "Locality, City".
  const locality = tidy(raw.city).split(',').map(tidy).filter(Boolean);
  const onGoogle = (googleName.includes('|') ? googleName.split('|').slice(1).join('|') : '')
    .split(',')
    .map(tidy)
    .filter(Boolean);
  const parts = brand === 'serta' && onGoogle.length > 0 ? onGoogle : locality;
  const city = cityName(parts.at(-1) ?? '');
  const area = parts.length > 1 ? parts.slice(0, -1).join(', ').slice(0, 80) : '';

  const category = tidy(raw.category);
  const kind = STORE_KINDS.find((item) => item.toLowerCase() === category.toLowerCase()) ?? '';
  // Spreadsheet numbers can arrive as "560085.0"; the ".0" is not part of the number.
  const whole = (value) => tidy(value).replace(/\.0+$/, '');
  const pincode = whole(raw.pincode).replace(/\D/g, '');
  return {
    code: whole(raw.code).slice(0, 60),
    name: name.slice(0, 120),
    city: city.slice(0, 80),
    area,
    address: tidy(raw.address).slice(0, 300),
    state: titleCase(raw.state).slice(0, 80),
    pincode: pincode.length === 6 ? pincode : '',
    phone: raw.phone ? normalizePhone(whole(raw.phone)) : null,
    kind,
    exclusive: raw.colour === 'green' || /^exclusive/i.test(category),
    inactive: raw.colour === 'red',
  };
}

const sameText = (a, b) => tidy(a).toLowerCase() === tidy(b).toLowerCase();

/** What changes on an existing dealer when the row is applied. */
function changesFor(dealer, record, brand) {
  const changes = [];
  const set = (field, to, from = dealer[field]) => changes.push({ field, from: from ?? '', to });
  if (record.address && !sameText(record.address, dealer.address)) set('address', record.address);
  if (record.pincode && record.pincode !== dealer.pincode) set('pincode', record.pincode);
  // "Bangalore" and "Bengaluru" are the same city: leave what the CRM has.
  if (record.city && cityKey(record.city) !== cityKey(dealer.city)) set('city', record.city);
  if (record.state && !sameText(record.state, dealer.state)) set('state', record.state);
  if (record.area && !dealer.area) set('area', record.area); // the field team's area wins
  // Phones: fill a missing one. A different number is only reported (see `differences`), because
  // the CRM's may be the one the field team uses.
  if (record.phone && !dealer.phone) set('phone', record.phone);
  if (record.kind && record.kind !== dealer.storeKind) set('storeKind', record.kind);
  if (record.exclusive && dealer.type !== DEALER_TYPES.EXCLUSIVE) set('type', DEALER_TYPES.EXCLUSIVE);
  if (record.inactive && dealer.status !== DEALER_STATUSES.INACTIVE) set('status', DEALER_STATUSES.INACTIVE);
  if (!(dealer.brands ?? []).includes(brand))
    set('brands', [...(dealer.brands ?? []), brand], (dealer.brands ?? []).join(', '));
  const codes = dealer.sheetCodes ?? [];
  if (record.code && !codes.some((item) => item.brand === brand && item.code === record.code)) {
    set('sheetCodes', [...codes.filter((item) => item.brand !== brand), { brand, code: record.code }], '');
  }
  return changes;
}

/**
 * The plan for one brand's rows against the current dealers. Pure (no database), so it is easy to
 * test. `decisions` answers the "check" rows: { "<row number>": "D-0042" | "new" | "skip" }.
 */
export function planSheetSync(brand, rows, dealers, decisions = {}, options = {}) {
  if (!SHEET_BRANDS.includes(brand) || !LEAD_BRAND_KEYS.includes(brand))
    throw new Error(`Unknown brand ${brand}`);
  const prepared = dealers.map(prepareDealer);
  const byStoreCode = new Map();
  for (const dealer of dealers) {
    for (const item of dealer.sheetCodes ?? []) {
      if (item.brand === brand) byStoreCode.set(item.code.toUpperCase(), dealer);
    }
  }
  const byDealerCode = new Map(dealers.map((dealer) => [dealer.code.toUpperCase(), dealer]));
  const phoneRows = new Map();
  const cleaned = rows.map((raw) => cleanSheetRow(brand, raw));
  const codeRows = new Map();
  for (const record of cleaned) {
    if (record.phone) phoneRows.set(record.phone, (phoneRows.get(record.phone) ?? 0) + 1);
    if (record.code)
      codeRows.set(record.code.toUpperCase(), (codeRows.get(record.code.toUpperCase()) ?? 0) + 1);
  }
  // A "store code" on several rows (Simmons' list has "SIMMONS" on many) tells shops apart no better
  // than nothing: don't match on it or save it.
  for (const record of cleaned) {
    if (record.code && codeRows.get(record.code.toUpperCase()) > 1) record.code = '';
  }

  const items = [];
  const seenRows = new Map(); // row key -> first line
  const claimed = new Map(); // dealer id -> first line
  cleaned.forEach((record, index) => {
    const line = index + 2; // row 1 of the sheet is the heading
    const base = {
      line,
      name: record.name ?? tidy(rows[index].name || rows[index].googleName),
      city: record.city ?? '',
    };
    if (record.skip) {
      items.push({ ...base, action: 'skip', note: record.skip });
      return;
    }
    if (record.phone && phoneRows.get(record.phone) >= SHARED_PHONE_ROWS) record.phone = null;

    const rowKey = record.code
      ? `code:${record.code.toUpperCase()}`
      : `${normalizeName(record.name)}|${cityKey(record.city)}|${record.pincode}`;
    // The same name and pincode is the same shop even if the city is written differently.
    const nameKey = record.pincode ? `${normalizeName(record.name)}|${record.pincode}` : null;
    const first = seenRows.get(rowKey) ?? (nameKey && seenRows.get(nameKey));
    if (first) {
      items.push({ ...base, action: 'duplicate', note: `Same shop as row ${first}; ignored` });
      return;
    }
    seenRows.set(rowKey, line);
    if (nameKey) seenRows.set(nameKey, line);

    const decision = decisions[String(line)];
    if (decision === 'skip') {
      items.push({ ...base, action: 'skip', note: 'You chose to skip it' });
      return;
    }
    let dealer = null;
    let candidates = [];
    let sameNameNote = '';
    let createNote = '';
    if (decision && decision !== 'new') {
      dealer = byDealerCode.get(String(decision).toUpperCase()) ?? null;
      if (!dealer) {
        items.push({ ...base, action: 'check', note: `Dealer ${decision} does not exist`, candidates });
        return;
      }
    } else if (!decision) {
      dealer = (record.code && byStoreCode.get(record.code.toUpperCase())) || null;
      if (!dealer) {
        const found = matchShop(record.name, record.city, prepared);
        candidates = found.candidates.slice(0, 3).map(({ dealer: other, score }) => ({
          code: other.code,
          name: other.name,
          city: other.city,
          score,
        }));
        if (found.kind === 'matched') dealer = found.dealer;
        else if (found.kind === 'choose') {
          const [best, next] = found.candidates;
          // Same, distinctive name ("Zahi Homesaaz") and no other candidate: the sheet may name an
          // area where the CRM has the city, so take it as the same shop and say so.
          const distinctive = prepareName(record.name, record.city).words.filter(
            (word) => word.weight === 1,
          ).length;
          if (best.score >= SAME_NAME_SCORE && distinctive >= 2 && !(next && next.score >= 0.9)) {
            dealer = best.dealer;
            sameNameNote = `Matched by name only: the sheet says "${record.city}", the CRM says "${dealer.city}"`;
          } else if (options.resolveChecks && best.sameCity && best.score >= LINK_SCORE) {
            dealer = best.dealer;
            sameNameNote = 'Linked by a close name in the same city';
          } else if (options.resolveChecks) {
            createNote = 'Added as new: no clear match among the shops we have';
          } else {
            items.push({
              ...base,
              action: 'check',
              note: 'Looks like a shop we have; please choose',
              candidates,
            });
            return;
          }
        }
      }
    }

    if (dealer) {
      const id = String(dealer._id ?? dealer.code);
      if (claimed.has(id) && options.resolveChecks) {
        items.push({
          ...base,
          action: 'create',
          record,
          candidates,
          note: `Another row already matched ${dealer.code}; added as new`,
        });
        return;
      }
      if (claimed.has(id)) {
        items.push({
          ...base,
          action: 'check',
          note: `Same dealer ${dealer.code} as row ${claimed.get(id)}`,
          candidates,
        });
        return;
      }
      claimed.set(id, line);
      const changes = changesFor(dealer, record, brand);
      const info = { ...base, dealerCode: dealer.code, dealerName: dealer.name, record };
      const notes = [];
      if (sameNameNote) notes.push(sameNameNote);
      if (record.inactive === false && dealer.status === DEALER_STATUSES.INACTIVE) {
        notes.push('Inactive in the CRM but active in the sheet; left inactive');
      }
      if (record.phone && dealer.phone && record.phone !== dealer.phone) {
        notes.push('Phone differs from the CRM; the CRM number was kept');
        info.phoneDiffers = true;
      }
      if (notes.length > 0) info.note = notes.join('. ');
      items.push({ ...info, action: changes.length > 0 ? 'update' : 'unchanged', changes, dealer });
      return;
    }
    items.push({ ...base, action: 'create', record, candidates, ...(createNote && { note: createNote }) });
  });

  if (options.resolveChecks) {
    // Which state a city is in, from the sheet and from dealers that already have one: stops a
    // same-name shop in another state being taken for ours.
    const stateOf = new Map();
    for (const record of cleaned)
      if (record.city && record.state) stateOf.set(cityKey(record.city), record.state.toLowerCase());
    for (const dealer of dealers)
      if (dealer.city && dealer.state) stateOf.set(cityKey(dealer.city), dealer.state.toLowerCase());
    linkUnclaimedByName(brand, items, byDealerCode, claimed, stateOf);
  }

  const count = (action) => items.filter((item) => item.action === action).length;
  const changed = (field) =>
    items.filter((item) => item.changes?.some((change) => change.field === field)).length;
  const created = items.filter((item) => item.action === 'create');
  return {
    brand,
    items,
    summary: {
      rows: rows.length,
      create: created.length,
      createInactive: created.filter((item) => item.record.inactive).length,
      createExclusive: created.filter((item) => item.record.exclusive).length,
      update: count('update'),
      unchanged: count('unchanged'),
      check: count('check'),
      duplicate: count('duplicate'),
      skip: count('skip'),
      pincodesAdded: changed('pincode'),
      markedInactive: changed('status'),
      markedExclusive: changed('type'),
      brandAdded: changed('brands'),
      phoneFilled: changed('phone'),
      phoneDiffers: items.filter((item) => item.phoneDiffers).length,
      addressChanged: changed('address'),
      cityChanged: changed('city'),
    },
  };
}

/**
 * Second pass for resolveChecks: a row about to be added as a new shop, whose name is the same as a
 * shop that no row has claimed (and that would otherwise be made inactive as "on no list"), is that
 * shop with the city written another way ("Rajahmundry" for "Rajamahendravaram", a district for a
 * town). Only when the name has a telling word (not just "The Furnishing Store") and one row fits.
 */
function linkUnclaimedByName(brand, items, byDealerCode, claimed, stateOf) {
  const wanted = new Map(); // dealer code -> the create items that would claim it
  for (const item of items) {
    if (item.action !== 'create') continue;
    const best = item.candidates?.[0];
    if (!best || best.score < SAME_NAME_SCORE) continue;
    const dealer = byDealerCode.get(best.code.toUpperCase());
    if (!dealer || claimed.has(String(dealer._id ?? dealer.code))) continue;
    if (prepareName(item.record.name, item.record.city).words.filter((word) => word.weight === 1).length < 1)
      continue;
    const there = stateOf.get(cityKey(dealer.city));
    const here = item.record.state ? item.record.state.toLowerCase() : stateOf.get(cityKey(item.record.city));
    if (there && here && there !== here) continue; // a shop of the same name in another state
    wanted.set(best.code, [...(wanted.get(best.code) ?? []), item]);
  }
  for (const [code, rows] of wanted) {
    if (rows.length !== 1) continue; // two rows want the same shop: leave both as new
    const [item] = rows;
    const dealer = byDealerCode.get(code.toUpperCase());
    const changes = changesFor(dealer, item.record, brand);
    claimed.set(String(dealer._id ?? dealer.code), item.line);
    const note = `Linked by name: the sheet says "${item.record.city}", the CRM said "${dealer.city}"`;
    Object.assign(item, {
      action: changes.length > 0 ? 'update' : 'unchanged',
      dealerCode: dealer.code,
      dealerName: dealer.name,
      changes,
      dealer,
      note,
    });
  }
}

/** Plans, and with `apply` saves, one brand's rows. Returns the plan without the database documents. */
export async function syncSheet({
  brand,
  rows,
  decisions = {},
  resolveChecks = false,
  apply = false,
  actorId = null,
}) {
  const dealers = await Dealer.find({}).lean();
  const plan = planSheetSync(brand, rows, dealers, decisions, { resolveChecks });
  let applied = false;
  if (apply) {
    const now = new Date();
    const creates = plan.items.filter((item) => item.action === 'create');
    let number = creates.length > 0 ? await nextSequence('dealer', creates.length) : 0;
    const operations = [];
    for (const item of plan.items) {
      if (item.action === 'update') {
        const $set = { sheetSyncedAt: now };
        for (const change of item.changes) $set[change.field] = change.to;
        const update = { $set };
        // A rough spot from the old address is now wrong: drop it, so `npm run dealer-locations`
        // places the shop again. A real location (check-in, office, field) always stays.
        const moved = item.changes.some((change) => ['pincode', 'address', 'city'].includes(change.field));
        if (moved && item.dealer.locationSource === LOCATION_SOURCES.ADDRESS) {
          update.$unset = { location: 1, locationSource: 1, locationSetAt: 1, locationSetBy: 1 };
        }
        operations.push({ updateOne: { filter: { _id: item.dealer._id }, update } });
      } else if (item.action === 'create') {
        const { record } = item;
        operations.push({
          insertOne: {
            document: {
              code: dealerCode(number++),
              name: record.name,
              type: record.exclusive ? DEALER_TYPES.EXCLUSIVE : DEALER_TYPES.PARTNER,
              status: record.inactive ? DEALER_STATUSES.INACTIVE : DEALER_STATUSES.ACTIVE,
              brands: [brand],
              storeKind: record.kind,
              sheetCodes: record.code ? [{ brand, code: record.code }] : [],
              sheetSyncedAt: now,
              phone: record.phone,
              address: record.address,
              area: record.area,
              city: record.city,
              state: record.state,
              pincode: record.pincode,
              createdBy: actorId,
            },
          },
        });
      }
    }
    if (operations.length > 0) await Dealer.bulkWrite(operations, { ordered: false });
    applied = true;
  }
  // The caller prints or saves the plan: drop the stored documents.
  const items = plan.items.map(({ dealer: _dealer, ...item }) => item);
  return { ...plan, items, applied };
}

/**
 * After every brand's list has been synced: shops that are on none of the lists (never touched by a
 * sync) become Inactive, with a note. Nothing is deleted, and executives, visits and locations stay,
 * so a shop can be brought back by setting it Active again.
 */
export async function retireMissing({ apply = false } = {}) {
  const filter = { sheetSyncedAt: null, status: { $ne: DEALER_STATUSES.INACTIVE } };
  const dealers = await Dealer.find(filter, 'code name city').lean();
  if (apply && dealers.length > 0) {
    await Dealer.updateMany(
      filter,
      [
        {
          $set: {
            status: DEALER_STATUSES.INACTIVE,
            notes: {
              $trim: {
                input: { $concat: [{ $ifNull: ['$notes', ''] }, ' [Not on the store lists, made inactive]'] },
              },
            },
          },
        },
      ],
      { updatePipeline: true },
    );
  }
  return { count: dealers.length, dealers, applied: apply };
}
