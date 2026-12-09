import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo } from '#utils/request.js';
import * as orgService from './org.service.js';

export async function listRegions(_req, res) {
  const regions = await orgService.listRegions();
  sendSuccess(res, { data: { regions } });
}

export async function createRegion(req, res) {
  const region = await orgService.createRegion(req.user, req.body, getRequestInfo(req));
  sendSuccess(res, { statusCode: 201, message: 'Region created', data: { region } });
}

export async function updateRegion(req, res) {
  const region = await orgService.updateRegion(req.user, req.params.id, req.body, getRequestInfo(req));
  sendSuccess(res, { message: 'Region updated', data: { region } });
}

export async function listTeams(req, res) {
  const teams = await orgService.listTeams(req.user, req.query);
  sendSuccess(res, { data: { teams } });
}

export async function createTeam(req, res) {
  const team = await orgService.createTeam(req.user, req.body, getRequestInfo(req));
  sendSuccess(res, { statusCode: 201, message: 'Team created', data: { team } });
}

export async function updateTeam(req, res) {
  const team = await orgService.updateTeam(req.user, req.params.id, req.body, getRequestInfo(req));
  sendSuccess(res, { message: 'Team updated', data: { team } });
}

export async function updateTeamMember(req, res) {
  const member = await orgService.updateTeamMember(
    req.user,
    req.params.id,
    req.params.userId,
    req.body,
    getRequestInfo(req),
  );
  sendSuccess(res, {
    message: member.inRotation ? 'Back in the rotation' : 'Paused in the rotation',
    data: { member },
  });
}
