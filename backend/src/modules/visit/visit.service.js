/**
 * Field visits: My day (start / end the working day, GPS trail), check-in with a live photo and
 * location, feedback, check-out; scheduling, cancelling and moving visits; lists and the team map.
 */
import { LEAD_BRANDS } from '#constants/leads.js';
import { PERMISSIONS } from '#constants/permissions.js';
import {
  BEAT_PLAN_STATUSES,
  BEAT_PLAN_STATUS_INFO,
  DEALER_STATUSES,
  DEALER_STATUS_INFO,
  DEALER_TYPE_INFO,
  INSPECTION_OUTCOMES,
  LOCATION_SOURCES,
  MAX_STOPS_PER_DAY,
  MAX_USABLE_ACCURACY_M,
  SCHEDULE_AHEAD_DAYS,
  VISIT_FREQUENCIES,
  VISIT_KINDS,
  VISIT_PURPOSES,
  VISIT_SOURCES,
  VISIT_STATUSES,
  VISIT_STATUS_INFO,
  WEEKDAY_INFO,
} from '#constants/visits.js';
import {
  afterTicketCheckIn,
  afterTicketReported,
  assertInspectionReady,
} from '#modules/service/ticket-visit.service.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { User } from '#modules/user/user.model.js';
import { hasPermission, isInScope } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { formatPhone } from '#utils/phone.js';
import { BeatPlan } from './beat-plan.model.js';
import { Dealer, fromPoint, toPoint } from './dealer.model.js';
import { generatePlanVisits } from './visit-jobs.js';
import {
  VISIT_SCOPE_FIELDS,
  addDays,
  canDoField,
  canManage,
  cleanFix,
  dealerInScope,
  distanceM,
  inScope,
  istDay,
  listFieldPeople,
  personRef,
  resolveAssignee,
  trailKm,
} from './visit.helpers.js';
import { LocationPing, Visit, VisitPhoto, WorkDay } from './visit.model.js';
import { getVisitSettings } from './visit-settings.model.js';

const MAX_RANGE_DAYS = 62;
const LIST_LIMIT = 500;
const TRAIL_MAX_POINTS = 400;

const dayLabel = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const prettyDay = (day) => (day === istDay() ? 'today' : dayLabel.format(new Date(`${day}T00:00:00Z`)));

// ---- Shapes sent to the app ---------------------------------------------------------------

function dealerSummary(dealer) {
  if (!dealer || typeof dealer !== 'object' || !('name' in dealer)) return null;
  const point = fromPoint(dealer.location);
  return {
    id: String(dealer._id),
    code: dealer.code,
    name: dealer.name,
    type: dealer.type,
    status: dealer.status,
    contactName: dealer.contactName ?? '',
    phone: dealer.phone ? formatPhone(dealer.phone) : null,
    address: dealer.address ?? '',
    area: dealer.area ?? '',
    city: dealer.city ?? '',
    lat: point?.lat ?? null,
    lng: point?.lng ?? null,
    locationApprox: dealer.locationSource === LOCATION_SOURCES.ADDRESS,
  };
}

/** A store that isn't a dealer yet, in the same shape (no code, contact or pin). */
function storeSummary(store) {
  if (!store?.name) return null;
  return {
    id: null,
    code: '',
    name: store.name,
    type: null,
    status: null,
    contactName: '',
    phone: null,
    address: '',
    area: '',
    city: store.city ?? '',
    lat: null,
    lng: null,
    newStore: true,
  };
}

/**
 * A ticket visit in the shop's shape, so lists, maps and emails show it: the customer's name and
 * city (never their contacts), and the ticket number.
 */
function customerSummary(visit) {
  const customer = visit.customer && typeof visit.customer === 'object' ? visit.customer : null;
  const ticket = visit.ticket && typeof visit.ticket === 'object' ? visit.ticket : null;
  return {
    id: null,
    code: ticket?.number ?? '',
    name: customer?.name ?? 'Customer',
    type: null,
    status: null,
    contactName: '',
    phone: null,
    address: '',
    area: '',
    city: customer?.city ?? '',
    lat: null,
    lng: null,
    customerVisit: true,
  };
}

/** The shop's name for messages, whether it's a dealer (populated) or a new store. */
const shopName = (visit, fallback = 'the shop') =>
  visit.dealer?.name ?? visit.store?.name ?? (visit.kind === VISIT_KINDS.TICKET ? 'the customer' : fallback);

