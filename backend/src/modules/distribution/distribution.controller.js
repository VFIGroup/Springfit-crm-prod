import { topicListenerCount, subscribeTopic } from '#modules/notification/notification.bus.js';
import { sendSuccess } from '#utils/api-response.js';
import { ApiError } from '#utils/api-error.js';
import { getRequestInfo } from '#utils/request.js';
import { openEventStream } from '#utils/sse.js';
import * as distributionService from './distribution.service.js';

const MAX_STREAMS = 50; // live views open at once (it's a Super Admin screen)

export async function getOverview(_req, res) {
  sendSuccess(res, { data: await distributionService.getOverview() });
}

export async function getStatus(_req, res) {
  sendSuccess(res, { data: await distributionService.getStatus() });
}

export async function getSettings(_req, res) {
  sendSuccess(res, {
    data: { settings: distributionService.toSettingsDTO(await distributionService.getSettings()) },
  });
}

export async function updateSettings(req, res) {
  const settings = await distributionService.updateSettings(req.user, req.body, getRequestInfo(req));
  sendSuccess(res, {
    message: settings.enabled ? 'Distribution settings saved' : 'Distribution is off',
    data: { settings },
  });
}

export async function preview(req, res) {
  sendSuccess(res, { data: await distributionService.previewDistribution(req.query) });
}

export async function listEvents(req, res) {
  sendSuccess(res, { data: await distributionService.listEvents(req.query) });
}

/** Live distribution events (leads arriving, assigned, waiting) as Server-Sent Events. */
export async function stream(req, res) {
  if (topicListenerCount(distributionService.DISTRIBUTION_TOPIC) >= MAX_STREAMS) {
    throw ApiError.tooManyRequests('Too many live views open. Close some and reload.', {
      code: 'TOO_MANY_STREAMS',
    });
  }
  let unsubscribe = () => {};
  const send = openEventStream(req, res, () => unsubscribe());
  send({ type: 'ready' });
  unsubscribe = subscribeTopic(distributionService.DISTRIBUTION_TOPIC, send);
}
