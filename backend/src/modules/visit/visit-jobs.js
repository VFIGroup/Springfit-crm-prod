/**
 * Background work for visits, all safe to run again and again:
 *  - beat plans -> planned visits for today and the next days (PLAN_DAYS_AHEAD)
 *  - planned visits whose day has passed -> missed
 *  - visits left "at the shop" past midnight -> closed (marked as closed automatically)
 *  - working days never ended -> ended at the last GPS point
 */
import { logger } from '#config/logger.js';
import {
  BEAT_PLAN_STATUSES,
  DEALER_STATUSES,
  PLAN_DAYS_AHEAD,
  VISIT_SOURCES,
  VISIT_STATUSES,
} from '#constants/visits.js';
import { claimDailyJob } from '#modules/system/daily-job.model.js';
import { User } from '#modules/user/user.model.js';
import { inBackground } from '#utils/background-work.js';
import { BeatPlan } from './beat-plan.model.js';
import { Dealer } from './dealer.model.js';
import { addDays, endOfIstDay, istDay, trailKm, weekdayOf } from './visit.helpers.js';
import { LocationPing, Visit, WorkDay } from './visit.model.js';

const MINUTE = 60 * 1000;

/**
 * Creates the planned visits of active beat plans for `days` days starting `fromDay`.
 * Skips inactive shops and people, and shops that already have a visit that day.
 * @returns number of visits created
 */
export async function generatePlanVisits({
  planIds,
  userId,
  fromDay = istDay(),
  days = PLAN_DAYS_AHEAD,
} = {}) {
  const filter = { status: BEAT_PLAN_STATUSES.ACTIVE };
  if (planIds) filter._id = { $in: planIds };
  if (userId) filter.assignedTo = userId;
  const plans = await BeatPlan.find(filter).lean();
  if (plans.length === 0) return 0;

  const activeUsers = new Set(
    (
      await User.find({ _id: { $in: plans.map((plan) => plan.assignedTo) }, isActive: true }, '_id').lean()
    ).map((user) => String(user._id)),
  );
  const dealerIds = [...new Set(plans.flatMap((plan) => plan.stops.map((stop) => String(stop.dealer))))];
  const liveDealers = new Set(
    (
      await Dealer.find({ _id: { $in: dealerIds }, status: { $ne: DEALER_STATUSES.INACTIVE } }, '_id').lean()
    ).map((dealer) => String(dealer._id)),
  );
  const dayList = Array.from({ length: days }, (_, index) => addDays(fromDay, index));

  // Shops someone already has a visit for on that day (added by hand, or moved there).
  const taken = new Set(
    (
      await Visit.find(
        {
          assignedTo: { $in: plans.map((plan) => plan.assignedTo) },
          plannedDate: { $in: dayList },
          status: { $ne: VISIT_STATUSES.CANCELLED },
          source: VISIT_SOURCES.MANUAL,
        },
        'assignedTo dealer plannedDate',
      ).lean()
    ).map((visit) => `${visit.assignedTo}:${visit.dealer}:${visit.plannedDate}`),
  );

  const operations = [];
  for (const plan of plans) {
    if (!activeUsers.has(String(plan.assignedTo))) continue;
    for (const day of dayList) {
      const weekday = weekdayOf(day);
      plan.stops
        .filter((stop) => stop.day === weekday && liveDealers.has(String(stop.dealer)))
        .forEach((stop, order) => {
          if (taken.has(`${plan.assignedTo}:${stop.dealer}:${day}`)) return;
          operations.push({
            updateOne: {
              filter: { plan: plan._id, dealer: stop.dealer, plannedDate: day, source: VISIT_SOURCES.PLAN },
              update: {
                $setOnInsert: {
                  assignedTo: plan.assignedTo,
                  team: plan.team,
                  region: plan.region,
                  order,
                  purpose: 'routine',
                  status: VISIT_STATUSES.PLANNED,
                },
              },
              upsert: true,
            },
          });
        });
    }
  }
  if (operations.length === 0) return 0;
  const result = await Visit.bulkWrite(operations, { ordered: false });
  return result.upsertedCount;
}