const minutesBetween = (from, to) =>
  from && to ? Math.max(0, Math.round((new Date(to) - new Date(from)) / 60_000)) : null;

function fix(part) {
  if (!part?.at) return null;
  return {
    at: part.at,
    deviceAt: part.deviceAt ?? null,
    lat: part.lat ?? null,
    lng: part.lng ?? null,
    accuracyM: part.accuracyM ?? null,
  };
}

export function toVisitDTO(visit, settings) {
  const minutes = minutesBetween(visit.checkIn?.at, visit.checkOut?.at);
  const autoClosed = Boolean(visit.checkOut?.auto);
  return {
    id: String(visit._id),
    plannedDate: visit.plannedDate,
    status: visit.status,
    source: visit.source,
    purpose: visit.purpose,
    note: visit.note ?? '',
    order: visit.order ?? 0,
    kind: visit.kind ?? VISIT_KINDS.SHOP,
    ticket:
      visit.kind === VISIT_KINDS.TICKET && visit.ticket
        ? { id: String(visit.ticket._id ?? visit.ticket), number: visit.ticket.number ?? '' }
        : null,
    inspection:
      visit.kind === VISIT_KINDS.TICKET
        ? {
            outcome: visit.inspection?.outcome ?? null,
            reportedAt: visit.inspection?.reportedAt ?? null,
          }
        : null,
    assignedTo: personRef(visit.assignedTo),
    team: personRef(visit.team),
    dealer:
      visit.kind === VISIT_KINDS.TICKET
        ? customerSummary(visit)
        : (dealerSummary(visit.dealer) ??
          storeSummary(visit.store) ?? { id: visit.dealer ? String(visit.dealer) : null, name: 'Shop' }),
    checkIn: visit.checkIn?.at
      ? {
          ...fix(visit.checkIn),
          distanceM: visit.checkIn.distanceM ?? null,
          far: Boolean(visit.checkIn.far),
          photoId: visit.checkIn.photo ? String(visit.checkIn.photo) : null,
          setShopLocation: Boolean(visit.checkIn.setShopLocation),
        }
      : null,
    checkOut: visit.checkOut?.at ? { ...fix(visit.checkOut), auto: autoClosed } : null,
    minutes,
    short: minutes !== null && !autoClosed && Boolean(settings) && minutes < settings.shortVisitMinutes,
    feedback: {
      said: visit.feedback?.said ?? '',
      needs: visit.feedback?.needs ?? '',
      support: visit.feedback?.support ?? '',
      suggestions: visit.feedback?.suggestions ?? '',
      updatedAt: visit.feedback?.updatedAt ?? null,
    },
    cancelledReason: visit.cancelledReason ?? '',
    createdBy: personRef(visit.createdBy),
    createdAt: visit.createdAt,
  };
}

function toWorkDayDTO(workDay) {
  if (!workDay?.start?.at) return null;
  return {
    id: String(workDay._id),
    day: workDay.day,
    start: fix(workDay.start),
    end: workDay.end?.at ? { ...fix(workDay.end), auto: Boolean(workDay.end.auto) } : null,
    distanceKm: Math.round((workDay.distanceKm ?? 0) * 10) / 10,
    lastPing: workDay.lastPing?.at ? fix(workDay.lastPing) : null,
  };
}

function countByStatus(visits) {
  const counts = { total: 0, planned: 0, inProgress: 0, completed: 0, missed: 0, cancelled: 0 };
  for (const visit of visits) {
    if (visit.status === VISIT_STATUSES.CANCELLED) counts.cancelled += 1;
    else counts.total += 1;
    if (visit.status === VISIT_STATUSES.PLANNED) counts.planned += 1;
    if (visit.status === VISIT_STATUSES.IN_PROGRESS) counts.inProgress += 1;
    if (visit.status === VISIT_STATUSES.COMPLETED) counts.completed += 1;
    if (visit.status === VISIT_STATUSES.MISSED) counts.missed += 1;
  }
  return counts;
}

const VISIT_POPULATE = [
  { path: 'dealer' },
  { path: 'ticket', select: 'number' },
  { path: 'customer', select: 'name city' },
  { path: 'assignedTo', select: 'name' },
  { path: 'team', select: 'name' },
  { path: 'createdBy', select: 'name' },
];

// ---- Config --------------------------------------------------------------------------------

