import { sendSuccess } from '#utils/api-response.js';
import { ApiError } from '#utils/api-error.js';
import { openEventStream } from '#utils/sse.js';
import { listenerCount, subscribe } from './notification.bus.js';
import * as notificationService from './notification.service.js';
import { markSeen } from './presence.js';

const MAX_STREAMS_PER_USER = 8; // open tabs/devices

export async function listNotifications(req, res) {
  sendSuccess(res, { data: await notificationService.listNotifications(req.user.id, req.query) });
}

export async function getUnreadCount(req, res) {
  sendSuccess(res, { data: { unreadCount: await notificationService.unreadCount(req.user.id) } });
}

export async function markRead(req, res) {
  sendSuccess(res, { data: await notificationService.markRead(req.user.id, req.params.id) });
}

export async function markAllRead(req, res) {
  sendSuccess(res, { data: await notificationService.markAllRead(req.user.id) });
}

/** Live notifications as Server-Sent Events (see utils/sse.js). */
export async function stream(req, res) {
  const userId = req.user.id;
  if (listenerCount(userId) >= MAX_STREAMS_PER_USER) {
    throw ApiError.tooManyRequests('Too many open tabs. Close some and reload.', {
      code: 'TOO_MANY_STREAMS',
    });
  }

  let unsubscribe = () => {};
  const send = openEventStream(req, res, () => {
    unsubscribe();
    markSeen(userId); // still counts as online for a short while (reconnects)
  });
  send({ type: 'ready', unreadCount: await notificationService.unreadCount(userId) });
  unsubscribe = subscribe(userId, send);
}
