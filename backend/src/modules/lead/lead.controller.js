/**
 * Controllers only translate HTTP <-> service calls. No business logic here.
 */
import { config } from '#config/env.js';
import {
  CALL_OUTCOMES,
  COUNT_CAP,
  IVR_CALL_RESULTS,
  JUNK_REASONS,
  LEAD_BRANDS,
  LEAD_TYPE_INFO,
  LEAD_LIMITS,
  LEAD_SOURCE_INFO,
  LEAD_STATUS_INFO,
  LEAD_VIEWS,
  MAX_CALL_ATTEMPTS,
  REENQUIRED_WINDOW_DAYS,
  WAITING_THRESHOLDS_MINUTES,
  isOnIvrDesk,
} from '#constants/leads.js';
import * as aiCalls from '#modules/ai-call/ai-call.service.js';
import * as calling from '#modules/ivr/ivr-dial.js';
import { canUseIvrDesk } from '#modules/ivr/ivr-desk.js';
import { streamCallRecording } from '#modules/ivr/ivr-recording.js';
import { listCalls, listMissedCalls, missedCallCount, pickUpMissedCall } from '#modules/ivr/ivr.service.js';
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo } from '#utils/request.js';
import * as freshStart from './fresh-start.service.js';
import { mergeLeads } from './lead-merge.service.js';
import * as leadTeams from './lead-teams.service.js';
import { leadDashboard } from './lead-dashboard.service.js';
import { personProfile as buildPersonProfile } from './person-profile.service.js';
import { isInScope } from '#utils/access-control.js';
import { INTAKE_OUTCOMES, ingestLead } from './lead-intake.service.js';
import {
  LEAD_DETAIL_POPULATE,
  LEAD_SCOPE_FIELDS,
  findLeadInScope,
  manualPlacementFor,
} from './lead.access.js';
import { prepareExport, streamExport } from './lead.export.js';
import { toLeadDTO } from './lead.serializer.js';
import * as transferService from './lead-transfer.service.js';
import * as leadService from './lead.service.js';
import { connectedBrands } from '#modules/whatsapp/whatsapp.service.js';

export async function getConfig(_req, res) {
  sendSuccess(res, {
    data: {
      sources: LEAD_SOURCE_INFO,
      ivr: {
        callResults: IVR_CALL_RESULTS.map(({ key, label }) => ({ key, label })),
        departments: await leadService.ivrDepartments(),
      },
      brands: LEAD_BRANDS,
      // Brands whose WhatsApp number is connected (empty: WhatsApp is off).
      whatsapp: { brands: connectedBrands() },
      leadTypes: LEAD_TYPE_INFO,
      statuses: LEAD_STATUS_INFO,
      junkReasons: JUNK_REASONS,
      callOutcomes: CALL_OUTCOMES,
      maxCallAttempts: MAX_CALL_ATTEMPTS,
      views: Object.values(LEAD_VIEWS),
      waitingThresholdsMinutes: WAITING_THRESHOLDS_MINUTES,
      reenquiredWindowDays: REENQUIRED_WINDOW_DAYS,
      limits: {
        countCap: COUNT_CAP,
        bulk: LEAD_LIMITS.bulkIds,
        note: LEAD_LIMITS.note,
        phoneRevealsPerDay: config.leads.phoneRevealDailyLimit,
        exportRows: config.leads.exportMaxRows,
      },
    },
  });
}

export async function listLeads(req, res) {
  sendSuccess(res, { data: await leadService.listLeads(req.user, req.query) });
}

export async function getSummary(req, res) {
  const [summary, missedIvr] = await Promise.all([
    leadService.getSummary(req.user, req.query),
    missedCallCount(req.user),
  ]);
  sendSuccess(res, { data: { ...summary, missedIvr } });
}

/** Missed IVR calls of the person's brand team, waiting to be picked up. */
export async function listMissedIvr(req, res) {
  sendSuccess(res, { data: await listMissedCalls(req.user, req.query) });
}