export async function getVisitConfig() {
  return {
    visitStatuses: VISIT_STATUS_INFO,
    inspectionOutcomes: INSPECTION_OUTCOMES,
    purposes: VISIT_PURPOSES,
    dealerTypes: DEALER_TYPE_INFO,
    dealerStatuses: DEALER_STATUS_INFO,
    planStatuses: BEAT_PLAN_STATUS_INFO,
    weekdays: WEEKDAY_INFO,
    frequencies: VISIT_FREQUENCIES,
    brands: LEAD_BRANDS.map((brand) => ({ key: brand.key, label: brand.label })),
    maxStopsPerDay: MAX_STOPS_PER_DAY,
    settings: await getVisitSettings(),
    today: istDay(),
  };
}

// ---- Reading -------------------------------------------------------------------------------

const canView = (actor) =>
  [PERMISSIONS.VISIT_VIEW, PERMISSIONS.VISIT_MANAGE].some((key) => hasPermission(actor, key));

/** A visit the actor may open: their own, or one in scope if they can view visits. */
async function loadVisit(actor, id, { populate = false } = {}) {
  const query = Visit.findById(id);
  if (populate) query.populate(VISIT_POPULATE);
  const visit = await query.lean();
  const mine = visit && String(visit.assignedTo?._id ?? visit.assignedTo) === String(actor.id);
  if (!visit || (!mine && !(canView(actor) && isInScope(actor, visit, VISIT_SCOPE_FIELDS)))) {
    throw ApiError.notFound('Visit not found');
  }
  return visit;
}

export async function getVisit(actor, id) {
  const visit = await loadVisit(actor, id, { populate: true });
  const settings = await getVisitSettings();
  return toVisitDTO(visit, settings);
}

/** Visits in scope between two days (inclusive), with totals for the tiles above the list. */
export async function listVisits(actor, query) {
  const from = query.from ?? istDay();
  const to = query.to ?? from;
  if (to < from) throw ApiError.badRequest('The end date is before the start date', { code: 'BAD_RANGE' });
  if (to > addDays(from, MAX_RANGE_DAYS)) {
    throw ApiError.badRequest(`Pick ${MAX_RANGE_DAYS} days or fewer`, { code: 'RANGE_TOO_LONG' });
  }

  const base = [{ plannedDate: { $gte: from, $lte: to } }];
  if (query.assignedTo) base.push({ assignedTo: query.assignedTo });
  if (query.team) base.push({ team: query.team });
  if (query.dealer) base.push({ dealer: query.dealer });
  const baseFilter = inScope(actor, { $and: base });

  const narrowed = [...base];
  if (query.status) narrowed.push({ status: query.status });
  if (query.flag === 'far') narrowed.push({ 'checkIn.far': true });
  if (query.flag === 'new_location') narrowed.push({ 'checkIn.setShopLocation': true });

  const settings = await getVisitSettings();
  const [all, visits] = await Promise.all([
    Visit.find(baseFilter, 'status assignedTo checkIn.at checkIn.far checkOut.at checkOut.auto').lean(),
    Visit.find(inScope(actor, { $and: narrowed }))
      .sort({ plannedDate: 1, assignedTo: 1, order: 1, createdAt: 1 })
      .limit(LIST_LIMIT + 1)
      .populate(VISIT_POPULATE)
      .lean(),
  ]);

  const counts = countByStatus(all);
  const durations = all
    .filter((visit) => visit.status === VISIT_STATUSES.COMPLETED && !visit.checkOut?.auto)
    .map((visit) => minutesBetween(visit.checkIn?.at, visit.checkOut?.at))
    .filter((minutes) => minutes !== null);
  const summary = {
    ...counts,
    far: all.filter((visit) => visit.checkIn?.far).length,
    short: durations.filter((minutes) => minutes < settings.shortVisitMinutes).length,
    avgMinutes:
      durations.length > 0
        ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length)
        : null,
    people: new Set(all.map((visit) => String(visit.assignedTo))).size,
    // Share of the visits that were due (not cancelled, day passed or done) that actually happened.
    doneRate:
      counts.completed + counts.missed > 0
        ? Math.round((counts.completed / (counts.completed + counts.missed)) * 100)
        : null,
  };
  return {
    from,
    to,
    visits: visits.slice(0, LIST_LIMIT).map((visit) => toVisitDTO(visit, settings)),
    truncated: visits.length > LIST_LIMIT,
    summary,
  };
}

// ---- My day ---------------------------------------------------------------------------------

