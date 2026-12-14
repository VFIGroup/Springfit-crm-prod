/**
 * Travel plans: field managers email monthly Excel plans (one sheet per executive, one row per
 * day, up to six shops a day). A manager uploads them here and the visits are scheduled in one
 * go. See docs/field-visits.md.
 *
 * 1. check     rows -> plans; each executive and shop name matched to the CRM. Saves nothing.
 * 2. schedule  the manager's choices -> new shops (if any), visits, one TravelPlan per executive.
 * 3. withdraw  cancels an upload's visits that are still planned (today and later).
 */
import {
  DEALER_STATUSES,
  DEALER_TYPES,
  SCHEDULE_AHEAD_DAYS,
  TRAVEL_PLAN_LIMITS,
  TRAVEL_PLAN_STATUSES,
  VISIT_SOURCES,
  VISIT_STATUSES,
} from '#constants/visits.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { ApiError } from '#utils/api-error.js';
import { Dealer, dealerCode, nextSequence } from './dealer.model.js';
import { TravelPlan } from './travel-plan.model.js';
import {
  cityKey,
  isNotAShop,
  matchPerson,
  matchShop,
  nameScore,
  normalizeName,
  prepareDealer,
  prepareName,
  readTravelPlans,
  tidy,
} from './travel-plan.parse.js';
import {
  addDays,
  assertInScope,
  dealerScopeFilter,
  inScope,
  istDay,
  listFieldPeople,
  personRef,
} from './visit.helpers.js';
import { Visit } from './visit.model.js';

/** New shops in one city whose names score this high are one shop ("ORCHID FURNISHING(S)"). */
const SAME_NEW_SHOP_SCORE = 0.95;
/** Visits from a travel plan come after a beat plan's stops and before ones added by hand (1000). */
const ORDER_BASE = 500;
const NEW_SHOP_NOTE = 'Added from a travel plan';

