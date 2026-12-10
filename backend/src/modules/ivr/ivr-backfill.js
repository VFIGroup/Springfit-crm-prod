/**
 * Rebuilds the call history of IVR calls that reached the CRM without their own call record
 * (before calls were stored one by one, or through an older version of the app): each lead's
 * first call from its form answers, every repeat call from its "enquired again" timeline entry.
 * Those calls have no agent legs or end time: that was never kept.
 *
 * Only adds records, and never the same call twice (a stored call at the same moment is the same
 * call). Runs at startup for every lead with IVR calls, and with every pass of the desk's rotation
 * for leads that have none stored yet.
 */
import { LEAD_SOURCES } from '#constants/leads.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from '#modules/lead/lead-activity.model.js';
import { Lead } from '#modules/lead/lead.model.js';
import { IVR_CALL_STATUSES, IvrCall } from './ivr-call.model.js';

const MYOPERATOR_REF = /^ivr:myoperator:/;
const SAME_CALL_MS = 2000; // a rebuilt call and a stored one this close together are the same call
const FROM_MYOPERATOR = () => ({ source: LEAD_SOURCES.IVR, sourceRefs: { $regex: MYOPERATOR_REF } });
const isFromMyOperator = (lead) =>
  lead.source === LEAD_SOURCES.IVR && (lead.sourceRefs ?? []).some((ref) => MYOPERATOR_REF.test(ref));

/** The call result as written on the lead ("Answered", "Phone call", "Missed call"…) -> ours. */
function statusFromLabel(label) {
  const value = String(label ?? '').toLowerCase();
  if (value === 'answered' || value === 'phone call') return IVR_CALL_STATUSES.ANSWERED;
  if (value === 'voicemail') return IVR_CALL_STATUSES.VOICEMAIL;
  return IVR_CALL_STATUSES.MISSED;
}

/** "2 min 5 s" / "40 s" -> seconds. */
function secondsFrom(talkTime) {
  const match = /^(?:(\d+) min )?(\d+) s$/.exec(String(talkTime ?? '').trim());
  return match ? Number(match[1] ?? 0) * 60 + Number(match[2]) : null;
}

/** The first call, from the answers MyOperator calls were stored with (see mapMyOperatorCall). */
function firstCallOf(lead) {
  const answers = new Map();
  const notes = [];
  for (const { question, answer } of lead.formAnswers ?? []) {
    if (question === 'Call note') notes.push(answer);
    else if (!answers.has(question)) answers.set(question, answer);
  }
  return {
    callId: `backfill:${lead._id}:first`,
    lead: lead._id,
    brand: lead.brand,
    status: statusFromLabel(answers.get('Call') ?? lead.campaign?.formName),
    startedAt: lead.receivedAt,
    duration: secondsFrom(answers.get('Talk time')),
    answeredBy: answers.get('Answered by') ?? null,
    department: answers.get('Department') ?? lead.campaign?.name ?? null,
    calledNumber: answers.get('Number called') ?? null,
    location: answers.get('Caller location') ?? null,
    notes: notes.slice(0, 5),
    backfilled: true,
  };
}

/** A repeat call, from its "enquired again" timeline entry. */
function repeatCallOf(lead, activity) {
  return {
    callId: `backfill:${lead._id}:${activity._id}`,
    lead: lead._id,
    brand: lead.brand,
    status: statusFromLabel(activity.data?.formName),
    startedAt: activity.createdAt,
    department: activity.data?.campaignName ?? null,
    backfilled: true,
  };
}

/** The calls of these leads that aren't stored yet. */
async function missingCalls(leads) {
  const ids = leads.map((lead) => lead._id);
  const [repeats, stored] = await Promise.all([
    LeadActivity.find({
      lead: { $in: ids },
      type: LEAD_ACTIVITY_TYPES.RE_ENQUIRED,
      'data.source': LEAD_SOURCES.IVR,
    })
      .select('lead data createdAt')
      .lean(),
    IvrCall.find({ lead: { $in: ids } })
      .select('lead callId startedAt')
      .lean(),
  ]);
  const byLead = new Map(leads.map((lead) => [String(lead._id), lead]));
  const storedByLead = new Map();
  for (const call of stored) {
    const key = String(call.lead);
    if (!storedByLead.has(key)) storedByLead.set(key, []);
    storedByLead.get(key).push(call);
  }

  const candidates = [
    ...leads.filter(isFromMyOperator).map(firstCallOf),
    ...repeats.map((activity) => repeatCallOf(byLead.get(String(activity.lead)), activity)),
  ];
  return candidates.filter((call) => {
    const known = storedByLead.get(String(call.lead)) ?? [];
    return !known.some(
      (item) =>
        item.callId === call.callId ||
        Math.abs(new Date(item.startedAt) - new Date(call.startedAt)) < SAME_CALL_MS,
    );
  });
}

/** Sets each lead's call count and latest call from its stored calls. */
async function recount(leadIds) {
  const rows = await IvrCall.aggregate([
    { $match: { lead: { $in: leadIds } } },
    { $sort: { startedAt: -1 } },
    {
      $group: {
        _id: '$lead',
        count: { $sum: 1 },
        status: { $first: '$status' },
        at: { $first: '$startedAt' },
      },
    },
  ]);
  if (rows.length === 0) return;
  await Lead.bulkWrite(
    rows.map((row) => ({
      updateOne: {
        filter: { _id: row._id },
        update: { $set: { ivrCallCount: row.count, lastIvrCall: { status: row.status, at: row.at } } },
      },
    })),
  );
}

/**
 * @param {object} [options]
 * @param {boolean} [options.onlyMissing]  only leads with no stored calls yet (cheap; for the 30 s pass)
 * @param {number} [options.limit]         at most this many leads
 * @returns {Promise<{ calls: number, leads: number }>}  how many calls were added, to how many leads
 */
export async function backfillIvrCalls({ onlyMissing = false, limit = Infinity, batchSize = 500 } = {}) {
  let filter;
  if (onlyMissing) {
    filter = { ...FROM_MYOPERATOR(), ivrCallCount: { $in: [0, null] } };
  } else {
    // Also leads from other sources that someone later phoned about (calls merged into them).
    const phonedAbout = await LeadActivity.distinct('lead', {
      type: LEAD_ACTIVITY_TYPES.RE_ENQUIRED,
      'data.source': LEAD_SOURCES.IVR,
    });
    filter = { $or: [FROM_MYOPERATOR(), { _id: { $in: phonedAbout } }] };
  }

  let calls = 0;
  let leads = 0;
  let seen = 0;
  let lastId = null;
  while (seen < limit) {
    const batch = await Lead.find(lastId ? { $and: [filter, { _id: { $gt: lastId } }] } : filter)
      .sort({ _id: 1 })
      .limit(Math.min(batchSize, limit - seen))
      .select('brand source sourceRefs formAnswers campaign receivedAt')
      .lean();
    if (batch.length === 0) break;
    seen += batch.length;
    lastId = batch.at(-1)._id;

    const missing = await missingCalls(batch);
    if (missing.length > 0) {
      await IvrCall.insertMany(missing, { ordered: false }).catch((error) => {
        if (!error.writeErrors?.every((item) => item.code === 11000)) throw error; // stored meanwhile
      });
      calls += missing.length;
      leads += new Set(missing.map((call) => String(call.lead))).size;
    }
    await recount(batch.map((lead) => lead._id));
  }
  return { calls, leads };
}