/** Today for the signed-in executive: their visits (from the beat plan and added ones) and day. */
export async function getMyDay(actor) {
  const today = istDay();
  await generatePlanVisits({ userId: actor.id, fromDay: today, days: 1 });
  const [workDay, visits, settings, upcoming, plan] = await Promise.all([
    WorkDay.findOne({ user: actor.id, day: today }).lean(),
    Visit.find({ assignedTo: actor.id, plannedDate: today })
      .sort({ order: 1, createdAt: 1 })
      .populate(VISIT_POPULATE)
      .lean(),
    getVisitSettings(),
    Visit.countDocuments({
      assignedTo: actor.id,
      plannedDate: { $gt: today, $lte: addDays(today, 6) },
      status: VISIT_STATUSES.PLANNED,
    }),
    BeatPlan.findOne({ assignedTo: actor.id, status: BEAT_PLAN_STATUSES.ACTIVE }, 'version').lean(),
  ]);
  return {
    day: today,
    workDay: toWorkDayDTO(workDay),
    visits: visits.map((visit) => toVisitDTO(visit, settings)),
    stats: countByStatus(visits),
    upcoming,
    hasPlan: Boolean(plan),
    settings,
  };
}

async function ensureWorkDay(actor, position, deviceAt) {
  const me = await User.findById(actor.id).select('team region').lean();
  return WorkDay.findOneAndUpdate(
    { user: actor.id, day: istDay() },
    {
      $setOnInsert: {
        team: me?.team ?? null,
        region: me?.region ?? null,
        start: { at: new Date(), deviceAt: deviceAt ?? null, ...(position ?? {}) },
      },
    },
    { upsert: true, returnDocument: 'after' },
  ).lean();
}

/** Stores GPS points for a running day and adds the distance travelled. */
async function addPings(actor, workDay, rawPoints) {
  const now = Date.now();
  const startedAt = new Date(workDay.start.at).getTime() - 10 * 60_000;
  const points = rawPoints
    .map((point) => ({ ...cleanFix(point), at: point.at ? new Date(point.at) : new Date(now) }))
    .filter(
      (point) =>
        Number.isFinite(point.lat) &&
        point.at.getTime() <= now + 2 * 60_000 &&
        point.at.getTime() >= startedAt,
    )
    .sort((a, b) => a.at - b.at);
  if (points.length === 0) return;

  await LocationPing.insertMany(points.map((point) => ({ user: actor.id, workDay: workDay._id, ...point })));
  const previous = workDay.lastPing?.at ? workDay.lastPing : null;
  const fresh = previous ? points.filter((point) => point.at > new Date(previous.at)) : points;
  if (fresh.length === 0) return;
  const { km } = trailKm(fresh, previous);
  const last = fresh.at(-1);
  await WorkDay.updateOne(
    { _id: workDay._id },
    {
      $inc: { distanceKm: km },
      $set: { lastPing: { at: last.at, lat: last.lat, lng: last.lng, accuracyM: last.accuracyM } },
    },
  );
}

export async function startDay(actor, body) {
  const position = cleanFix(body);
  let workDay = await ensureWorkDay(actor, position, body.deviceAt);
  if (workDay.end?.at) {
    // Ended by mistake (or going out again): carry on with the same day.
    workDay = await WorkDay.findOneAndUpdate(
      { _id: workDay._id },
      { $set: { end: { at: null, deviceAt: null, lat: null, lng: null, accuracyM: null, auto: false } } },
      { returnDocument: 'after' },
    ).lean();
  }
  if (position) await addPings(actor, workDay, [{ ...position, at: new Date() }]);
  return getMyDay(actor);
}

export async function endDay(actor, body) {
  const workDay = await WorkDay.findOne({ user: actor.id, day: istDay() }).lean();
  if (!workDay?.start?.at) throw ApiError.badRequest('Start your day first', { code: 'DAY_NOT_STARTED' });
  if (workDay.end?.at) return getMyDay(actor);
  const open = await Visit.findOne({ assignedTo: actor.id, status: VISIT_STATUSES.IN_PROGRESS })
    .populate('dealer', 'name')
    .lean();
  if (open) throw ApiError.conflict(`Check out of ${shopName(open)} first`, { code: 'VISIT_OPEN' });

  const position = cleanFix(body);
  if (position) await addPings(actor, workDay, [{ ...position, at: new Date() }]);
  const points = await LocationPing.find({ workDay: workDay._id }).sort({ at: 1 }).lean();
  await WorkDay.updateOne(
    { _id: workDay._id },
    {
      $set: {
        end: { at: new Date(), deviceAt: body.deviceAt ?? null, ...(position ?? {}), auto: false },
        distanceKm: trailKm(points).km,
      },
    },
  );
  return getMyDay(actor);
}

