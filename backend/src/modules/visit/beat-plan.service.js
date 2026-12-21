/**
 * Beat plans: each field executive's weekly route.
 *
 * An executive (or their manager) drafts the plan and sends it for approval. A manager whose
 * scope covers the executive approves it (it becomes active and its visits are created for the
 * coming days) or sends it back with a comment. Changing an active plan creates a new version;
 * the active one keeps running until the new one is approved. Nobody approves their own plan.
 */
import {
  BEAT_PLAN_STATUSES,
  DEALER_STATUSES,
  LOCATION_SOURCES,
  MAX_STOPS_PER_DAY,
  WEEKDAYS,
} from '#constants/visits.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { User } from '#modules/user/user.model.js';
import { isInScope } from '#utils/access-control.js';
import { ApiError } from '#utils/api-error.js';
import { BeatPlan } from './beat-plan.model.js';
import { Dealer, fromPoint } from './dealer.model.js';
import { generatePlanVisits, removeUpcomingPlanVisits } from './visit-jobs.js';
import {
  VISIT_SCOPE_FIELDS,
  approversFor,
  canDoField,
  canManage,
  dealerInScope,
  inScope,
  istDay,
  listFieldPeople,
  personRef,
  resolveAssignee,
} from './visit.helpers.js';

const { DRAFT, PENDING, ACTIVE, REJECTED, SUPERSEDED } = BEAT_PLAN_STATUSES;
const OPEN = [DRAFT, PENDING, REJECTED];

const PLAN_POPULATE = [
  { path: 'assignedTo', select: 'name team' },
  { path: 'createdBy', select: 'name' },
  { path: 'submittedBy', select: 'name' },
  { path: 'reviewedBy', select: 'name' },
  { path: 'team', select: 'name' },
];

function stopCounts(stops) {
  return Object.fromEntries(WEEKDAYS.map((day) => [day, stops.filter((stop) => stop.day === day).length]));
}

function toPlanSummary(plan) {
  return {
    id: String(plan._id),
    status: plan.status,
    version: plan.version,
    assignedTo: personRef(plan.assignedTo),
    team: personRef(plan.team),
    note: plan.note ?? '',
    stopCount: plan.stops.length,
    shopCount: new Set(plan.stops.map((stop) => String(stop.dealer))).size,
    perDay: stopCounts(plan.stops),
    createdBy: personRef(plan.createdBy),
    submittedBy: personRef(plan.submittedBy),
    submittedAt: plan.submittedAt,
    reviewedBy: personRef(plan.reviewedBy),
    reviewedAt: plan.reviewedAt,
    reviewComment: plan.reviewComment ?? '',
    activatedAt: plan.activatedAt,
    updatedAt: plan.updatedAt,
    previousId: plan.previous ? String(plan.previous) : null,
  };
}

const isOwner = (actor, plan) => String(plan.assignedTo?._id ?? plan.assignedTo) === String(actor.id);

/** What the actor may do with this plan (the app shows only these buttons). */
function allowedActions(actor, plan) {
  const owner = isOwner(actor, plan) && canDoField(actor);
  const manager = canManage(actor) && isInScope(actor, plan, VISIT_SCOPE_FIELDS) && !isOwner(actor, plan);
  const editor = owner || manager;
  return {
    edit: editor && [DRAFT, REJECTED].includes(plan.status),
    submit: editor && [DRAFT, REJECTED].includes(plan.status),
    withdraw: editor && plan.status === PENDING,
    discard: editor && [DRAFT, REJECTED].includes(plan.status),
    approve: manager && [PENDING, DRAFT, REJECTED].includes(plan.status),
    reject: manager && plan.status === PENDING,
    revise: editor && plan.status === ACTIVE,
  };
}

async function loadPlan(actor, id) {
  const plan = await BeatPlan.findById(id).populate(PLAN_POPULATE).lean();
  if (!plan || !(isOwner(actor, plan) || isInScope(actor, plan, VISIT_SCOPE_FIELDS))) {
    throw ApiError.notFound('Beat plan not found');
  }
  return plan;
}

