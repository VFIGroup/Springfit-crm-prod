/**
 * Dealers (partners and exclusive partners): the shops the field team visits.
 *
 * Managers (visit.manage) add, edit and import them. A field executive can add a new shop they
 * found while out (it starts as a "new shop" assigned to them, located where they stand).
 */
import { LEAD_BRAND_KEYS } from '#constants/leads.js';
import {
  DEALER_SORT_FIELDS,
  DEALER_STATUSES,
  DEALER_TYPES,
  LOCATION_SOURCES,
  VISIT_STATUSES,
} from '#constants/visits.js';
import { User } from '#modules/user/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { formatPhone, normalizePhone } from '#utils/phone.js';
import { escapeRegex } from '#utils/string.js';
import { Dealer, dealerCode, fromPoint, nextSequence, toPoint } from './dealer.model.js';
import {
  assertInScope,
  canManage,
  dealerScopeFilter,
  distanceM,
  istDay,
  listFieldPeople,
  personRef,
} from './visit.helpers.js';
import { Visit, VisitPhoto } from './visit.model.js';

const DEALER_POPULATE = [
  { path: 'assignedTo', select: 'name' },
  { path: 'team', select: 'name' },
];

const MAP_LIMIT = 3000;
const IMPORT_MAX_ROWS = 2000;

export function toDealerDTO(dealer) {
  const point = fromPoint(dealer.location);
  return {
    id: String(dealer._id),
    code: dealer.code,
    name: dealer.name,
    type: dealer.type,
    status: dealer.status,
    brands: dealer.brands ?? [],
    contactName: dealer.contactName ?? '',
    phone: dealer.phone ? formatPhone(dealer.phone) : null,
    email: dealer.email ?? '',
    gstin: dealer.gstin ?? '',
    address: dealer.address ?? '',
    area: dealer.area ?? '',
    city: dealer.city ?? '',
    state: dealer.state ?? '',
    pincode: dealer.pincode ?? '',
    lat: point?.lat ?? null,
    lng: point?.lng ?? null,
    locationSource: dealer.locationSource ?? null,
    locationApprox: dealer.locationSource === LOCATION_SOURCES.ADDRESS,
    locationSetAt: dealer.locationSetAt ?? null,
    assignedTo: (dealer.assignedTo ?? []).map(personRef),
    team: personRef(dealer.team),
    visitFrequency: dealer.visitFrequency,
    notes: dealer.notes ?? '',
    photoId: dealer.photo ? String(dealer.photo) : null,
    lastVisitAt: dealer.lastVisitAt ?? null,
    visitCount: dealer.visitCount ?? 0,
    createdAt: dealer.createdAt,
  };
}

function listFilter(actor, query) {
  const and = [dealerScopeFilter(actor)];
  if (query.status) and.push({ status: query.status });
  else and.push({ status: { $ne: DEALER_STATUSES.INACTIVE } });
  if (query.type) and.push({ type: query.type });
  if (query.assignedTo) and.push({ assignedTo: query.assignedTo });
  if (query.brand) and.push({ brands: query.brand });
  if (query.city) and.push({ city: new RegExp(`^${escapeRegex(query.city)}$`, 'i') });
  if (query.noLocation) and.push({ location: { $exists: false } });
  if (query.q) {
    const pattern = new RegExp(escapeRegex(query.q), 'i');
    and.push({
      $or: [
        { name: pattern },
        { code: pattern },
        { area: pattern },
        { city: pattern },
        { contactName: pattern },
        // Phones are stored as +91…; 4 or more digits match anywhere in the number.
        ...(/^[\d\s+-]{4,}$/.test(query.q) ? [{ phone: new RegExp(query.q.replace(/\D/g, '')) }] : []),
      ],
    });
  }
  return { $and: and };
}

/** Mongo sort for a DEALER_SORTS value: "city" -> { city: 1, name: 1 }, "-city" -> { city: -1, name: 1 }. */
function sortFor(sort = 'name') {
  const desc = sort.startsWith('-');
  const fields = DEALER_SORT_FIELDS[sort.replace(/^-/, '')] ?? DEALER_SORT_FIELDS.name;
  return Object.fromEntries(
    Object.entries(fields).map(([field, order], index) => [field, index === 0 && desc ? -order : order]),
  );
}