export async function pickUpMissedIvr(req, res) {
  const lead = await pickUpMissedCall(req.user, req.params.id);
  sendSuccess(res, {
    message: 'The call is yours',
    data: { lead: await leadService.getLead(req.user, lead._id) },
  });
}

export async function getFutureSummary(req, res) {
  sendSuccess(res, { data: await leadService.getFutureSummary(req.user, req.query) });
}

export async function getUpdates(req, res) {
  sendSuccess(res, { data: await leadService.getUpdates(req.user, req.query) });
}

export async function getLead(req, res) {
  sendSuccess(res, { data: { lead: await leadService.getLead(req.user, req.params.id) } });
}

export async function mergeLead(req, res) {
  const keptId = await mergeLeads(req.user, req.params.id, req.body.otherId, getRequestInfo(req));
  sendSuccess(res, { message: 'Leads merged', data: { lead: await leadService.getLead(req.user, keptId) } });
}

export async function listActivity(req, res) {
  sendSuccess(res, { data: await leadService.listActivity(req.user, req.params.id, req.query) });
}

/** Every IVR call from this lead's caller, newest first. */
export async function listIvrCalls(req, res) {
  const lead = await findLeadInScope(req.user, req.params.id);
  sendSuccess(res, { data: { calls: await listCalls(lead._id) } });
}

/** Which brands can be called from the CRM, and whether this person is set up to call. */
export async function callingStatus(req, res) {
  sendSuccess(res, { data: await calling.callingStatus(req.user) });
}

/** Rings the person's phone, then the customer (MyOperator click to call). */
/** Asks the Bolna AI to call this lead. */
export async function placeAiCall(req, res) {
  const call = await aiCalls.placeAiCall(req.user, req.params.id, getRequestInfo(req));
  sendSuccess(res, { statusCode: 201, message: 'The AI is calling them now.', data: { call } });
}

export async function getAiTranscript(req, res) {
  res.set('Cache-Control', 'no-store');
  sendSuccess(res, { data: await aiCalls.getTranscript(req.user, req.params.id, req.params.callId) });
}

export async function placeCall(req, res) {
  const { call, unconfirmed } = await calling.placeCall(req.user, req.params.id, getRequestInfo(req));
  sendSuccess(res, {
    statusCode: 201,
    message: unconfirmed
      ? 'MyOperator didn’t answer in time. If your phone rings, pick up; if not, try again in a minute.'
      : 'Your phone will ring first. Pick up and we’ll connect the customer.',
    data: { call, unconfirmed },
  });
}

/** One call placed from the CRM, so the caller's screen knows when it ends. */
export async function getPlacedCall(req, res) {
  sendSuccess(res, { data: { call: await calling.getCall(req.user, req.params.id, req.params.callId) } });
}

/** One call's recording, streamed from MyOperator (audio, not JSON). Same access as the calls. */
export async function playIvrRecording(req, res) {
  const lead = await findLeadInScope(req.user, req.params.id);
  await streamCallRecording(res, lead, req.params.callId);
}

const CREATE_MESSAGES = {
  [INTAKE_OUTCOMES.CREATED]: 'Lead added',
  [INTAKE_OUTCOMES.MERGED]:
    'This person already has an open lead for this brand. Your enquiry was added to it.',
  [INTAKE_OUTCOMES.DUPLICATE_IGNORED]: 'This enquiry was already recorded.',
};