function dealerStop(dealer) {
  const point = fromPoint(dealer.location);
  return {
    id: String(dealer._id),
    code: dealer.code,
    name: dealer.name,
    type: dealer.type,
    status: dealer.status,
    area: dealer.area ?? '',
    city: dealer.city ?? '',
    lat: point?.lat ?? null,
    lng: point?.lng ?? null,
    locationApprox: dealer.locationSource === LOCATION_SOURCES.ADDRESS,
  };
}

/** A plan with its shops per day, the active version it would replace, and allowed actions. */
export async function getPlan(actor, id) {
  const plan = await loadPlan(actor, id);
  const previous = plan.previous
    ? await BeatPlan.findById(plan.previous, 'stops status version').lean()
    : null;
  const dealerIds = [
    ...new Set([...plan.stops, ...(previous?.stops ?? [])].map((stop) => String(stop.dealer))),
  ];
  const dealers = new Map(
    (await Dealer.find({ _id: { $in: dealerIds } }).lean()).map((dealer) => [String(dealer._id), dealer]),
  );
  const days = (stops) =>
    Object.fromEntries(
      WEEKDAYS.map((day) => [
        day,
        stops
          .filter((stop) => stop.day === day && dealers.has(String(stop.dealer)))
          .map((stop) => dealerStop(dealers.get(String(stop.dealer)))),
      ]),
    );
  return {
    ...toPlanSummary(plan),
    days: days(plan.stops),
    previous: previous
      ? {
          id: String(previous._id),
          version: previous.version,
          status: previous.status,
          days: days(previous.stops),
        }
      : null,
    actions: allowedActions(actor, plan),
  };
}

/** Plans in scope. `box: 'approvals'` = waiting for the actor's approval. */
export async function listPlans(actor, { status, assignedTo, box }) {
  const and = [];
  if (status) and.push({ status });
  else and.push({ status: { $ne: SUPERSEDED } });
  if (assignedTo) and.push({ assignedTo });
  if (box === 'approvals') and.push({ status: PENDING }, { assignedTo: { $ne: actor.id } });
  const filter = { $or: [inScope(actor, { $and: and }), { $and: [{ assignedTo: actor.id }, ...and] }] };
  const plans = await BeatPlan.find(filter).sort({ updatedAt: -1 }).limit(300).populate(PLAN_POPULATE).lean();
  return plans.map((plan) => ({ ...toPlanSummary(plan), actions: allowedActions(actor, plan) }));
}

/** Every field executive in scope with their active and open plans (the managers' overview). */
export async function planOverview(actor) {
  const people = await listFieldPeople(actor);
  const plans = await BeatPlan.find({
    assignedTo: { $in: people.map((person) => person._id) },
    status: { $in: [ACTIVE, ...OPEN] },
  })
    .populate(PLAN_POPULATE)
    .lean();
  return people.map((person) => {
    const theirs = plans.filter((plan) => String(plan.assignedTo._id) === String(person._id));
    const active = theirs.find((plan) => plan.status === ACTIVE);
    const open = theirs.find((plan) => OPEN.includes(plan.status));
    return {
      person: {
        id: String(person._id),
        name: person.name,
        title: person.title ?? '',
        team: personRef(person.team),
      },
      active: active ? toPlanSummary(active) : null,
      open: open ? toPlanSummary(open) : null,
    };
  });
}