/**
 * Dealers in scope. `view: 'map'` returns every match (up to MAP_LIMIT) with no paging, for maps
 * and pickers. With `near` ({lat, lng}) results are sorted by distance and carry `distanceM`.
 * Also counts matches per type (`typeCounts`), ignoring the type filter, for the type tabs.
 */
export async function listDealers(actor, query) {
  const filter = listFilter(actor, query);
  const isMap = query.view === 'map';
  const [total, cities, typeCounts] = await Promise.all([
    Dealer.countDocuments(filter),
    Dealer.distinct('city', dealerScopeFilter(actor)),
    Promise.all(
      Object.values(DEALER_TYPES).map(async (type) => [
        type,
        await Dealer.countDocuments(listFilter(actor, { ...query, type })),
      ]),
    ).then(Object.fromEntries),
  ]);
  const cursor = Dealer.find(filter)
    .sort(isMap ? { name: 1 } : sortFor(query.sort))
    .populate(DEALER_POPULATE)
    .lean({ virtuals: false });
  if (isMap) cursor.limit(MAP_LIMIT);
  else cursor.skip(skipFor(query)).limit(query.limit);
  let dealers = (await cursor).map(toDealerDTO);

  if (Number.isFinite(query.lat) && Number.isFinite(query.lng)) {
    const here = { lat: query.lat, lng: query.lng };
    dealers = dealers
      .map((dealer) => ({
        ...dealer,
        distanceM: dealer.lat === null ? null : Math.round(distanceM(here, dealer)),
      }))
      .sort((a, b) => (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity));
  }
  return {
    dealers,
    cities: cities.filter(Boolean).sort((a, b) => a.localeCompare(b)),
    pagination: isMap ? null : paginationMeta(query, total),
    total,
    typeCounts,
  };
}

