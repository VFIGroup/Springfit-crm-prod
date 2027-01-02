/**
 * The IVR desk: phone calls (MyOperator) worked apart from the Leads tab.
 *
 * - Every call is stored as an IvrCall, so each caller's full call history is kept.
 * - Every IVR lead is a desk lead until it is handed over (see onIvrDesk in constants/leads.js).
 * - A call from someone new creates a desk lead. It is given to a desk member by
 *   the desk's rotation (round robin by default; only people online, if the desk says so). With
 *   nobody available it waits in the desk's Unassigned list and is retried every 30 s.
 * - The desk person closes the lead (sale, junk…) with the ordinary lead actions, or hands it
 *   over to sales: to a brand team's rotation (automatic distribution, or Leads → Unassigned
 *   while that is off) or to a named person. Then it is an ordinary Leads-tab lead.
 * - A call from someone whose lead is already with sales joins that lead, and its owner is told.
 * - An answered call goes straight to the CRM person who answered it (the MyOperator agent linked
 *   to them, see ivr-agents.js): it leaves the desk as their lead.
 * - Missed calls nobody has wait in the Missed IVR list of the brand's sales team, where a
 *   salesperson picks one up as their own lead.
 */
import { listAiCalls } from '#modules/ai-call/ai-call.service.js';
import { logger } from '#config/logger.js';
import { LEAD_BRANDS, LEAD_DESKS, LEAD_SOURCES, isOnIvrDesk, onIvrDesk } from '#constants/leads.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { triggerDistribution } from '#modules/distribution/distribution.service.js';
import { startOfDayIST } from '#modules/distribution/office-hours.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from '#modules/lead/lead-activity.model.js';
import { freshStartLimitFor, workingLeadsCondition } from '#modules/lead/fresh-start.js';
import { LEAD_LIST_POPULATE } from '#modules/lead/lead.access.js';
import { Lead } from '#modules/lead/lead.model.js';
import { toLeadDTO } from '#modules/lead/lead.serializer.js';
import { searchCondition } from '#modules/lead/lead.service.js';
import { assignFromPool, leadWorkerRoleIds, loadTeamPool } from '#modules/lead/round-robin.service.js';
import { publishTopic } from '#modules/notification/notification.bus.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { notify } from '#modules/notification/notification.service.js';
import { isOnline } from '#modules/notification/presence.js';
import { Team } from '#modules/org/team.model.js';
import { placementFor, teamsOf } from '#modules/user/user-teams.js';
import { User } from '#modules/user/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { inBackground } from '#utils/background-work.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { IVR_CALL_STATUSES, IvrCall } from './ivr-call.model.js';
import { IvrAgent } from './ivr-agent.model.js';
import {
  linkablePerson,
  listAgents,
  listLinkablePeople,
  personForAgent,
  recordAgent,
  syncAgentsFromHistory,
} from './ivr-agents.js';
import { backfillIvrCalls } from './ivr-backfill.js';
import { hasPlayableRecording, latestRecordings } from './ivr-recording.js';
import { listOutboundCalls } from './ivr-dial.js';
import { canManageIvrDesk, getIvrDesk, ivrDeskId } from './ivr-desk.js';

export const IVR_TOPIC = 'ivr';
const DESK = onIvrDesk();
const OPEN_DESK = { ...DESK, isOpen: true };
const BATCH_SIZE = 200;
const AI_LABEL = 'Answered by the AI';
const VIA = { ROTATION: 'ivr_desk', TAKEN: 'ivr_take', ASSIGNED: 'ivr_assign' };

/** After the fresh start: only new-start leads (for this person, or for everyone when no one is given). */
function fresh(condition, actor) {
  const limit = actor ? freshStartLimitFor(actor) : workingLeadsCondition();
  return limit ? { $and: [condition, limit] } : condition;
}
export const HANDOVERS = Object.freeze({ ANSWERED: 'answered', PICKED_UP: 'picked_up', DESK: 'desk' });
const CALL_BACK_STATUSES = [IVR_CALL_STATUSES.MISSED, IVR_CALL_STATUSES.VOICEMAIL];
const CALL_LABELS = { answered: 'Answered call', missed: 'Missed call', voicemail: 'Voicemail' };

const idOf = (value) => (value ? String(value._id ?? value) : null);
const sameId = (a, b) => idOf(a) === idOf(b);
const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const publish = (event) => publishTopic(IVR_TOPIC, { ...event, at: event.at ?? new Date() });

/** What live events say about a lead. Never contact details. */
const leadLabel = (lead) => ({ id: idOf(lead), name: lead.name, brand: lead.brand, city: lead.city || null });

// ---------------------------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------------------------

/** MyOperator's call status -> ours. */
export function callStatusFor(myOperatorStatus) {
  if (myOperatorStatus === 'bridged') return IVR_CALL_STATUSES.ANSWERED;
  if (myOperatorStatus === 'voicemail') return IVR_CALL_STATUSES.VOICEMAIL;
  return IVR_CALL_STATUSES.MISSED;
}

const validDate = (value) => (value && !Number.isNaN(Date.parse(value)) ? new Date(value) : null);