/** Checks the stops: real, visible, active shops, no repeats in a day, not too many per day. */
async function cleanStops(actor, person, stops) {
  const seen = new Set();
  const unique = [];
  for (const stop of stops) {
    const key = `${stop.day}:${stop.dealerId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ day: stop.day, dealer: stop.dealerId });
  }
  for (const day of WEEKDAYS) {
    if (unique.filter((stop) => stop.day === day).length > MAX_STOPS_PER_DAY) {
      throw ApiError.badRequest(`Up to ${MAX_STOPS_PER_DAY} shops a day`, { code: 'TOO_MANY_STOPS' });
    }
  }
  const ids = [...new Set(unique.map((stop) => String(stop.dealer)))];
  const dealers = await Dealer.find({ _id: { $in: ids } }).lean();
  const usable = new Set(
    dealers
      .filter((dealer) => dealer.status !== DEALER_STATUSES.INACTIVE)
      .filter(
        (dealer) =>
          dealerInScope(actor, dealer) ||
          (dealer.assignedTo ?? []).some((ref) => String(ref) === String(person._id)),
      )
      .map((dealer) => String(dealer._id)),
  );
  const bad = ids.filter((id) => !usable.has(id));
  if (bad.length > 0) {
    throw ApiError.badRequest('Some shops can’t be added (inactive, or not in your teams)', {
      code: 'STOP_NOT_ALLOWED',
      details: bad.map((id) => ({ field: 'stops', message: id })),
    });
  }
  return unique;
}

/**
 * Starts a plan for yourself or (managers) for someone in your teams. If they already have an
 * active plan, this is its next version. Only one plan can be in the works at a time.
 */
export async function createPlan(actor, body) {
  const person = await resolveAssignee(actor, body.assignedTo);
  const open = await BeatPlan.findOne({ assignedTo: person._id, status: { $in: OPEN } }, '_id').lean();
  if (open) {
    throw ApiError.conflict(
      `${String(person._id) === String(actor.id) ? 'You already have' : `${person.name} already has`} a plan in the works`,
      {
        code: 'PLAN_OPEN',
        details: [{ field: 'planId', message: String(open._id) }],
      },
    );
  }
  const active = await BeatPlan.findOne({ assignedTo: person._id, status: ACTIVE }).lean();
  const stops = body.stops ? await cleanStops(actor, person, body.stops) : (active?.stops ?? []);
  const plan = await BeatPlan.create({
    assignedTo: person._id,
    team: person.team ?? null,
    region: person.region ?? null,
    status: DRAFT,
    version: active ? active.version + 1 : 1,
    previous: active?._id ?? null,
    stops,
    note: body.note ?? '',
    createdBy: actor.id,
  });
  return getPlan(actor, plan._id);
}

function assertAllowed(actor, plan, action) {
  if (!allowedActions(actor, plan)[action]) {
    const messages = {
      edit: 'This plan can’t be changed now',
      submit: 'This plan can’t be sent for approval now',
      withdraw: 'Only plans waiting for approval can be taken back',
      discard: 'Only drafts can be deleted',
      approve: isOwner(actor, plan) ? 'Someone else has to approve your plan' : 'You can’t approve this plan',
      reject: 'Only plans waiting for approval can be sent back',
    };
    throw ApiError.forbidden(messages[action], { code: 'PLAN_ACTION_NOT_ALLOWED' });
  }
}

export async function updatePlan(actor, id, body) {
  const plan = await loadPlan(actor, id);
  assertAllowed(actor, plan, 'edit');
  const set = {};
  if (body.stops) set.stops = await cleanStops(actor, plan.assignedTo, body.stops);
  if (body.note !== undefined) set.note = body.note;
  await BeatPlan.updateOne({ _id: plan._id, status: { $in: [DRAFT, REJECTED] } }, { $set: set });
  return getPlan(actor, plan._id);
}

export async function submitPlan(actor, id) {
  const plan = await loadPlan(actor, id);
  assertAllowed(actor, plan, 'submit');
  if (plan.stops.length === 0)
    throw ApiError.badRequest('Add at least one shop first', { code: 'PLAN_EMPTY' });
  await BeatPlan.updateOne(
    { _id: plan._id },
    { $set: { status: PENDING, submittedBy: actor.id, submittedAt: new Date(), reviewComment: '' } },
  );
  const person = await User.findById(plan.assignedTo._id).select('name team region').lean();
  const approvers = (await approversFor(person)).filter((userId) => String(userId) !== String(actor.id));
  await notify(approvers, {
    type: NOTIFICATION_TYPES.BEAT_PLAN_SUBMITTED,
    title: `${person.name}'s beat plan is waiting for approval`,
    body: `Version ${plan.version} · ${plan.stops.length} stops a week`,
    actor: actor.id,
    data: { planId: String(plan._id), link: `/beat-plans/${plan._id}` },
  });
  return getPlan(actor, plan._id);
}

