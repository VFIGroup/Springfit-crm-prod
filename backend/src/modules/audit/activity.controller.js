import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo } from '#utils/request.js';
import * as activityService from './activity.service.js';

export function catalog(_req, res) {
  sendSuccess(res, { data: activityService.catalog() });
}

export async function list(req, res) {
  sendSuccess(res, { data: await activityService.listActivity(req.query) });
}

export async function summary(req, res) {
  sendSuccess(res, { data: await activityService.activitySummary(req.query) });
}

export async function people(_req, res) {
  sendSuccess(res, { data: { people: await activityService.listPeople() } });
}

export async function person(req, res) {
  sendSuccess(res, { data: await activityService.personActivity(req.user, req.params.userId) });
}

export async function sessions(req, res) {
  sendSuccess(res, { data: await activityService.liveSessions(req.user) });
}

export async function revokeSession(req, res) {
  await activityService.revokeSession(req.user, req.params.sessionId, getRequestInfo(req));
  sendSuccess(res, { message: 'That device is signed out' });
}

export async function signOutEverywhere(req, res) {
  const data = await activityService.signOutEverywhere(req.user, req.params.userId, getRequestInfo(req));
  sendSuccess(res, { message: 'Signed out of every device', data });
}

export async function exportActivity(req, res) {
  const { csv, rowCount, truncated } = await activityService.exportActivity(
    req.user,
    req.body,
    getRequestInfo(req),
  );
  const date = new Date().toISOString().slice(0, 10);
  res.status(200);
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="activity-${date}.csv"`,
    'X-Export-Rows': String(rowCount),
    'X-Export-Truncated': String(truncated),
    'Access-Control-Expose-Headers': 'Content-Disposition, X-Export-Rows, X-Export-Truncated',
  });
  res.send(csv);
}