/** The IvrCall fields for one MyOperator call (see myoperator.service.js for `data`). */
export function callFromMyOperator(data, callId, companyId = null) {
  return {
    callId,
    companyId, // not stored on the call: which MyOperator account the agent is in (ivr-agents.js)
    status: callStatusFor(data.status),
    startedAt: validDate(data.startedAt) ?? new Date(),
    endedAt: validDate(data.endedAt),
    duration: Number.isFinite(data.duration) ? data.duration : null,
    answeredBy: data.agent ?? null,
    agentInfo: data.agentInfo ?? null, // not stored on the call: identifies the agent (ivr-agents.js)
    agentsTried: (data.agentsTried ?? []).slice(0, 20),
    department: data.department ?? null,
    calledNumber: data.calledNumber ?? null,
    location: data.location ?? null,
    notes: data.notes ?? [],
    recordingFile: data.recordingFile ?? null,
  };
}

/** Keeps the lead's "latest IVR call" and call count in step with a newly stored call. */
async function noteCallOnLead(leadId, call) {
  await Lead.updateOne({ _id: leadId }, { $inc: { ivrCallCount: 1 } });
  await Lead.updateOne(
    { _id: leadId, $or: [{ 'lastIvrCall.at': null }, { 'lastIvrCall.at': { $lte: call.startedAt } }] },
    {
      $set: {
        lastIvrCall: { status: call.status, at: call.startedAt, ...(call.byAi && { byAi: true }) },
      },
    },
  );
}

/**
 * After a MyOperator call reached the CRM (see processMyOperatorCall): stores the call, then gives
 * a new desk lead to someone, or tells the owner of an existing lead that the person called again.
 * Safe to run twice for the same call (a retried webhook): the second run does nothing.
 *
 * @param {{ status: string, lead?: object, outcome?: string }} result  ingestInboundLead()'s result
 */
export async function afterIvrCall(result, call) {
  if (result?.status !== 'done' || !result.lead) return;
  const lead = await Lead.findById(result.lead)
    .select('name brand city source handedOverAt assignedTo isOpen team')
    .lean();
  if (!lead) return;

  const { agentInfo, companyId, ...fields } = call;
  const answered = call.status === IVR_CALL_STATUSES.ANSWERED && call.answeredBy;
  if (await IvrCall.exists({ callId: call.callId })) return; // a retried webhook
  const agent = answered
    ? await recordAgent(
        { name: call.answeredBy, ...agentInfo },
        { brands: [lead.brand], at: call.startedAt, companyId },
      )
    : null;
  // Someone still has to call them back: the AI only asks what they need.
  const byAi = Boolean(agent?.isAi);
  try {
    await IvrCall.create({
      ...fields,
      agent: agent?._id ?? null,
      lead: lead._id,
      brand: lead.brand,
      ...(byAi && { byAi }),
    });
  } catch (error) {
    if (error.code === 11000) return; // this call is already stored
    throw error;
  }
  await noteCallOnLead(lead._id, { ...call, byAi });

  const repeat = result.outcome === 'merged';
  publish({
    type: 'new_call',
    lead: leadLabel(lead),
    call: { status: call.status, startedAt: call.startedAt },
    repeat,
    onDesk: isOnIvrDesk(lead),
    assignee: lead.assignedTo ? idOf(lead.assignedTo) : null,
  });

  // Answered on the desk: the person who answered gets it as their lead.
  if (agent && isOnIvrDesk(lead) && lead.isOpen) {
    const person = await personForAgent(agent);
    if (person) {
      await giveToAnswerer(lead._id, person.user, agent.name);
      if (person.newlyMatched) await handOverAnsweredLeads(agent._id, person.user);
      return;
    }
  }

  if (lead.assignedTo && repeat) {
    await notify([lead.assignedTo], {
      type: NOTIFICATION_TYPES.LEAD_ASSIGNED,
      title: `${lead.name} called again`,
      body: `${byAi ? AI_LABEL : CALL_LABELS[call.status]} · ${brandLabel(lead.brand)}`,
      lead: lead._id,
      data: { desk: isOnIvrDesk(lead) ? LEAD_DESKS.IVR : null, repeatCall: true },
    });
  }
  if (isOnIvrDesk(lead) && !lead.assignedTo && lead.isOpen) await triggerIvrAssignment();
}

/**
 * A lead's calls, newest first: calls into the IVR and calls made to the customer (from the CRM
 * or the MyOperator app). Access is checked by the caller (findLeadInScope).
 */
export async function listCalls(leadId) {
  const [calls, outgoing, aiCalls] = await Promise.all([
    IvrCall.find({ lead: leadId }).sort({ startedAt: -1 }).limit(200).lean(),
    listOutboundCalls(leadId),
    listAiCalls(leadId),
  ]);
  // A call the AI answered is one call in two systems: shown once, with what the AI learned.
  const aiFor = new Map(aiCalls.filter((call) => call.ivrCallId).map((call) => [call.ivrCallId, call]));
  const shown = new Set(calls.map(idOf));
  const aiOnly = aiCalls.filter((call) => !shown.has(call.ivrCallId)).map((call) => ({ ...call, ai: call }));
  const incoming = calls.map((call) => ({
    id: idOf(call),
    direction: 'incoming',
    status: call.status,
    startedAt: call.startedAt,
    endedAt: call.endedAt ?? null,
    duration: call.duration ?? null,
    answeredBy: call.answeredBy ?? null,
    agentsTried: (call.agentsTried ?? []).map(({ name, result }) => ({ name, result })),
    department: call.department ?? null,
    calledNumber: call.calledNumber ?? null,
    location: call.location ?? null,
    notes: call.notes ?? [],
    backfilled: call.backfilled === true,
    hasRecording: hasPlayableRecording(call), // the file name itself stays on the server
    ...(call.byAi && { byAi: true }),
    ...(aiFor.has(idOf(call)) && { ai: aiFor.get(idOf(call)) }),
  }));
  return [...incoming, ...outgoing, ...aiOnly]
    .sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt))
    .slice(0, 200);
}