export async function withdrawPlan(actor, id) {
  const plan = await loadPlan(actor, id);
  assertAllowed(actor, plan, 'withdraw');
  await BeatPlan.updateOne({ _id: plan._id, status: PENDING }, { $set: { status: DRAFT } });
  return getPlan(actor, plan._id);
}

export async function discardPlan(actor, id) {
  const plan = await loadPlan(actor, id);
  assertAllowed(actor, plan, 'discard');
  await BeatPlan.deleteOne({ _id: plan._id, status: { $in: [DRAFT, REJECTED] } });
  return { id: String(plan._id) };
}

/**
 * Approves a plan: the executive's current plan (if any) is replaced, and visits for the coming
 * days are created from the new one. Shops in the plan are linked to the executive.
 */
export async function approvePlan(actor, id, { comment = '' } = {}) {
  const plan = await loadPlan(actor, id);
  assertAllowed(actor, plan, 'approve');
  if (plan.stops.length === 0) throw ApiError.badRequest('This plan has no shops', { code: 'PLAN_EMPTY' });
  const now = new Date();
  const today = istDay();

  const current = await BeatPlan.findOne({ assignedTo: plan.assignedTo._id, status: ACTIVE }).lean();
  if (current) {
    await BeatPlan.updateOne({ _id: current._id }, { $set: { status: SUPERSEDED, endedAt: now } });
    await removeUpcomingPlanVisits(current._id, today);
  }
  const activated = await BeatPlan.updateOne(
    { _id: plan._id, status: { $in: [PENDING, DRAFT, REJECTED] } },
    {
      $set: {
        status: ACTIVE,
        reviewedBy: actor.id,
        reviewedAt: now,
        reviewComment: comment,
        activatedAt: now,
        ...(plan.status !== PENDING && { submittedBy: actor.id, submittedAt: now }),
      },
    },
  );
  if (activated.modifiedCount === 0) {
    if (current) {
      // Someone else changed it meanwhile: put the old plan back.
      await BeatPlan.updateOne({ _id: current._id }, { $set: { status: ACTIVE, endedAt: null } });
      await generatePlanVisits({ planIds: [current._id] });
    }
    throw ApiError.conflict('This plan just changed. Refresh and try again.', { code: 'PLAN_CHANGED' });
  }
  await Dealer.updateMany(
    { _id: { $in: plan.stops.map((stop) => stop.dealer) } },
    { $addToSet: { assignedTo: plan.assignedTo._id } },
  );
  await generatePlanVisits({ planIds: [plan._id], fromDay: today });

  if (!isOwner(actor, plan)) {
    await notify([plan.assignedTo._id], {
      type: NOTIFICATION_TYPES.BEAT_PLAN_APPROVED,
      title: `${actor.name} approved your beat plan`,
      body: comment || `Version ${plan.version} starts today`,
      actor: actor.id,
      data: { planId: String(plan._id), link: `/beat-plans/${plan._id}` },
    });
  }
  return getPlan(actor, plan._id);
}

export async function rejectPlan(actor, id, { comment }) {
  const plan = await loadPlan(actor, id);
  assertAllowed(actor, plan, 'reject');
  await BeatPlan.updateOne(
    { _id: plan._id, status: PENDING },
    { $set: { status: REJECTED, reviewedBy: actor.id, reviewedAt: new Date(), reviewComment: comment } },
  );
  const recipients = [plan.assignedTo._id, plan.submittedBy?._id].filter(Boolean);
  await notify(recipients, {
    type: NOTIFICATION_TYPES.BEAT_PLAN_REJECTED,
    title: `${actor.name} sent back the beat plan`,
    body: comment,
    actor: actor.id,
    data: { planId: String(plan._id), link: `/beat-plans/${plan._id}` },
  });
  return getPlan(actor, plan._id);
}
