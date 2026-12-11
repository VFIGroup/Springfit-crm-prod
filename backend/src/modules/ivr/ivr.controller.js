import * as leadService from '#modules/lead/lead.service.js';
import { subscribeTopic, topicListenerCount } from '#modules/notification/notification.bus.js';
import { sendSuccess } from '#utils/api-response.js';
import { ApiError } from '#utils/api-error.js';
import { getRequestInfo } from '#utils/request.js';
import { openEventStream } from '#utils/sse.js';
import * as ivrService from './ivr.service.js';

const MAX_STREAMS = 100; // live desk views open at once

export async function getOverview(req, res) {
  sendSuccess(res, { data: await ivrService.getOverview(req.user) });
}

export async function getSummary(req, res) {
  sendSuccess(res, { data: await ivrService.getSummary(req.user) });
}

export async function listLeads(req, res) {
  sendSuccess(res, { data: await ivrService.listDeskLeads(req.user, req.query) });
}

export async function assignLead(req, res) {
  const lead = await ivrService.assignDeskLead(req.user, req.params.id, req.body);
  const taken = !req.body.userId || req.body.userId === req.user.id;
  sendSuccess(res, {
    message: taken ? 'The call is yours' : 'Call assigned',
    data: { lead: await leadService.getLead(req.user, lead._id) },
  });
}

export async function handOver(req, res) {
  const lead = await ivrService.handOver(req.user, req.params.id, req.body);
  sendSuccess(res, {
    message: req.body.to === 'person' ? 'Handed over' : 'Sent to the brand team',
    data: { lead: { id: String(lead._id), assignedTo: lead.assignedTo ? String(lead.assignedTo) : null } },
  });
}

export async function getAgents(_req, res) {
  sendSuccess(res, { data: await ivrService.getAgents() });
}

export async function linkAgent(req, res) {
  const agent = await ivrService.linkAgent(req.user, req.params.id, req.body.userId, getRequestInfo(req));
  const message = agent.user
    ? `${agent.name} is ${agent.user.name}${agent.given ? ` · ${agent.given} answered calls given to them` : ''}`
    : `${agent.name} unlinked`;
  sendSuccess(res, { message, data: { agent } });
}

export async function handoverTargets(_req, res) {
  sendSuccess(res, { data: { people: await ivrService.listHandoverTargets() } });
}

export async function updateSettings(req, res) {
  const settings = await ivrService.updateSettings(req.user, req.body, getRequestInfo(req));
  sendSuccess(res, { message: 'IVR desk settings saved', data: { settings } });
}

export async function listCandidates(_req, res) {
  sendSuccess(res, { data: { people: await ivrService.listCandidates() } });
}

export async function addMember(req, res) {
  const member = await ivrService.addMember(req.user, req.body.userId, getRequestInfo(req));
  sendSuccess(res, { statusCode: 201, message: `${member.name} is on the IVR desk`, data: { member } });
}

export async function updateMember(req, res) {
  const member = await ivrService.updateMember(req.user, req.params.userId, req.body, getRequestInfo(req));
  sendSuccess(res, {
    message: member.inRotation ? `${member.name} is taking calls again` : `${member.name} is paused`,
    data: { member },
  });
}

export async function removeMember(req, res) {
  const member = await ivrService.removeMember(req.user, req.params.userId, getRequestInfo(req));
  sendSuccess(res, { message: `${member.name} is off the IVR desk`, data: { member } });
}

/** Live desk events (new calls, assignments, handovers) as Server-Sent Events. */
export async function stream(req, res) {
  if (topicListenerCount(ivrService.IVR_TOPIC) >= MAX_STREAMS) {
    throw ApiError.tooManyRequests('Too many live views open. Close some and reload.', {
      code: 'TOO_MANY_STREAMS',
    });
  }
  let unsubscribe = () => {};
  const send = openEventStream(req, res, () => unsubscribe());
  send({ type: 'ready' });
  unsubscribe = subscribeTopic(ivrService.IVR_TOPIC, send);
}