/** One dealer with its last visits and counts. */
export async function getDealer(actor, id) {
  const dealer = await Dealer.findById(id).populate(DEALER_POPULATE).lean();
  assertInScope(actor, dealer, 'Dealer');
  const today = istDay();
  const [visits, next, counts] = await Promise.all([
    // Past and today's visits, newest first.
    Visit.find({
      dealer: dealer._id,
      status: { $ne: VISIT_STATUSES.CANCELLED },
      plannedDate: { $lte: today },
    })
      .sort({ plannedDate: -1, createdAt: -1 })
      .limit(15)
      .populate('assignedTo', 'name')
      .lean(),
    Visit.findOne({ dealer: dealer._id, status: VISIT_STATUSES.PLANNED, plannedDate: { $gt: today } })
      .sort({ plannedDate: 1 })
      .populate('assignedTo', 'name')
      .lean(),
    Visit.aggregate([{ $match: { dealer: dealer._id } }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);
  return {
    ...toDealerDTO(dealer),
    nextVisit: next
      ? { id: String(next._id), plannedDate: next.plannedDate, assignedTo: personRef(next.assignedTo) }
      : null,
    visits: visits.map((visit) => ({
      id: String(visit._id),
      plannedDate: visit.plannedDate,
      status: visit.status,
      purpose: visit.purpose,
      assignedTo: personRef(visit.assignedTo),
      checkInAt: visit.checkIn?.at ?? null,
      checkOutAt: visit.checkOut?.at ?? null,
      far: Boolean(visit.checkIn?.far),
      feedback: visit.feedback?.said || visit.feedback?.needs ? visit.feedback : null,
    })),
    visitCounts: Object.fromEntries(counts.map((row) => [row._id, row.count])),
    today,
  };
}

/** The executives (in the actor's scope) a dealer is assigned to, checked. */
async function resolveExecutives(actor, ids) {
  if (!ids?.length) return [];
  const unique = [...new Set(ids.map(String))];
  const people = await listFieldPeople(actor, { ids: unique });
  if (people.length !== unique.length) {
    throw ApiError.badRequest('Pick field executives from your own teams', {
      code: 'EXECUTIVE_OUT_OF_SCOPE',
    });
  }
  return unique.map((id) => people.find((person) => String(person._id) === id));
}

/** Team and region follow the first executive, else whoever is adding it. */
function placementFor(actor, executives) {
  const first = executives[0];
  return {
    team: first ? (first.team?._id ?? first.team ?? null) : (actor.teamId ?? null),
    region: first ? (first.region ?? null) : (actor.regionId ?? null),
  };
}

async function assertCodeFree(code, exceptId) {
  const taken = await Dealer.exists({ code, ...(exceptId && { _id: { $ne: exceptId } }) });
  if (taken) throw ApiError.conflict(`Dealer code ${code} is already used`, { code: 'DEALER_CODE_TAKEN' });
}

function contactFields(body) {
  const fields = {};
  for (const key of [
    'name',
    'type',
    'contactName',
    'email',
    'gstin',
    'address',
    'area',
    'city',
    'state',
    'pincode',
    'notes',
    'visitFrequency',
  ]) {
    if (body[key] !== undefined) fields[key] = body[key];
  }
  if (body.brands !== undefined) fields.brands = body.brands;
  if (body.phone !== undefined) {
    if (!body.phone) fields.phone = null;
    else {
      fields.phone = normalizePhone(body.phone);
      if (!fields.phone)
        throw ApiError.badRequest('Enter a valid phone number', {
          code: 'VALIDATION_ERROR',
          details: [{ field: 'phone', message: 'Enter a valid phone number' }],
        });
    }
  }
  return fields;
}

async function claimPhoto(actor, photoId, dealerId) {
  if (!photoId) return null;
  const photo = await VisitPhoto.findOneAndUpdate(
    { _id: photoId, uploadedBy: actor.id, visit: null, dealer: null },
    { $set: { dealer: dealerId } },
    { returnDocument: 'after' },
  );
  if (!photo)
    throw ApiError.badRequest('That photo can’t be used. Take a new one.', { code: 'PHOTO_INVALID' });
  return photo._id;
}

/**
 * Adds a dealer. Managers choose everything. A field executive (without visit.manage) adds a
 * "new shop" for themselves, located where they stand.
 */
export async function createDealer(actor, body) {
  const manager = canManage(actor);
  const fields = contactFields(body);

  let executives;
  let status;
  let location;
  let locationSource;
  if (manager) {
    executives = await resolveExecutives(actor, body.assignedTo);
    status = body.status ?? DEALER_STATUSES.ACTIVE;
    location = toPoint(body.lat, body.lng);
    locationSource = location ? LOCATION_SOURCES.MANUAL : undefined;
  } else {
    if (!Number.isFinite(body.lat) || !Number.isFinite(body.lng)) {
      throw ApiError.badRequest('Turn on location to add a shop where you are', {
        code: 'LOCATION_REQUIRED',
      });
    }
    executives = [await User.findById(actor.id).select('name team region').lean()];
    status = DEALER_STATUSES.PROSPECT;
    location = toPoint(body.lat, body.lng);
    locationSource = LOCATION_SOURCES.FIELD;
  }

  let code = manager && body.code ? body.code : null;
  if (code) await assertCodeFree(code);
  else code = dealerCode(await nextSequence('dealer'));

  const dealer = await Dealer.create({
    ...fields,
    code,
    status,
    type: fields.type ?? DEALER_TYPES.PARTNER,
    location,
    locationSource,
    locationSetAt: location ? new Date() : null,
    locationSetBy: location ? actor.id : null,
    assignedTo: executives.map((person) => person._id),
    ...placementFor(actor, executives),
    createdBy: actor.id,
  });
  const photo = await claimPhoto(actor, body.photoId, dealer._id);
  if (photo) await Dealer.updateOne({ _id: dealer._id }, { $set: { photo } });
  return getDealer(actor, dealer._id);
}

export async function updateDealer(actor, id, body) {
  const dealer = await Dealer.findById(id).lean();
  assertInScope(actor, dealer, 'Dealer');
  const set = contactFields(body);
  const unset = {};

  if (body.code !== undefined && body.code !== dealer.code) {
    await assertCodeFree(body.code, dealer._id);
    set.code = body.code;
  }
  if (body.status !== undefined) set.status = body.status;
  if (body.assignedTo !== undefined) {
    const executives = await resolveExecutives(actor, body.assignedTo);
    set.assignedTo = executives.map((person) => person._id);
    Object.assign(set, placementFor(actor, executives));
  }
  if (body.lat !== undefined || body.lng !== undefined) {
    if (!Number.isFinite(body.lat) || !Number.isFinite(body.lng)) {
      unset.location = 1;
      unset.locationSource = 1;
      set.locationSetAt = null;
      set.locationSetBy = null;
    } else {
      set.location = toPoint(body.lat, body.lng);
      set.locationSource = LOCATION_SOURCES.MANUAL;
      set.locationSetAt = new Date();
      set.locationSetBy = actor.id;
    }
  }
  await Dealer.updateOne(
    { _id: dealer._id },
    { $set: set, ...(Object.keys(unset).length > 0 && { $unset: unset }) },
  );
  return getDealer(actor, dealer._id);
}

// ---- CSV import ---------------------------------------------------------------------------

const TYPE_WORDS = {
  partner: DEALER_TYPES.PARTNER,
  dealer: DEALER_TYPES.PARTNER,
  retailer: DEALER_TYPES.PARTNER,
  exclusive: DEALER_TYPES.EXCLUSIVE,
  'exclusive partner': DEALER_TYPES.EXCLUSIVE,
  'exclusive dealer': DEALER_TYPES.EXCLUSIVE,
};
const STATUS_WORDS = {
  active: DEALER_STATUSES.ACTIVE,
  prospect: DEALER_STATUSES.PROSPECT,
  new: DEALER_STATUSES.PROSPECT,
  inactive: DEALER_STATUSES.INACTIVE,
};

/** "28.61,77.20", or a Google Maps link containing "@28.61,77.20" or "q=28.61,77.20". */
export function parseCoordinates(text) {
  if (!text) return null;
  const match = /(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/.exec(String(text));
  if (!match) return null;
  const lat = Number(match[1]);
  const lng = Number(match[2]);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

/**
 * Checks (and with `apply`, saves) dealer rows from a spreadsheet. A row whose code matches an
 * existing dealer updates it; others are added. Executives are matched by email.
 */
export async function importDealers(actor, { rows, apply }) {
  if (rows.length > IMPORT_MAX_ROWS) {
    throw ApiError.badRequest(`Import up to ${IMPORT_MAX_ROWS} rows at a time`, { code: 'IMPORT_TOO_LARGE' });
  }
  const people = await listFieldPeople(actor);
  const peopleByEmail = new Map();
  const emails = await User.find({ _id: { $in: people.map((p) => p._id) } }, 'email').lean();
  for (const user of emails)
    peopleByEmail.set(
      user.email.toLowerCase(),
      people.find((p) => String(p._id) === String(user._id)),
    );
  const peopleByName = new Map(people.map((person) => [person.name.toLowerCase(), person]));

  const codes = rows.map((row) => row.code).filter(Boolean);
  const existing = new Map(
    (await Dealer.find({ code: { $in: codes } }).lean()).map((dealer) => [dealer.code, dealer]),
  );

  const errors = [];
  const ready = [];
  const seenCodes = new Set();
  rows.forEach((row, index) => {
    const line = index + 2; // row 1 is the header
    const problems = [];
    if (!row.name) problems.push('name is missing');
    const type = row.type
      ? TYPE_WORDS[row.type.trim().toLowerCase().replace(/\s+/g, ' ')]
      : DEALER_TYPES.PARTNER;
    if (!type) problems.push(`type "${row.type}" should be Partner or Exclusive partner`);
    const status = row.status ? STATUS_WORDS[row.status.toLowerCase()] : DEALER_STATUSES.ACTIVE;
    if (!status) problems.push(`status "${row.status}" should be Active, Prospect or Inactive`);
    const phone = row.phone ? normalizePhone(row.phone) : null;
    if (row.phone && !phone) problems.push(`phone "${row.phone}" is not valid`);
    const brands = (row.brands ?? '')
      .split(/[,;/]/)
      .map((brand) => brand.trim().toLowerCase())
      .filter(Boolean);
    const badBrand = brands.find((brand) => !LEAD_BRAND_KEYS.includes(brand));
    if (badBrand) problems.push(`brand "${badBrand}" is not one of ${LEAD_BRAND_KEYS.join(', ')}`);
    let point = null;
    if (row.lat || row.lng) point = parseCoordinates(`${row.lat},${row.lng}`);
    else if (row.location) point = parseCoordinates(row.location);
    if ((row.lat || row.lng || row.location) && !point)
      problems.push('location is not "latitude, longitude"');
    const executives = [];
    for (const who of (row.executive ?? '')
      .split(/[;,]/)
      .map((value) => value.trim())
      .filter(Boolean)) {
      const person = peopleByEmail.get(who.toLowerCase()) ?? peopleByName.get(who.toLowerCase());
      if (person) executives.push(person);
      else problems.push(`executive "${who}" is not a field executive in your teams`);
    }
    if (row.code) {
      if (seenCodes.has(row.code)) problems.push(`code ${row.code} appears twice`);
      seenCodes.add(row.code);
      const match = existing.get(row.code);
      if (match && !assertSafe(actor, match))
        problems.push(`code ${row.code} belongs to a dealer outside your teams`);
    }

    if (problems.length > 0) {
      errors.push({ row: line, name: row.name || '', message: problems.join('; ') });
      return;
    }
    ready.push({
      row,
      type,
      status,
      phone,
      brands,
      point,
      executives,
      existing: row.code ? existing.get(row.code) : null,
    });
  });

  const summary = {
    rows: rows.length,
    create: ready.filter((item) => !item.existing).length,
    update: ready.filter((item) => item.existing).length,
    withLocation: ready.filter((item) => item.point).length,
    errors,
    applied: false,
  };
  if (!apply || errors.length > 0) return summary;

  const newOnes = ready.filter((item) => !item.existing);
  let number = newOnes.length > 0 ? await nextSequence('dealer', newOnes.length) : 0;
  const operations = ready.map((item) => {
    const { row } = item;
    const fields = {
      name: row.name,
      type: item.type,
      status: item.status,
      brands: item.brands,
      contactName: row.contactName ?? '',
      phone: item.phone,
      email: (row.email ?? '').toLowerCase(),
      gstin: (row.gstin ?? '').toUpperCase(),
      address: row.address ?? '',
      area: row.area ?? '',
      city: row.city ?? '',
      state: row.state ?? '',
      pincode: row.pincode ?? '',
    };
    if (item.point) {
      Object.assign(fields, {
        location: toPoint(item.point.lat, item.point.lng),
        locationSource: LOCATION_SOURCES.IMPORT,
        locationSetAt: new Date(),
        locationSetBy: actor.id,
      });
    }
    if (item.executives.length > 0 || !item.existing) {
      fields.assignedTo = item.executives.map((person) => person._id);
      Object.assign(fields, placementFor(actor, item.executives));
    }
    if (item.existing) return { updateOne: { filter: { _id: item.existing._id }, update: { $set: fields } } };
    const code = row.code || dealerCode(number++);
    return { insertOne: { document: { ...fields, code, createdBy: actor.id } } };
  });
  if (operations.length > 0) await Dealer.bulkWrite(operations, { ordered: false });
  return { ...summary, applied: true };
}

/** Whether an existing dealer (matched by code) is one the actor may change. */
function assertSafe(actor, dealer) {
  try {
    assertInScope(actor, dealer, 'Dealer');
    return true;
  } catch {
    return false;
  }
}

/** Dealers an executive is assigned to, for pickers ("my shops"). */
export async function dealersOf(actor, userId) {
  const dealers = await Dealer.find({
    $and: [dealerScopeFilter(actor), { assignedTo: userId, status: { $ne: DEALER_STATUSES.INACTIVE } }],
  })
    .sort({ name: 1 })
    .lean();
  return dealers.map(toDealerDTO);
}