const shopKey = (name, city) => `${normalizeName(name)}|${cityKey(city)}`;
const titleCase = (value) =>
  tidy(value)
    .toLowerCase()
    .replace(/(^|[\s(/-])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase());

const dayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const shortDay = (day) => dayFormat.format(new Date(`${day}T00:00:00Z`));
const range = (from, to) => (from === to ? shortDay(from) : `${shortDay(from)} – ${shortDay(to)}`);

function dealerBrief(dealer) {
  return {
    id: String(dealer._id),
    code: dealer.code,
    name: dealer.name,
    area: dealer.area ?? '',
    city: dealer.city ?? '',
    status: dealer.status,
  };
}

const personBrief = (person) =>
  person ? { id: String(person._id), name: person.name, team: personRef(person.team) } : null;

/** The spelling the CRM already uses for each city ("BANGALORE" -> "Bengaluru"). */
function citySpellings(dealers) {
  const counts = new Map();
  for (const dealer of dealers) {
    const key = cityKey(dealer.city);
    if (!key) continue;
    const spelling = tidy(dealer.city);
    const forKey = counts.get(key) ?? new Map();
    forKey.set(spelling, (forKey.get(spelling) ?? 0) + 1);
    counts.set(key, forKey);
  }
  const best = new Map();
  for (const [key, spellings] of counts) {
    best.set(key, [...spellings].sort((a, b) => b[1] - a[1])[0][0]);
  }
  return (city) => best.get(cityKey(city)) ?? titleCase(city);
}

// ---- 1. Check -------------------------------------------------------------------------------

/**
 * Reads the uploaded rows and matches everything, without saving. `people` maps a plan's key to
 * the executive the manager picked for it (when the name in the sheet didn't match on its own).
 *
 * Returns { today, lastDay, plans, shops, problems }:
 * - plans[].days[].when: null (will be scheduled), 'past', 'too_far' or 'bad_date';
 * - plans[].days[].stops[].skip: null, 'not_a_shop' or 'repeat' (same shop twice that day);
 * - plans[].booked: "dealerId|day" pairs that person already has, so the page can skip them;
 * - shops[]: one per shop name and city, kind 'matched' | 'choose' | 'new', with candidates.
 */
export async function checkTravelPlans(actor, { files, people: picked = {} }) {
  const today = istDay();
  const lastDay = addDays(today, SCHEDULE_AHEAD_DAYS);
  const { plans, problems } = readTravelPlans(files, { today });
  if (plans.length > TRAVEL_PLAN_LIMITS.plans) {
    throw ApiError.badRequest(`Upload up to ${TRAVEL_PLAN_LIMITS.plans} plans at a time`, {
      code: 'TOO_MANY_PLANS',
    });
  }

  const [fieldPeople, dealers] = await Promise.all([
    listFieldPeople(actor),
    Dealer.find(dealerScopeFilter(actor), 'code name area city state status aliases').lean(),
  ]);
  const prepared = dealers.map(prepareDealer);
  const cityName = citySpellings(dealers);

  // Every shop name once per city, matched against the dealers.
  const shops = new Map();
  for (const plan of plans) {
    for (const day of plan.days) {
      if (day.off) continue;
      for (const stop of day.stops) {
        if (isNotAShop(stop.name)) continue;
        const key = shopKey(stop.name, day.city);
        if (shops.has(key)) continue;
        const match = matchShop(stop.name, day.city, prepared);
        shops.set(key, {
          key,
          name: stop.name,
          city: cityName(day.city),
          state: titleCase(day.state),
          kind: match.kind,
          dealer: match.dealer ? dealerBrief(match.dealer) : null,
          candidates: match.candidates.map((candidate) => ({
            ...dealerBrief(candidate.dealer),
            score: candidate.score,
            sameCity: candidate.sameCity,
          })),
          aliases: [],
          visits: 0,
        });
      }
    }
  }

  // New shops spelled two ways in the same city become one ("ORCHID FURNISHING" / "…FURNISHINGS").
  const sameAs = new Map();
  const fresh = [...shops.values()].filter((shop) => shop.kind === 'new');
  fresh.forEach((shop, index) => {
    const [, city] = shop.key.split('|');
    const mine = prepareName(shop.name, city);
    const earlier = fresh
      .slice(0, index)
      .find(
        (other) =>
          !sameAs.has(other.key) &&
          other.key.split('|')[1] === city &&
          nameScore(mine, { ...prepareName(other.name, city), area: [] }) >= SAME_NEW_SHOP_SCORE,
      );
    if (earlier) {
      sameAs.set(shop.key, earlier.key);
      earlier.aliases.push(shop.name);
      shops.delete(shop.key);
    }
  });
  const canonical = (key) => sameAs.get(key) ?? key;

  const people = new Map(fieldPeople.map((person) => [String(person._id), person]));
  const result = plans.map((plan) => {
    const chosen = picked[plan.key] ? people.get(String(picked[plan.key])) : null;
    const { person, guesses } = chosen
      ? { person: chosen, guesses: [] }
      : matchPerson(plan.employee, fieldPeople);
    const days = plan.days.map((day) => {
      let when = null;
      if (!day.date) when = 'bad_date';
      else if (day.date < today) when = 'past';
      else if (day.date > lastDay) when = 'too_far';
      const seen = new Set();
      const stops = day.stops.map((stop) => {
        const base = { name: stop.name, note: stop.note, purpose: stop.purpose };
        if (day.off || isNotAShop(stop.name)) return { ...base, shop: null, skip: 'not_a_shop' };
        const key = canonical(shopKey(stop.name, day.city));
        if (seen.has(key)) return { ...base, shop: key, skip: 'repeat' };
        seen.add(key);
        if (!when) shops.get(key).visits += 1;
        return { ...base, shop: key, skip: null };
      });
      return {
        line: day.line,
        rawDate: day.rawDate,
        date: day.date,
        city: day.city,
        off: day.off,
        when,
        stops,
      };
    });
    const dates = days.filter((day) => day.date).map((day) => day.date);
    return {
      key: plan.key,
      fileName: plan.fileName,
      sheet: plan.sheet,
      employee: plan.employee,
      person: personBrief(person),
      guesses: guesses.map(personBrief),
      from: dates.length ? dates.reduce((a, b) => (a < b ? a : b)) : null,
      to: dates.length ? dates.reduce((a, b) => (a > b ? a : b)) : null,
      days,
      booked: [],
    };
  });

  // Visits these people already have in the window, so the page can show them as skipped.
  const ids = [...new Set(result.filter((plan) => plan.person).map((plan) => plan.person.id))];
  if (ids.length > 0) {
    const existing = await Visit.find(
      {
        assignedTo: { $in: ids },
        plannedDate: { $gte: today, $lte: lastDay },
        status: { $ne: VISIT_STATUSES.CANCELLED },
      },
      'assignedTo dealer plannedDate',
    ).lean();
    for (const plan of result) {
      if (!plan.person) continue;
      plan.booked = existing
        .filter((visit) => String(visit.assignedTo) === plan.person.id)
        .map((visit) => `${visit.dealer}|${visit.plannedDate}`);
    }
  }

  return { today, lastDay, plans: result, shops: [...shops.values()], problems };
}

// ---- 2. Schedule ----------------------------------------------------------------------------

/**
 * Schedules the visits the manager confirmed. `plans[].visits[].shop` is a shop key from the
 * check; `shops[key]` says which dealer it is ({ dealerId }) or that it's a new one ({ create }).
 * Checked again here: the people and dealers must be in the actor's scope; days must be from
 * today to SCHEDULE_AHEAD_DAYS ahead; a visit the person already has (same shop, same day) and
 * visits to inactive shops are skipped. New shops are only added if at least one visit uses them,
 * and a dealer with the same name in the same city is reused instead of being added twice.
 * A shop picked for a differently written name remembers that name (Dealer.aliases).
 */
export async function scheduleTravelPlans(actor, { plans, shops }) {
  const total = plans.reduce((sum, plan) => sum + plan.visits.length, 0);
  if (total > TRAVEL_PLAN_LIMITS.visits) {
    throw ApiError.badRequest(`Schedule up to ${TRAVEL_PLAN_LIMITS.visits} visits at a time`, {
      code: 'TOO_MANY_VISITS',
    });
  }
  const today = istDay();
  const lastDay = addDays(today, SCHEDULE_AHEAD_DAYS);

  const personIds = [...new Set(plans.map((plan) => String(plan.assignedTo)))];
  const people = await listFieldPeople(actor, { ids: personIds });
  if (people.length !== personIds.length) {
    throw ApiError.badRequest('Pick field executives from your own teams', { code: 'ASSIGNEE_OUT_OF_SCOPE' });
  }
  const personById = new Map(people.map((person) => [String(person._id), person]));

  // Only days inside the scheduling window count; the rest are reported as skipped.
  const work = plans.map((plan) => {
    const skipped = { past: 0, tooFar: 0, duplicate: 0, inactive: 0 };
    const visits = plan.visits.filter((visit) => {
      if (visit.date < today) skipped.past += 1;
      else if (visit.date > lastDay) skipped.tooFar += 1;
      else return true;
      return false;
    });
    return { plan, person: personById.get(String(plan.assignedTo)), visits, skipped };
  });
  const usedKeys = new Set(work.flatMap((item) => item.visits.map((visit) => visit.shop)));
  const missing = [...usedKeys].find((key) => !shops[key]);
  if (missing) {
    throw ApiError.badRequest(`Say which shop “${missing.split('|')[0]}” is`, { code: 'SHOP_NOT_CHOSEN' });
  }

  // Shops that are already dealers: must be in scope.
  const dealerIds = [...new Set([...usedKeys].map((key) => shops[key].dealerId).filter(Boolean))];
  const known = await Dealer.find({ $and: [dealerScopeFilter(actor), { _id: { $in: dealerIds } }] }).lean();
  if (known.length !== dealerIds.length)
    throw ApiError.notFound('Dealer not found', { code: 'SHOP_NOT_FOUND' });
  const dealerFor = new Map();
  for (const key of usedKeys) {
    if (shops[key].dealerId)
      dealerFor.set(
        key,
        known.find((dealer) => String(dealer._id) === shops[key].dealerId),
      );
  }

  const toCreate = [...usedKeys].filter((key) => shops[key].create);
  const createdIds = new Set();
  if (toCreate.length > 0) {
    const scoped = await Dealer.find(dealerScopeFilter(actor), 'name city status assignedTo').lean();
    const byName = new Map(scoped.map((dealer) => [shopKey(dealer.name, dealer.city), dealer]));
    const cityName = citySpellings(scoped);
    const visitors = new Map(); // shop key -> people visiting it
    for (const item of work) {
      for (const visit of item.visits) {
        if (!shops[visit.shop].create) continue;
        const list = visitors.get(visit.shop) ?? [];
        if (!list.includes(item.person)) list.push(item.person);
        visitors.set(visit.shop, list);
      }
    }
    const pending = new Map(); // normalized name|city -> document to insert
    for (const key of toCreate) {
      const { name, city, state } = shops[key].create;
      const sameName = shopKey(name, city);
      const existing = byName.get(sameName);
      if (existing) {
        dealerFor.set(key, existing);
        continue;
      }
      if (!pending.has(sameName)) {
        const executives = visitors.get(key) ?? [];
        const first = executives[0];
        pending.set(sameName, {
          name: tidy(name),
          city: cityName(city),
          state: titleCase(state),
          type: DEALER_TYPES.PARTNER,
          status: DEALER_STATUSES.PROSPECT,
          assignedTo: executives.map((person) => person._id),
          team: first?.team?._id ?? first?.team ?? null,
          region: first?.region ?? null,
          notes: NEW_SHOP_NOTE,
          createdBy: actor.id,
        });
      } else {
        // Two keys for one new shop: everyone visiting either is assigned to it.
        const doc = pending.get(sameName);
        for (const person of visitors.get(key) ?? []) {
          if (!doc.assignedTo.some((id) => String(id) === String(person._id)))
            doc.assignedTo.push(person._id);
        }
      }
      dealerFor.set(key, sameName);
    }
    if (pending.size > 0) {
      let number = await nextSequence('dealer', pending.size);
      const created = await Dealer.insertMany(
        [...pending.values()].map((doc) => ({ ...doc, code: dealerCode(number++) })),
      );
      const createdByName = new Map([...pending.keys()].map((name, index) => [name, created[index]]));
      for (const [key, value] of dealerFor) {
        if (typeof value === 'string') dealerFor.set(key, createdByName.get(value));
      }
      for (const dealer of created) createdIds.add(String(dealer._id));
    }
  }

  // Remember each pick under the name used in the sheet, so next month's plan matches by itself.
  const MAX_ALIASES = 30;
  const remember = [];
  for (const key of usedKeys) {
    const dealer = dealerFor.get(key);
    // Also when the name is the dealer's own: two shops may share it, and this pick says which.
    if (!shops[key].dealerId || !dealer) continue;
    remember.push({
      updateOne: {
        filter: { _id: dealer._id, aliases: { $ne: key } },
        update: { $push: { aliases: { $each: [key], $slice: -MAX_ALIASES } } },
      },
    });
  }
  if (remember.length > 0) await Dealer.bulkWrite(remember, { ordered: false });

  // Visits the people already have (same shop, same day) are not added again.
  const allDealerIds = [...new Set([...dealerFor.values()].map((dealer) => String(dealer._id)))];
  const existing = await Visit.find(
    {
      assignedTo: { $in: personIds },
      dealer: { $in: allDealerIds },
      plannedDate: { $gte: today, $lte: lastDay },
      status: { $ne: VISIT_STATUSES.CANCELLED },
    },
    'assignedTo dealer plannedDate',
  ).lean();
  const booked = new Set(existing.map((visit) => `${visit.assignedTo}|${visit.dealer}|${visit.plannedDate}`));

  const results = [];
  for (const item of work) {
    const { person, plan, skipped } = item;
    const docs = [];
    for (const visit of item.visits) {
      const dealer = dealerFor.get(visit.shop);
      if (dealer.status === DEALER_STATUSES.INACTIVE) {
        skipped.inactive += 1;
        continue;
      }
      const key = `${person._id}|${dealer._id}|${visit.date}`;
      if (booked.has(key)) {
        skipped.duplicate += 1;
        continue;
      }
      booked.add(key);
      docs.push({
        assignedTo: person._id,
        team: person.team?._id ?? person.team ?? null,
        region: person.region ?? null,
        dealer: dealer._id,
        plannedDate: visit.date,
        source: VISIT_SOURCES.TRAVEL_PLAN,
        purpose: visit.purpose ?? 'routine',
        note: visit.note ?? '',
        order: ORDER_BASE + (visit.order ?? 0),
        createdBy: actor.id,
      });
    }
    const skippedCount = Object.values(skipped).reduce((sum, count) => sum + count, 0);
    const entry = {
      id: null,
      person: { id: String(person._id), name: person.name },
      fileName: plan.fileName ?? '',
      sheet: plan.sheet ?? '',
      created: docs.length,
      skipped,
      from: null,
      to: null,
    };
    results.push(entry);
    if (docs.length === 0) continue;

    const days = docs.map((doc) => doc.plannedDate).sort();
    entry.from = days[0];
    entry.to = days.at(-1);
    const record = await TravelPlan.create({
      assignedTo: person._id,
      team: person.team?._id ?? person.team ?? null,
      region: person.region ?? null,
      fileName: plan.fileName ?? '',
      sheet: plan.sheet ?? '',
      from: entry.from,
      to: entry.to,
      visitCount: docs.length,
      newShopCount: new Set(docs.map((doc) => String(doc.dealer)).filter((id) => createdIds.has(id))).size,
      skippedCount,
      createdBy: actor.id,
    });
    entry.id = String(record._id);
    await Visit.insertMany(docs.map((doc) => ({ ...doc, travelPlan: record._id })));

    if (String(person._id) !== String(actor.id)) {
      await notify([person._id], {
        type: NOTIFICATION_TYPES.VISIT_SCHEDULED,
        title: `${actor.name} scheduled ${docs.length} visit${docs.length === 1 ? '' : 's'} for you`,
        body: `${range(entry.from, entry.to)} · from your travel plan`,
        actor: actor.id,
        data: { travelPlanId: entry.id, link: '/field' },
      });
    }
  }

  return {
    plans: results,
    created: results.reduce((sum, entry) => sum + entry.created, 0),
    newShops: createdIds.size,
  };
}

// ---- 3. Uploads and withdrawing -------------------------------------------------------------

async function withCounts(records) {
  const counts = await Visit.aggregate([
    { $match: { travelPlan: { $in: records.map((record) => record._id) } } },
    { $group: { _id: { plan: '$travelPlan', status: '$status' }, count: { $sum: 1 } } },
  ]);
  return records.map((record) => {
    const mine = counts.filter((row) => String(row._id.plan) === String(record._id));
    const visits = Object.fromEntries(Object.values(VISIT_STATUSES).map((status) => [status, 0]));
    for (const row of mine) visits[row._id.status] = row.count;
    return {
      id: String(record._id),
      person: personRef(record.assignedTo),
      fileName: record.fileName,
      sheet: record.sheet,
      from: record.from,
      to: record.to,
      visitCount: record.visitCount,
      newShopCount: record.newShopCount,
      skippedCount: record.skippedCount,
      status: record.status,
      visits,
      createdBy: personRef(record.createdBy),
      createdAt: record.createdAt,
      withdrawnBy: personRef(record.withdrawnBy),
      withdrawnAt: record.withdrawnAt,
      withdrawnVisits: record.withdrawnVisits,
    };
  });
}

const RECORD_POPULATE = [
  { path: 'assignedTo', select: 'name' },
  { path: 'createdBy', select: 'name' },
  { path: 'withdrawnBy', select: 'name' },
];

/** The latest uploads in scope, with how their visits are going. */
export async function listTravelPlans(actor, { limit = 50 } = {}) {
  const records = await TravelPlan.find(inScope(actor, {}))
    .sort({ createdAt: -1 })
    .limit(limit)
    .populate(RECORD_POPULATE)
    .lean();
  return withCounts(records);
}

/** Cancels the upload's visits that are still planned for today or later. Done visits stay. */
export async function withdrawTravelPlan(actor, id) {
  const record = await TravelPlan.findById(id).lean();
  assertInScope(actor, record, 'Travel plan');
  if (record.status === TRAVEL_PLAN_STATUSES.WITHDRAWN) {
    throw ApiError.conflict('This travel plan was already withdrawn', { code: 'TRAVEL_PLAN_WITHDRAWN' });
  }
  const now = new Date();
  const { modifiedCount } = await Visit.updateMany(
    { travelPlan: record._id, status: VISIT_STATUSES.PLANNED, plannedDate: { $gte: istDay() } },
    {
      $set: {
        status: VISIT_STATUSES.CANCELLED,
        cancelledReason: 'Travel plan withdrawn',
        cancelledBy: actor.id,
        cancelledAt: now,
      },
    },
  );
  await TravelPlan.updateOne(
    { _id: record._id },
    {
      $set: {
        status: TRAVEL_PLAN_STATUSES.WITHDRAWN,
        withdrawnAt: now,
        withdrawnBy: actor.id,
        withdrawnVisits: modifiedCount,
      },
    },
  );
  if (modifiedCount > 0 && String(record.assignedTo) !== String(actor.id)) {
    await notify([record.assignedTo], {
      type: NOTIFICATION_TYPES.VISIT_CANCELLED,
      title: `${actor.name} withdrew your travel plan`,
      body: `${modifiedCount} planned visit${modifiedCount === 1 ? '' : 's'} cancelled`,
      actor: actor.id,
      data: { travelPlanId: String(record._id), link: '/field' },
    });
  }
  const [updated] = await withCounts([
    await TravelPlan.findById(record._id).populate(RECORD_POPULATE).lean(),
  ]);
  return updated;
}