// ---------------------------------------------------------------------------------------------
// Sharing calls out (the desk's rotation)
// ---------------------------------------------------------------------------------------------

const poolOptions = (desk) => ({ isOnline: desk.onlineOnly === false ? null : (userId) => isOnline(userId) });

/** One notification per person per pass. */
async function notifyReceivers(received) {
  for (const [userId, leads] of received) {
    const [first] = leads;
    const single = leads.length === 1;
    await notify([userId], {
      type: NOTIFICATION_TYPES.LEAD_ASSIGNED,
      title: single
        ? `${CALL_LABELS[first.lastIvrCall?.status] ?? 'IVR call'}: ${first.name}`
        : `${leads.length} IVR calls for you`,
      body: single ? `${brandLabel(first.brand)} · your turn on the IVR desk` : 'Your turn on the IVR desk',
      lead: single ? first._id : null,
      data: { desk: LEAD_DESKS.IVR, count: leads.length, auto: true },
    });
  }
}

/** Gives waiting desk leads to desk members, oldest call first. */
export async function runIvrCycle({ now = new Date() } = {}) {
  // IVR leads that came in without their call history (stored by an older version) get it now.
  await backfillIvrCalls({ onlyMissing: true, limit: BATCH_SIZE }).catch((error) =>
    logger.error({ err: error }, 'IVR call history backfill failed'),
  );
  // Agents behind calls stored before agents were kept, so they can be linked to people.
  await syncAgentsFromHistory().catch((error) => logger.error({ err: error }, 'IVR agent sync failed'));
  const desk = await getIvrDesk();
  if (!desk.autoAssign || !desk.isActive) return { assigned: 0, more: false };

  // Older calls than the fresh start stay where they are.
  const waiting = await Lead.find(fresh({ ...OPEN_DESK, assignedTo: null }))
    .sort({ lastEnquiryAt: 1, _id: 1 })
    .limit(BATCH_SIZE)
    .select('name brand city team lastIvrCall')
    .lean();
  if (waiting.length === 0) return { assigned: 0, more: false };

  const pool = await loadTeamPool(desk, poolOptions(desk));
  const received = new Map();
  let assigned = 0;
  for (const lead of waiting) {
    const entry = pool.pick();
    if (!entry) break;
    const given = await assignFromPool(lead, entry, desk, pool, { now, via: VIA.ROTATION, where: DESK });
    if (!given) continue;
    assigned += 1;
    const key = String(entry.id);
    if (!received.has(key)) received.set(key, []);
    received.get(key).push(lead);
    publish({ type: 'assigned', lead: leadLabel(lead), assignee: { id: key, name: entry.name }, at: now });
  }
  await notifyReceivers(received);
  return { assigned, more: assigned === BATCH_SIZE };
}

let running = null;
let again = false;

/** Runs a pass soon, never two at once. Resolves when done; never rejects. */
export function triggerIvrAssignment() {
  if (running) {
    again = true;
    return running;
  }
  running = inBackground(
    (async () => {
      try {
        let passes = 0;
        do {
          again = false;
          const result = await runIvrCycle();
          if (result.more) again = true;
          passes += 1;
        } while (again && passes < 10);
      } catch (error) {
        logger.error({ err: error }, 'IVR desk assignment failed');
      } finally {
        running = null;
      }
    })(),
  );
  return running;
}

/** Tests: resolves once a pass in progress has finished. */
export async function ivrIdle() {
  while (running) await running;
}

// ---------------------------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------------------------

/** open: every open call on the desk, whatever happened on it (the default view). */
export const IVR_VIEWS = Object.freeze([
  'open',
  'to_call_back',
  'mine',
  'unassigned',
  'with_sales',
  'closed',
]);

/**
 * "To call back": open desk leads whose latest call was missed (or went to voicemail) and
 * nobody has called them since.
 */
const TO_CALL_BACK = {
  ...OPEN_DESK,
  $or: [{ 'lastIvrCall.status': { $in: CALL_BACK_STATUSES } }, { 'lastIvrCall.byAi': true }],
  $expr: { $lt: [{ $ifNull: ['$lastCallAt', new Date(0)] }, '$lastIvrCall.at'] },
};

function viewCondition(view, actor) {
  return fresh(deskView(view, actor), actor);
}