/** GPS points sent by the app every few minutes while a day is running. */
export async function recordPings(actor, { points }) {
  const workDay = await WorkDay.findOne({ user: actor.id, day: istDay(), 'end.at': null }).lean();
  if (!workDay?.start?.at) return { tracking: false };
  await addPings(actor, workDay, points);
  return { tracking: true };
}

// ---- One visit ------------------------------------------------------------------------------

const STATUS_PROBLEMS = {
  [VISIT_STATUSES.IN_PROGRESS]: 'You are already checked in here',
  [VISIT_STATUSES.COMPLETED]: 'This visit is already done',
  [VISIT_STATUSES.MISSED]: 'This visit was missed',
  [VISIT_STATUSES.CANCELLED]: 'This visit was cancelled',
  [VISIT_STATUSES.PLANNED]: 'You haven’t checked in yet',
};

async function myVisit(actor, id) {
  const visit = await Visit.findById(id).lean();
  if (!visit || String(visit.assignedTo) !== String(actor.id)) throw ApiError.notFound('Visit not found');
  return visit;
}

/**
 * Check in at the shop: a live photo, the GPS position and the time. Flags it when the phone is
 * further than the allowed radius from the shop. A shop without a saved location (or with only a
 * rough one from its address) gets this one.
 */
export async function checkIn(actor, id, body) {
  const visit = await myVisit(actor, id);
  if (visit.status !== VISIT_STATUSES.PLANNED) {
    throw ApiError.conflict(STATUS_PROBLEMS[visit.status], { code: 'VISIT_STATUS' });
  }
  if (visit.plannedDate !== istDay()) {
    throw ApiError.badRequest('You can only check in to today’s visits', { code: 'VISIT_NOT_TODAY' });
  }
  const open = await Visit.findOne({ assignedTo: actor.id, status: VISIT_STATUSES.IN_PROGRESS })
    .populate('dealer', 'name')
    .lean();
  if (open)
    throw ApiError.conflict(`Check out of ${shopName(open, 'your last shop')} first`, {
      code: 'VISIT_OPEN',
    });

  const position = cleanFix(body);
  const photo = await VisitPhoto.findOne({
    _id: body.photoId,
    uploadedBy: actor.id,
    visit: null,
    dealer: null,
  }).lean();
  if (!photo) throw ApiError.badRequest('Take a photo at the shop to check in', { code: 'PHOTO_REQUIRED' });

  const workDay = await ensureWorkDay(actor, position, body.deviceAt);
  const [dealer, settings] = await Promise.all([Dealer.findById(visit.dealer).lean(), getVisitSettings()]);
  // A rough spot from the address is not the shop: no distance check, and this check-in replaces it.
  const approx = dealer?.locationSource === LOCATION_SOURCES.ADDRESS;
  const shop = approx ? null : fromPoint(dealer?.location);
  let distance = null;
  let far = false;
  let setShopLocation = false;
  if (shop) {
    distance = Math.round(distanceM(shop, position));
    far = distance > settings.checkInRadiusM;
  } else if (
    dealer &&
    (!Number.isFinite(position.accuracyM) || position.accuracyM <= MAX_USABLE_ACCURACY_M)
  ) {
    setShopLocation = true;
  }

  const now = new Date();
  const updated = await Visit.findOneAndUpdate(
    { _id: visit._id, status: VISIT_STATUSES.PLANNED },
    {
      $set: {
        status: VISIT_STATUSES.IN_PROGRESS,
        checkIn: {
          at: now,
          deviceAt: body.deviceAt ?? null,
          ...position,
          distanceM: distance,
          far,
          photo: photo._id,
          setShopLocation,
        },
      },
    },
    { returnDocument: 'after' },
  );
  if (!updated)
    throw ApiError.conflict('This visit just changed. Refresh and try again.', { code: 'VISIT_STATUS' });

  await VisitPhoto.updateOne({ _id: photo._id }, { $set: { visit: visit._id, dealer: visit.dealer } });
  if (visit.kind === VISIT_KINDS.TICKET) await afterTicketCheckIn(visit, actor);
  if (setShopLocation) {
    await Dealer.updateOne(
      {
        _id: dealer._id,
        $or: [{ location: { $exists: false } }, { locationSource: LOCATION_SOURCES.ADDRESS }],
      },
      {
        $set: {
          location: toPoint(position.lat, position.lng),
          locationSource: LOCATION_SOURCES.CHECK_IN,
          locationSetAt: now,
          locationSetBy: actor.id,
        },
      },
    );
  }
  await addPings(actor, workDay, [{ ...position, at: now }]);
  return getVisit(actor, visit._id);
}