/** Removes a replaced plan's visits that haven't happened yet (today onwards, not started). */
export async function removeUpcomingPlanVisits(planId, fromDay = istDay()) {
  const result = await Visit.deleteMany({
    plan: planId,
    source: VISIT_SOURCES.PLAN,
    status: VISIT_STATUSES.PLANNED,
    plannedDate: { $gte: fromDay },
  });
  return result.deletedCount;
}

/** End-of-day tidy-up for every day before `today`. */
export async function closePastDays(today = istDay()) {
  // Ticket visits about to be missed: the ticket's people hear about it below.
  const missedTicketVisits = await Visit.find(
    { status: VISIT_STATUSES.PLANNED, plannedDate: { $lt: today }, kind: 'ticket' },
    '_id',
  ).lean();
  const missed = await Visit.updateMany(
    { status: VISIT_STATUSES.PLANNED, plannedDate: { $lt: today } },
    { $set: { status: VISIT_STATUSES.MISSED } },
  );
  if (missedTicketVisits.length > 0) {
    try {
      // Imported lazily: the ticket module builds on the visit module.
      const { onTicketVisitsMissed } = await import('#modules/service/ticket-visit.service.js');
      await onTicketVisitsMissed(missedTicketVisits.map((visit) => visit._id));
    } catch (error) {
      logger.warn({ err: error }, 'Could not tell the service team about missed ticket visits');
    }
  }

  const open = await Visit.find(
    { status: VISIT_STATUSES.IN_PROGRESS, plannedDate: { $lt: today } },
    'plannedDate',
  ).lean();
  for (const visit of open) {
    await Visit.updateOne(
      { _id: visit._id, status: VISIT_STATUSES.IN_PROGRESS },
      {
        $set: {
          status: VISIT_STATUSES.COMPLETED,
          'checkOut.at': endOfIstDay(visit.plannedDate),
          'checkOut.auto': true,
        },
      },
    );
  }

  const days = await WorkDay.find({ day: { $lt: today }, 'end.at': null, 'start.at': { $ne: null } }).lean();
  for (const workDay of days) {
    const points = await LocationPing.find({ workDay: workDay._id }).sort({ at: 1 }).lean();
    const last = points.at(-1);
    await WorkDay.updateOne(
      { _id: workDay._id, 'end.at': null },
      {
        $set: {
          'end.at': last?.at ?? endOfIstDay(workDay.day),
          'end.lat': last?.lat ?? null,
          'end.lng': last?.lng ?? null,
          'end.auto': true,
          distanceKm: Math.round(trailKm(points).km * 10) / 10,
        },
      },
    );
  }
  return { missed: missed.modifiedCount, closedVisits: open.length, endedDays: days.length };
}

async function runVisitJobs(now = new Date()) {
  const today = istDay(now);
  const closed = await closePastDays(today);
  if (closed.missed + closed.closedVisits + closed.endedDays > 0)
    logger.info(closed, 'Visits: closed past days');
  // Once a day: roll the planned week forward (also done whenever a plan is approved).
  if (await claimDailyJob('visit-plan-generation', today, now)) {
    const created = await generatePlanVisits({ fromDay: today });
    if (created > 0) logger.info(`Visits: ${created} planned visit(s) created from beat plans`);
  }
}

let timer = null;

export function startVisitJobs() {
  const run = () =>
    inBackground(runVisitJobs()).catch((error) => logger.error({ err: error }, 'Visit jobs failed'));
  const first = setTimeout(run, MINUTE);
  first.unref();
  timer = setInterval(run, 10 * MINUTE);
  timer.unref();
}

export function stopVisitJobs() {
  if (timer) clearInterval(timer);
  timer = null;
}