function deskView(view, actor) {
  const mine = canManageIvrDesk(actor) ? {} : { assignedTo: actor.id };
  switch (view) {
    case 'to_call_back':
      return { ...TO_CALL_BACK, ...mine };
    case 'mine':
      return { ...OPEN_DESK, assignedTo: actor.id };
    case 'unassigned':
      return { ...OPEN_DESK, assignedTo: null };
    case 'with_sales':
      return { source: LEAD_SOURCES.IVR, handedOverAt: { $ne: null }, isOpen: true };
    case 'closed':
      return { ...DESK, isOpen: false };
    default:
      return { ...OPEN_DESK };
  }
}

const SORTS = {
  to_call_back: { 'lastIvrCall.at': 1, _id: 1 }, // longest waiting first
  unassigned: { lastEnquiryAt: 1, _id: 1 },
};

function filterFor(actor, { view = 'open', search, brand, call, department, ownerId, from, to }) {
  const conditions = [viewCondition(view, actor)];
  if (search) conditions.push(searchCondition(search));
  if (brand) conditions.push({ brand });
  if (call) conditions.push({ 'lastIvrCall.status': call });
  if (from || to) {
    conditions.push({ 'lastIvrCall.at': { ...(from && { $gte: from }), ...(to && { $lte: to }) } });
  }
  if (department) conditions.push({ 'campaign.name': department });
  if (ownerId) conditions.push({ assignedTo: ownerId === 'none' ? null : ownerId });
  return { $and: conditions };
}

/** How many calls in this list (ignoring the call-type filter) were answered, missed, voicemail. */
async function countByCallType(actor, query) {
  // Aggregations don't cast ids like find() does, so let Mongoose cast the filter first.
  const match = Lead.find(filterFor(actor, { ...query, call: undefined })).cast();
  const rows = await Lead.aggregate([
    { $match: match },
    { $group: { _id: '$lastIvrCall.status', count: { $sum: 1 } } },
  ]);
  const counts = Object.fromEntries(Object.values(IVR_CALL_STATUSES).map((status) => [status, 0]));
  for (const row of rows) if (row._id in counts) counts[row._id] = row.count;
  return counts;
}

export async function listDeskLeads(actor, query) {
  const { page, limit, view = 'open' } = query;
  const filter = filterFor(actor, query);
  const [leads, total, callCounts] = await Promise.all([
    Lead.find(filter)
      .sort(SORTS[view] ?? { lastEnquiryAt: -1, _id: -1 })
      .skip(skipFor({ page, limit }))
      .limit(limit)
      .populate([...LEAD_LIST_POPULATE, { path: 'handedOverBy', select: 'name' }]),
    Lead.countDocuments(filter),
    countByCallType(actor, query),
  ]);
  const recordings = await latestRecordings(leads.map((lead) => lead._id));
  return {
    leads: leads.map((lead) => {
      const dto = toLeadDTO(lead, actor);
      if (dto.lastIvrCall)
        dto.lastIvrCall = { ...dto.lastIvrCall, recordingCallId: recordings.get(dto.id) ?? null };
      return dto;
    }),
    pagination: paginationMeta({ page, limit }, total),
    callCounts,
    serverTime: new Date(),
  };
}

/** Counts for the view tabs, and the sidebar badge (calls to call back). */
export async function getSummary(actor) {
  const entries = await Promise.all(
    IVR_VIEWS.map(async (view) => [view, await Lead.countDocuments(viewCondition(view, actor))]),
  );
  const counts = Object.fromEntries(entries);
  return { counts, badge: counts.to_call_back };
}

// ---------------------------------------------------------------------------------------------
// Overview: numbers, the desk and its people
// ---------------------------------------------------------------------------------------------

async function describeMembers(desk, today) {
  const [members, workerRoles, pool] = await Promise.all([
    User.find({ team: desk._id, isActive: true })
      .sort({ name: 1 })
      .select('name title role inRotation lastAutoAssignedAt')
      .populate('role', 'name')
      .lean(),
    leadWorkerRoleIds(),
    loadTeamPool(desk, { ...poolOptions(desk), dryRun: true }),
  ]);
  const ids = members.map((member) => member._id);
  const [openRows, todayRows] = await Promise.all([
    Lead.aggregate([
      { $match: fresh({ ...OPEN_DESK, assignedTo: { $in: ids } }) },
      { $group: { _id: '$assignedTo', count: { $sum: 1 } } },
    ]),
    LeadActivity.aggregate([
      {
        $match: {
          type: LEAD_ACTIVITY_TYPES.ASSIGNED,
          'data.via': { $in: Object.values(VIA) },
          createdAt: { $gte: today },
        },
      },
      { $group: { _id: '$data.to.user.id', count: { $sum: 1 } } },
    ]),
  ]);
  const open = new Map(openRows.map((row) => [String(row._id), row.count]));
  const given = new Map(todayRows.map((row) => [String(row._id), row.count]));
  const workers = new Set(workerRoles.map(String));
  const order = pool.order().map((entry) => String(entry.id));

  return members.map((member) => {
    const id = String(member._id);
    return {
      id,
      name: member.name,
      title: member.title ?? null,
      role: member.role ? { id: idOf(member.role), name: member.role.name } : null,
      canTakeLeads: Boolean(member.role && workers.has(String(member.role._id))),
      inRotation: member.inRotation !== false,
      online: isOnline(member._id),
      open: open.get(id) ?? 0,
      today: given.get(id) ?? 0,
      isNext: order[0] === id,
      lastAssignedAt: member.lastAutoAssignedAt ?? null,
    };
  });
}