function feedbackSet(feedback) {
  const set = {};
  for (const key of ['said', 'needs', 'support', 'suggestions']) {
    if (feedback?.[key] !== undefined) set[`feedback.${key}`] = feedback[key];
  }
  if (Object.keys(set).length > 0) set['feedback.updatedAt'] = new Date();
  return set;
}

export async function checkOut(actor, id, body) {
  const visit = await myVisit(actor, id);
  if (visit.status !== VISIT_STATUSES.IN_PROGRESS) {
    throw ApiError.conflict(STATUS_PROBLEMS[visit.status], { code: 'VISIT_STATUS' });
  }
  const ticketVisit = visit.kind === VISIT_KINDS.TICKET;
  if (ticketVisit) assertInspectionReady(visit); // the report has to be complete to finish
  const position = cleanFix(body);
  const now = new Date();
  const updated = await Visit.findOneAndUpdate(
    { _id: visit._id, status: VISIT_STATUSES.IN_PROGRESS },
    {
      $set: {
        status: VISIT_STATUSES.COMPLETED,
        checkOut: { at: now, deviceAt: body.deviceAt ?? null, ...(position ?? {}), auto: false },
        ...(ticketVisit ? {} : feedbackSet(body.feedback)),
      },
    },
    { returnDocument: 'after' },
  );
  if (!updated)
    throw ApiError.conflict('This visit just changed. Refresh and try again.', { code: 'VISIT_STATUS' });
  if (visit.dealer) {
    await Dealer.updateOne({ _id: visit.dealer }, { $set: { lastVisitAt: now }, $inc: { visitCount: 1 } });
  }
  if (ticketVisit) await afterTicketReported(visit, actor);
  if (position) {
    const workDay = await WorkDay.findOne({ user: actor.id, day: istDay() }).lean();
    if (workDay && !workDay.end?.at) await addPings(actor, workDay, [{ ...position, at: now }]);
  }
  return getVisit(actor, visit._id);
}

/** What the dealer said. Saved as the executive types, during or after the visit. */
export async function saveFeedback(actor, id, feedback) {
  const visit = await myVisit(actor, id);
  if (![VISIT_STATUSES.IN_PROGRESS, VISIT_STATUSES.COMPLETED].includes(visit.status)) {
    throw ApiError.conflict('Check in first to write feedback', { code: 'VISIT_STATUS' });
  }
  await Visit.updateOne({ _id: visit._id }, { $set: feedbackSet(feedback) });
  return getVisit(actor, visit._id);
}

/** Visits the actor may change: their own (field staff) or any in scope (managers). */
async function changeableVisit(actor, id) {
  const visit = await Visit.findById(id).populate('dealer', 'name').lean();
  if (!visit) throw ApiError.notFound('Visit not found');
  const mine = String(visit.assignedTo) === String(actor.id) && canDoField(actor);
  const managed = canManage(actor) && isInScope(actor, visit, VISIT_SCOPE_FIELDS);
  if (!mine && !managed) throw ApiError.notFound('Visit not found');
  if (visit.kind === VISIT_KINDS.TICKET) {
    throw ApiError.conflict('This is a ticket visit: the service team moves or cancels it from the ticket', {
      code: 'TICKET_VISIT',
    });
  }
  return visit;
}

export async function cancelVisit(actor, id, { reason }) {
  const visit = await changeableVisit(actor, id);
  if (visit.status !== VISIT_STATUSES.PLANNED) {
    throw ApiError.conflict('Only visits that haven’t started can be cancelled', { code: 'VISIT_STATUS' });
  }
  await Visit.updateOne(
    { _id: visit._id, status: VISIT_STATUSES.PLANNED },
    {
      $set: {
        status: VISIT_STATUSES.CANCELLED,
        cancelledReason: reason,
        cancelledBy: actor.id,
        cancelledAt: new Date(),
      },
    },
  );
  if (String(visit.assignedTo) !== String(actor.id)) {
    await notify([visit.assignedTo], {
      type: NOTIFICATION_TYPES.VISIT_CANCELLED,
      title: `${actor.name} cancelled your visit to ${shopName(visit, 'a shop')}`,
      body: `${prettyDay(visit.plannedDate)}${reason ? ` · ${reason}` : ''}`,
      actor: actor.id,
      data: { visitId: String(visit._id), link: '/field' },
    });
  }
  return getVisit(actor, visit._id);
}