export async function createLead(req, res) {
  const { lead, outcome } = await ingestLead(
    { ...req.body, source: 'manual' },
    { actor: req.user, placement: manualPlacementFor(req.user) },
  );

  // A merged lead may belong to another team, or be an IVR desk call: only describe it if the
  // caller can open it.
  const visible = isOnIvrDesk(lead) ? canUseIvrDesk(req.user) : isInScope(req.user, lead, LEAD_SCOPE_FIELDS);
  if (visible) await lead.populate(LEAD_DETAIL_POPULATE);

  sendSuccess(res, {
    statusCode: outcome === INTAKE_OUTCOMES.CREATED ? 201 : 200,
    message: visible
      ? CREATE_MESSAGES[outcome]
      : `${CREATE_MESSAGES[outcome]} It's handled by ${isOnIvrDesk(lead) ? 'the IVR desk' : 'another team'}.`,
    data: { outcome, lead: visible ? toLeadDTO(lead, req.user, { detail: true }) : null },
  });
}

export async function addNote(req, res) {
  const activity = await leadService.addNote(req.user, req.params.id, req.body);
  sendSuccess(res, { statusCode: 201, message: 'Note added', data: { activity } });
}

export async function logCall(req, res) {
  const lead = await leadService.logCall(req.user, req.params.id, req.body);
  sendSuccess(res, { message: 'Call logged', data: { lead } });
}

export async function changeStatus(req, res) {
  const lead = await leadService.changeStatus(req.user, req.params.id, req.body);
  sendSuccess(res, { message: 'Status updated', data: { lead } });
}

export async function transferTargets(req, res) {
  sendSuccess(res, { data: { users: await transferService.transferTargets(req.user) } });
}

export async function requestTransfer(req, res) {
  const transfer = await transferService.requestTransfer(req.user, req.params.id, req.body);
  sendSuccess(res, { statusCode: 201, message: 'Transfer request sent', data: { transfer } });
}

export async function listAssignees(req, res) {
  sendSuccess(res, { data: await leadService.listAssignees(req.user, req.query) });
}

/** Teams with their people and lead counts (Leads page team view). */
export async function teamsOverview(req, res) {
  sendSuccess(res, { data: await leadTeams.teamsOverview(req.user) });
}

export async function dashboard(req, res) {
  sendSuccess(res, { data: await leadDashboard(req.user, req.query) });
}

export async function personProfile(req, res) {
  sendSuccess(res, { data: await buildPersonProfile(req.user, req.params.userId, req.query) });
}

export async function moveLeadsFrom(req, res) {
  const result = await leadTeams.moveLeadsFrom(
    req.user,
    req.params.userId,
    { to: req.body.to, toUserId: req.body.toUserId, teamId: req.body.teamId },
    getRequestInfo(req),
  );
  sendSuccess(res, { message: `${result.moved} leads moved`, data: result });
}

export async function assignLeads(req, res) {
  const result = await leadService.assignLeads(req.user, req.body, getRequestInfo(req));
  sendSuccess(res, { message: 'Leads assigned', data: result });
}

export async function revealPhone(req, res) {
  const data = await leadService.revealPhone(req.user, req.params.id, getRequestInfo(req));
  sendSuccess(res, { data });
}

export async function exportLeads(req, res) {
  const plan = await prepareExport(req.user, req.body, getRequestInfo(req));
  const date = new Date().toISOString().slice(0, 10);

  res.status(200);
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="leads-${date}.csv"`,
    'X-Export-Rows': String(plan.rowCount),
    'X-Export-Truncated': String(plan.truncated),
    'Access-Control-Expose-Headers': 'Content-Disposition, X-Export-Rows, X-Export-Truncated',
  });
  await streamExport(res, req.user, plan);
  res.end();
}

// Developer → Fresh start

export async function freshStartStatus(_req, res) {
  sendSuccess(res, { data: await freshStart.freshStartStatus() });
}

export async function startFreshStart(req, res) {
  sendSuccess(res, {
    data: await freshStart.startFreshStart(req.user, getRequestInfo(req), {
      sendWelcome: req.body?.sendWelcome === true,
    }),
  });
}

export async function undoFreshStart(req, res) {
  sendSuccess(res, { data: await freshStart.undoFreshStart(req.user, getRequestInfo(req)) });
}