export async function getOverview(actor) {
  const now = new Date();
  const today = startOfDayIST(now);
  const manager = canManageIvrDesk(actor);
  const mine = manager ? {} : { assignedTo: actor.id };
  const desk = await getIvrDesk();

  const [members, callRows, talk, toCallBack, waiting, handedOver] = await Promise.all([
    describeMembers(desk, today),
    IvrCall.aggregate([
      { $match: { startedAt: { $gte: today } } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    IvrCall.aggregate([
      { $match: { startedAt: { $gte: today }, status: IVR_CALL_STATUSES.ANSWERED, duration: { $gt: 0 } } },
      { $group: { _id: null, average: { $avg: '$duration' } } },
    ]),
    Lead.countDocuments(fresh({ ...TO_CALL_BACK, ...mine }, actor)),
    Lead.countDocuments(fresh({ ...OPEN_DESK, assignedTo: null }, actor)),
    Lead.countDocuments({ handedOverAt: { $gte: today }, ...(manager ? {} : { handedOverBy: actor.id }) }),
  ]);
  const calls = Object.fromEntries(callRows.map((row) => [row._id, row.count]));
  const me = members.find((member) => member.id === actor.id) ?? null;

  return {
    serverTime: now,
    manager,
    today: {
      calls: Object.values(calls).reduce((sum, count) => sum + count, 0),
      missed: (calls.missed ?? 0) + (calls.voicemail ?? 0),
      answered: calls.answered ?? 0,
      averageTalkSeconds: talk[0] ? Math.round(talk[0].average) : null,
      handedOver,
    },
    toCallBack,
    waiting,
    desk: {
      id: idOf(desk),
      name: desk.name,
      autoAssign: desk.autoAssign !== false,
      onlineOnly: desk.onlineOnly !== false,
      online: members.filter((member) => member.online && member.inRotation).length,
      members,
    },
    me: me
      ? { inRotation: me.inRotation, online: me.online, isNext: me.isNext, open: me.open, today: me.today }
      : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Working a lead: take, assign, hand over
// ---------------------------------------------------------------------------------------------

async function deskMember(userId) {
  const user = await User.findOne({
    _id: userId,
    team: await ivrDeskId(),
    isActive: true,
    role: { $in: await leadWorkerRoleIds() },
  })
    .select('name team region')
    .lean();
  if (!user) {
    throw ApiError.badRequest('Pick someone on the IVR desk who can work leads.', {
      code: 'NOT_A_DESK_MEMBER',
    });
  }
  return user;
}

/**
 * Takes an unassigned desk lead (for yourself), or, for the desk manager, gives any open desk
 * lead to a desk member.
 */
export async function assignDeskLead(actor, leadId, { userId } = {}) {
  const manager = canManageIvrDesk(actor);
  const targetId = userId ?? actor.id;
  if (!manager && !sameId(targetId, actor.id)) {
    throw ApiError.forbidden('Only the IVR desk manager can give calls to other people.', {
      code: 'FORBIDDEN',
    });
  }
  const target = await deskMember(targetId);
  const desk = await getIvrDesk();
  const now = new Date();

  const before = await Lead.findOne({ _id: leadId, ...OPEN_DESK }).select('assignedTo team name brand city');
  if (!before) throw ApiError.notFound('This call is no longer on the IVR desk.');
  if (sameId(before.assignedTo, target._id)) return before;

  const guard = manager ? {} : { assignedTo: null }; // members can only pick up waiting calls
  const lead = await Lead.findOneAndUpdate(
    { _id: leadId, ...OPEN_DESK, ...guard },
    {
      $set: {
        assignedTo: target._id,
        team: desk._id,
        region: null,
        assignedAt: now,
        assignedBy: actor.id,
        lastActivityAt: now,
      },
    },
    { returnDocument: 'after' },
  );
  if (!lead) {
    throw ApiError.conflict('Someone else picked this call up just now.', { code: 'ALREADY_TAKEN' });
  }

  await LeadActivity.create({
    lead: lead._id,
    type: LEAD_ACTIVITY_TYPES.ASSIGNED,
    actor: actor.id,
    data: {
      from: { user: before.assignedTo ? { id: idOf(before.assignedTo) } : null, team: null },
      to: { user: { id: idOf(target), name: target.name }, team: { id: idOf(desk), name: desk.name } },
      via: sameId(target._id, actor.id) ? VIA.TAKEN : VIA.ASSIGNED,
    },
  });
  if (!sameId(target._id, actor.id)) {
    await notify([target._id], {
      type: NOTIFICATION_TYPES.LEAD_ASSIGNED,
      title: `IVR call for you: ${lead.name}`,
      body: `${brandLabel(lead.brand)} · from ${actor.name}`,
      lead: lead._id,
      actor: actor.id,
      data: { desk: LEAD_DESKS.IVR },
    });
  }
  publish({ type: 'assigned', lead: leadLabel(lead), assignee: { id: idOf(target), name: target.name } });
  return lead;
}

/** People a desk lead can be handed to: anyone who works leads and isn't on the desk. */
export async function listHandoverTargets() {
  const users = await User.find({
    isActive: true,
    team: { $ne: await ivrDeskId() },
    role: { $in: await leadWorkerRoleIds() },
  })
    .sort({ name: 1 })
    .select('name title team')
    .populate('team', 'name brand')
    .lean();
  return users.map((user) => ({
    id: idOf(user),
    name: user.name,
    title: user.title ?? null,
    team: user.team ? { id: idOf(user.team), name: user.team.name, brand: user.team.brand ?? null } : null,
  }));
}

/**
 * Sends a desk lead to sales.
 *   to: 'brand_team'  the brand's team rotation (automatic distribution; Leads → Unassigned while off)
 *   to: 'person'      a named person (userId), who is notified
 */
export async function handOver(actor, leadId, { to, userId, note }) {
  const lead = await Lead.findOne({ _id: leadId, ...OPEN_DESK });
  if (!lead) throw ApiError.notFound('This call is no longer on the IVR desk.');
  if (!canManageIvrDesk(actor) && !sameId(lead.assignedTo, actor.id)) {
    throw ApiError.forbidden('Only the person handling this call can hand it over.', {
      code: 'NOT_LEAD_OWNER',
    });
  }

  const now = new Date();
  let target = null;
  if (to === 'person') {
    target = await User.findOne({
      _id: userId,
      isActive: true,
      team: { $ne: await ivrDeskId() },
      role: { $in: await leadWorkerRoleIds() },
    })
      .select('name team otherTeams region')
      .populate('team', 'name')
      .lean();
    if (!target) {
      throw ApiError.badRequest('Pick someone in sales who can work leads.', {
        code: 'INVALID_HANDOVER_TARGET',
      });
    }
  }

  const updated = await moveOffDesk(lead._id, { target, actorId: actor.id, origin: HANDOVERS.DESK, now });
  if (!updated)
    throw ApiError.conflict('This call changed just now. Reload and try again.', { code: 'LEAD_CHANGED' });

  const activities = [handoverActivity(lead._id, target, actor.id, { brand: lead.brand })];
  if (note)
    activities.push({
      lead: lead._id,
      type: LEAD_ACTIVITY_TYPES.NOTE,
      actor: actor.id,
      data: { text: note },
    });
  await LeadActivity.insertMany(activities);

  if (target) {
    await notify([target._id], {
      type: NOTIFICATION_TYPES.LEAD_ASSIGNED,
      title: `IVR lead for you: ${lead.name}`,
      body: note ? `From ${actor.name}, IVR desk: “${note.slice(0, 140)}”` : `From ${actor.name}, IVR desk`,
      lead: lead._id,
      actor: actor.id,
      data: { handedOver: true },
    });
  } else {
    triggerDistribution();
  }
  publish({
    type: 'handed_over',
    lead: leadLabel(lead),
    to: target ? { id: idOf(target), name: target.name } : { rotation: true },
  });
  return updated;
}

// ---------------------------------------------------------------------------------------------
// Leaving the desk: shared by hand-over, the person who answered, and Missed IVR pick-ups
// ---------------------------------------------------------------------------------------------

/**
 * Takes an open desk lead off the desk, to `target` (a person: { _id, team, region }) or, with no
 * target, to the brand's rotation. Atomic: returns null if the lead left the desk (or no longer
 * matches `guard`) meanwhile.
 */
async function moveOffDesk(leadId, { target, actorId = null, origin, guard = {}, now = new Date() }) {
  // Someone in several teams gets the call in the team of its brand.
  const place =
    target && (await placementFor(target, (await Lead.findById(leadId).select('brand').lean())?.brand));
  if (place?.team) target.team = place.team; // the timeline names this team (handoverActivity)
  const set = {
    handedOverAt: now, // this is what takes it off the desk
    handedOverBy: actorId,
    ivrHandover: origin,
    queuedReason: null,
    lastActivityAt: now,
    ...(target
      ? {
          assignedTo: target._id,
          team: place.team?._id ?? null,
          region: place.region,
          assignedAt: now,
          assignedBy: actorId,
        }
      : { assignedTo: null, team: null, region: null, assignedAt: null, assignedBy: null }),
  };
  return Lead.findOneAndUpdate(
    { _id: leadId, ...OPEN_DESK, ...guard },
    { $set: set },
    { returnDocument: 'after' },
  );
}

/** The timeline entry for a lead leaving the desk. */
function handoverActivity(leadId, target, actorId, { brand, via, agent } = {}) {
  return {
    lead: leadId,
    type: LEAD_ACTIVITY_TYPES.HANDED_OVER,
    actor: actorId,
    data: {
      ...(target
        ? {
            to: {
              user: { id: idOf(target), name: target.name },
              team: target.team?.name ? { id: idOf(target.team), name: target.team.name } : null,
            },
          }
        : { to: { rotation: true, brand } }),
      ...(via && { via }),
      ...(agent && { agent }),
    },
  };
}

/** An answered desk call goes to the CRM person who answered it. */
async function giveToAnswerer(leadId, person, agentName) {
  const lead = await moveOffDesk(leadId, { target: person, origin: HANDOVERS.ANSWERED });
  if (!lead) return null;
  await LeadActivity.create(
    handoverActivity(lead._id, person, null, { via: 'ivr_answered', agent: agentName }),
  );
  await notify([person._id], {
    type: NOTIFICATION_TYPES.LEAD_ASSIGNED,
    title: `IVR lead for you: ${lead.name}`,
    body: `You answered this call · ${brandLabel(lead.brand)}`,
    lead: lead._id,
    data: { handedOver: true, answered: true },
  });
  publish({ type: 'handed_over', lead: leadLabel(lead), to: { id: idOf(person), name: person.name } });
  return lead;
}

/** Open desk leads nobody has, whose latest answered call this agent answered. */
async function answeredLeadIds(agentId) {
  const leadIds = await IvrCall.distinct('lead', { agent: agentId, status: IVR_CALL_STATUSES.ANSWERED });
  if (leadIds.length === 0) return [];
  const open = await Lead.find({ _id: { $in: leadIds }, ...OPEN_DESK, assignedTo: null })
    .select('_id')
    .lean();
  if (open.length === 0) return [];
  const latest = await IvrCall.aggregate([
    { $match: { lead: { $in: open.map((lead) => lead._id) }, status: IVR_CALL_STATUSES.ANSWERED } },
    { $sort: { startedAt: -1 } },
    { $group: { _id: '$lead', agent: { $first: '$agent' } } },
  ]);
  return latest.filter((row) => sameId(row.agent, agentId)).map((row) => row._id);
}

/** Gives the agent's waiting answered calls to the person they are. Returns how many. */
async function handOverAnsweredLeads(agentId, person) {
  const agent = await IvrAgent.findById(agentId).select('name').lean();
  let given = 0;
  for (const leadId of await answeredLeadIds(agentId)) {
    if (await giveToAnswerer(leadId, person, agent?.name)) given += 1;
  }
  return given;
}

// ---------------------------------------------------------------------------------------------
// Agents (manager): who answers calls, and who they are in the CRM
// ---------------------------------------------------------------------------------------------

export async function getAgents() {
  await syncAgentsFromHistory();
  const [agents, people] = await Promise.all([
    listAgents({ waitingFor: async (agentId) => (await answeredLeadIds(agentId)).length }),
    listLinkablePeople(),
  ]);
  return { agents, people };
}

/** Links an agent to a CRM person (or unlinks, userId null); their waiting answered calls go to them. */
export async function linkAgent(actor, agentId, userId, requestInfo) {
  const agent = await IvrAgent.findById(agentId).lean();
  if (!agent) throw ApiError.notFound('Agent not found');
  if (agent.isAi && userId) {
    throw ApiError.badRequest('This is the AI, not a person.', { code: 'AI_AGENT' });
  }
  const person = userId ? await linkablePerson(userId) : null;
  if (userId && !person) {
    throw ApiError.badRequest('Pick an active person who can work leads.', { code: 'INVALID_PERSON' });
  }
  await IvrAgent.updateOne(
    { _id: agent._id },
    {
      $set: person
        ? { user: person._id, matchedBy: 'manual', linkedBy: actor.id, linkedAt: new Date() }
        : { user: null, matchedBy: null, linkedBy: actor.id, linkedAt: new Date() },
    },
  );
  await audit(actor, { ivrAgent: agent.name, linkedTo: person?.name ?? null }, requestInfo);
  const given = person ? await handOverAnsweredLeads(agent._id, person) : 0;
  publish({ type: 'desk_changed' });
  return {
    id: idOf(agent),
    name: agent.name,
    user: person ? { id: idOf(person), name: person.name } : null,
    given,
  };
}

// ---------------------------------------------------------------------------------------------
// Missed IVR (salespeople): missed calls of their brand, picked up as their own leads
// ---------------------------------------------------------------------------------------------

/** The brands whose missed calls this person sees (their teams'); none without a brand team. */
async function missedCallBrands(actor) {
  if (!actor.teamId) return [];
  const teams = await teamsOf(await User.findById(actor.id).select('team otherTeams').lean());
  return [...new Set(teams.map((team) => team.brand).filter(Boolean))];
}

const missedCondition = (brands, actor) =>
  fresh({ ...OPEN_DESK, assignedTo: null, brand: { $in: brands } }, actor);

/** How many missed calls wait for this person's team, or null if they have no brand team. */
export async function missedCallCount(actor) {
  const brands = await missedCallBrands(actor);
  return brands.length > 0 ? Lead.countDocuments(missedCondition(brands, actor)) : null;
}

export async function listMissedCalls(actor, { page, limit, search }) {
  const brands = await missedCallBrands(actor);
  if (brands.length === 0) {
    return { leads: [], pagination: paginationMeta({ page, limit }, 0), brand: null, brands };
  }
  const filter = { $and: [missedCondition(brands, actor), ...(search ? [searchCondition(search)] : [])] };
  const [leads, total] = await Promise.all([
    Lead.find(filter)
      .sort({ 'lastIvrCall.at': -1, _id: -1 })
      .skip(skipFor({ page, limit }))
      .limit(limit)
      .lean(),
    Lead.countDocuments(filter),
  ]);
  return {
    leads: leads.map((lead) => toLeadDTO(lead, actor)),
    pagination: paginationMeta({ page, limit }, total),
    brand: brands[0],
    brands,
  };
}

/** A salesperson picks up a missed call of their brand: it becomes their lead. */
export async function pickUpMissedCall(actor, leadId) {
  const brands = await missedCallBrands(actor);
  if (brands.length === 0) {
    throw ApiError.forbidden('Only people in a brand team can pick up missed calls.', {
      code: 'NO_BRAND_TEAM',
    });
  }
  const person = await User.findById(actor.id)
    .select('name team otherTeams region')
    .populate('team', 'name')
    .lean();
  const lead = await moveOffDesk(leadId, {
    target: person,
    actorId: actor.id,
    origin: HANDOVERS.PICKED_UP,
    guard: { assignedTo: null, brand: { $in: brands } },
  });
  if (!lead) {
    const current = await Lead.findById(leadId).select('source brand handedOverAt isOpen assignedTo').lean();
    if (!current || current.source !== LEAD_SOURCES.IVR || !brands.includes(current.brand)) {
      throw ApiError.notFound('This call isn’t in your team’s missed calls.');
    }
    throw isOnIvrDesk(current) && current.isOpen && !current.assignedTo
      ? ApiError.conflict('This call changed just now. Reload and try again.', { code: 'LEAD_CHANGED' })
      : ApiError.conflict('Someone else picked this call up just now.', { code: 'ALREADY_TAKEN' });
  }
  await LeadActivity.create(handoverActivity(lead._id, person, actor.id, { via: 'ivr_pickup' }));
  publish({ type: 'handed_over', lead: leadLabel(lead), to: { id: idOf(person), name: person.name } });
  return lead;
}

// ---------------------------------------------------------------------------------------------
// The desk itself (manager): settings and people
// ---------------------------------------------------------------------------------------------

async function audit(actor, changes, requestInfo) {
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.TEAM_UPDATE,
    target: { type: 'team', id: await ivrDeskId() },
    changes,
    requestInfo,
  });
}

export async function updateSettings(actor, changes, requestInfo) {
  const set = {};
  if ('autoAssign' in changes) set.autoAssign = changes.autoAssign;
  if ('onlineOnly' in changes) set.onlineOnly = changes.onlineOnly;
  await Team.updateOne({ _id: await ivrDeskId() }, { $set: set });
  await audit(actor, { ivrDesk: set }, requestInfo);
  triggerIvrAssignment();
  publish({ type: 'desk_changed' });
  const desk = await getIvrDesk();
  return { autoAssign: desk.autoAssign !== false, onlineOnly: desk.onlineOnly !== false };
}

/** People who could join the desk: anyone who works leads and isn't on it yet. */
export async function listCandidates() {
  return listHandoverTargets();
}

/** Adds someone to the desk (moving them out of their current team). */
export async function addMember(actor, userId, requestInfo) {
  const deskId = await ivrDeskId();
  const user = await User.findOne({ _id: userId, isActive: true, role: { $in: await leadWorkerRoleIds() } })
    .select('name team')
    .populate('team', 'name');
  if (!user)
    throw ApiError.badRequest('Pick an active person who can work leads.', { code: 'INVALID_MEMBER' });
  if (sameId(user.team, deskId)) return { id: idOf(user), name: user.name };

  const fromTeam = user.team?.name ?? null;
  await User.updateOne(
    { _id: user._id },
    { $set: { team: deskId, otherTeams: [], region: null, inRotation: true, rotationPass: null } },
  );
  await audit(actor, { ivrDeskMemberAdded: user.name, fromTeam }, requestInfo);
  triggerIvrAssignment();
  publish({ type: 'desk_changed' });
  return { id: idOf(user), name: user.name, fromTeam };
}

/** Takes someone off the desk (they're left without a team; their open calls go back to the desk). */
export async function removeMember(actor, userId, requestInfo) {
  const user = await User.findOneAndUpdate(
    { _id: userId, team: await ivrDeskId() },
    { $set: { team: null, rotationPass: null } },
    { returnDocument: 'after' },
  ).select('name');
  if (!user) throw ApiError.notFound('That person is not on the IVR desk.');
  // They can't open desk calls any more: their open ones go back to the desk for the others.
  const { modifiedCount: returned } = await Lead.updateMany(
    { ...OPEN_DESK, assignedTo: user._id },
    { $set: { assignedTo: null, assignedAt: null, assignedBy: null } },
  );
  await audit(actor, { ivrDeskMemberRemoved: user.name, callsReturned: returned }, requestInfo);
  await triggerIvrAssignment();
  publish({ type: 'desk_changed' });
  return { id: idOf(user), name: user.name };
}

/** Pauses or resumes someone's turns (e.g. while on leave). */
export async function updateMember(actor, userId, { inRotation }, requestInfo) {
  const current = await User.findOne({ _id: userId, team: await ivrDeskId() }).select('name inRotation');
  if (!current) throw ApiError.notFound('That person is not on the IVR desk.');
  const set = { inRotation };
  if (inRotation && current.inRotation === false) set.rotationPass = null; // rejoins at the current turn
  await User.updateOne({ _id: userId }, { $set: set });
  await audit(actor, { member: current.name, inRotation }, requestInfo);
  if (inRotation) triggerIvrAssignment();
  publish({ type: 'desk_changed' });
  return { id: idOf(current), name: current.name, inRotation };
}