/** Moves a planned (or missed) visit to another day. A beat-plan visit is replaced by a new one. */
export async function rescheduleVisit(actor, id, { plannedDate }) {
  const visit = await changeableVisit(actor, id);
  if (![VISIT_STATUSES.PLANNED, VISIT_STATUSES.MISSED].includes(visit.status)) {
    throw ApiError.conflict('Only planned or missed visits can be moved', { code: 'VISIT_STATUS' });
  }
  const today = istDay();
  if (plannedDate < today) throw ApiError.badRequest('Pick today or a later day', { code: 'DATE_PAST' });
  if (plannedDate > addDays(today, SCHEDULE_AHEAD_DAYS)) {
    throw ApiError.badRequest(`Pick a day within ${SCHEDULE_AHEAD_DAYS} days`, { code: 'DATE_TOO_FAR' });
  }
  if (plannedDate === visit.plannedDate) return getVisit(actor, visit._id);
  await assertNoDuplicate(visit.assignedTo, sameShop(visit), plannedDate, visit._id);

  if (visit.source === VISIT_SOURCES.PLAN || visit.status === VISIT_STATUSES.MISSED) {
    // Keep the original (so the beat plan doesn't recreate it) and add the visit on the new day.
    if (visit.status === VISIT_STATUSES.PLANNED) {
      await Visit.updateOne(
        { _id: visit._id },
        {
          $set: {
            status: VISIT_STATUSES.CANCELLED,
            cancelledReason: `Moved to ${prettyDay(plannedDate)}`,
            cancelledBy: actor.id,
            cancelledAt: new Date(),
          },
        },
      );
    }
    const moved = await Visit.create({
      assignedTo: visit.assignedTo,
      team: visit.team,
      region: visit.region,
      dealer: visit.dealer?._id ?? null,
      store: visit.dealer ? null : visit.store,
      plannedDate,
      source: VISIT_SOURCES.MANUAL,
      purpose: visit.purpose,
      note: visit.note,
      order: visit.order,
      createdBy: actor.id,
    });
    await notifyMoved(actor, visit, plannedDate, moved._id);
    return getVisit(actor, moved._id);
  }
  await Visit.updateOne({ _id: visit._id }, { $set: { plannedDate } });
  await notifyMoved(actor, visit, plannedDate, visit._id);
  return getVisit(actor, visit._id);
}

/** Tells the executive (in the app and by email) when someone else moves their visit. */
async function notifyMoved(actor, visit, plannedDate, visitId) {
  const assignee = visit.assignedTo?._id ?? visit.assignedTo;
  if (String(assignee) === String(actor.id)) return;
  await notify([assignee], {
    type: NOTIFICATION_TYPES.VISIT_SCHEDULED,
    title: `${actor.name} moved your visit to ${shopName(visit, 'a shop')}`,
    body: `${prettyDay(visit.plannedDate)} → ${prettyDay(plannedDate)}`,
    actor: actor.id,
    data: { visitId: String(visitId), link: '/field' },
  });
}

/** A filter for visits to the same shop: the same dealer, or a new store with the same name and city. */
function sameShop(visit) {
  if (visit.dealer) return { dealer: visit.dealer._id ?? visit.dealer };
  return visit.store?.key
    ? { dealer: null, 'store.key': visit.store.key }
    : { dealer: null, 'store.name': visit.store?.name };
}

async function assertNoDuplicate(assignedTo, shop, plannedDate, exceptId) {
  const existing = await Visit.exists({
    assignedTo,
    ...shop,
    plannedDate,
    status: { $ne: VISIT_STATUSES.CANCELLED },
    ...(exceptId && { _id: { $ne: exceptId } }),
  });
  if (existing) {
    throw ApiError.conflict(`There is already a visit to this shop on ${prettyDay(plannedDate)}`, {
      code: 'VISIT_EXISTS',
    });
  }
}

/** Adds a visit by hand: for yourself (field staff) or for someone in your teams (managers). */
export async function createVisit(actor, body) {
  const person = await resolveAssignee(actor, body.assignedTo);
  const today = istDay();
  const plannedDate = body.plannedDate ?? today;
  if (plannedDate < today) throw ApiError.badRequest('Pick today or a later day', { code: 'DATE_PAST' });
  if (plannedDate > addDays(today, SCHEDULE_AHEAD_DAYS)) {
    throw ApiError.badRequest(`Pick a day within ${SCHEDULE_AHEAD_DAYS} days`, { code: 'DATE_TOO_FAR' });
  }
  const dealer = await Dealer.findById(body.dealerId).lean();
  const visible =
    dealer &&
    (dealerInScope(actor, dealer) ||
      (dealer.assignedTo ?? []).some((ref) => String(ref) === String(person._id)));
  if (!visible) throw ApiError.notFound('Dealer not found');
  if (dealer.status === DEALER_STATUSES.INACTIVE) {
    throw ApiError.badRequest(`${dealer.name} is marked inactive`, { code: 'DEALER_INACTIVE' });
  }
  await assertNoDuplicate(person._id, { dealer: dealer._id }, plannedDate);

  const visit = await Visit.create({
    assignedTo: person._id,
    team: person.team ?? null,
    region: person.region ?? null,
    dealer: dealer._id,
    plannedDate,
    source: VISIT_SOURCES.MANUAL,
    purpose: body.purpose ?? 'routine',
    note: body.note ?? '',
    order: 1000, // after the beat plan's shops
    createdBy: actor.id,
  });
  if (String(person._id) !== String(actor.id)) {
    await notify([person._id], {
      type: NOTIFICATION_TYPES.VISIT_SCHEDULED,
      title: `${actor.name} added a visit for you`,
      body: `${dealer.name} · ${prettyDay(plannedDate)}`,
      actor: actor.id,
      data: { visitId: String(visit._id), link: '/field' },
    });
  }
  return getVisit(actor, visit._id);
}

// ---- Team map -------------------------------------------------------------------------------

function thin(points, max) {
  if (points.length <= max) return points;
  const step = points.length / max;
  const kept = Array.from({ length: max }, (_, index) => points[Math.floor(index * step)]);
  kept.push(points.at(-1));
  return kept;
}

/** Where each field executive in scope is on a day: their visits, trail and last position. */
export async function teamMap(actor, { day = istDay(), assignedTo } = {}) {
  let people = await listFieldPeople(actor);
  if (assignedTo) people = people.filter((person) => String(person._id) === String(assignedTo));
  const ids = people.map((person) => person._id);
  const settings = await getVisitSettings();
  const [workDays, visits] = await Promise.all([
    WorkDay.find({ user: { $in: ids }, day }).lean(),
    Visit.find({ assignedTo: { $in: ids }, plannedDate: day, status: { $ne: VISIT_STATUSES.CANCELLED } })
      .sort({ order: 1, createdAt: 1 })
      .populate('dealer')
      .lean(),
  ]);
  const pings = workDays.length
    ? await LocationPing.find(
        {
          workDay: { $in: workDays.map((workDay) => workDay._id) },
          accuracyM: { $not: { $gt: MAX_USABLE_ACCURACY_M } },
        },
        'workDay lat lng at',
      )
        .sort({ at: 1 })
        .lean()
    : [];

  const rows = people.map((person) => {
    const id = String(person._id);
    const workDay = workDays.find((item) => String(item.user) === id);
    const theirs = visits.filter((visit) => String(visit.assignedTo) === id);
    const trail = workDay
      ? thin(
          pings.filter((ping) => String(ping.workDay) === String(workDay._id)),
          TRAIL_MAX_POINTS,
        ).map((ping) => [ping.lat, ping.lng])
      : [];
    return {
      id,
      name: person.name,
      title: person.title ?? '',
      team: personRef(person.team),
      workDay: toWorkDayDTO(workDay),
      stats: countByStatus(theirs),
      visits: theirs.map((visit) => {
        const dto = toVisitDTO(visit, settings);
        return {
          id: dto.id,
          status: dto.status,
          order: dto.order,
          dealer: dto.dealer,
          checkIn: dto.checkIn,
          checkOut: dto.checkOut,
          minutes: dto.minutes,
          short: dto.short,
        };
      }),
      trail,
    };
  });
  // Working now first, then started earlier, then not started; A to Z inside each.
  const rank = (row) => (row.workDay && !row.workDay.end ? 0 : row.workDay ? 1 : 2);
  rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return { day, people: rows, settings };
}

/** Field executives in scope (for pickers and filters). */
export async function fieldPeople(actor) {
  const people = await listFieldPeople(actor);
  return people.map((person) => ({
    id: String(person._id),
    name: person.name,
    title: person.title ?? '',
    team: personRef(person.team),
  }));
}
