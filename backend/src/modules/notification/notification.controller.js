import { sendSuccess } from '#utils/api-response.js';
import { ApiError } from '#utils/api-error.js';
import { verifyAccessToken } from '#utils/jwt.js';
import { listenerCount, subscribe } from './notification.bus.js';
import * as notificationService from './notification.service.js';

const HEARTBEAT_MS = 25_000; // under nginx's 60 s read timeout
const MAX_STREAM_MS = 15 * 60 * 1000;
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

/**
 * Live notifications as Server-Sent Events. The browser reads it with fetch() (so the access
 * token travels in the Authorization header, never in the URL).
 *
 * The stream closes when the access token expires (at most 15 minutes): the client refreshes the
 * token and reconnects, so a deactivated or signed-out user stops receiving events.
 */
export async function stream(req, res) {
  const userId = req.user.id;
  if (listenerCount(userId) >= MAX_STREAMS_PER_USER) {
    throw ApiError.tooManyRequests('Too many open tabs. Close some and reload.', {
      code: 'TOO_MANY_STREAMS',
    });
  }

  const token = req.get('authorization').split(' ')[1];
  const { exp } = verifyAccessToken(token);
  const lifetimeMs = Math.max(1000, Math.min(exp * 1000 - Date.now(), MAX_STREAM_MS));

  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    // no-transform: the compression middleware skips it (compression would hold events back).
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // nginx: pass events through immediately
  });
  res.flushHeaders();

  const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
  res.write('retry: 5000\n\n');
  send({ type: 'ready', unreadCount: await notificationService.unreadCount(userId) });

  const unsubscribe = subscribe(userId, send);
  const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
  const expiry = setTimeout(() => res.end(), lifetimeMs);

  req.on('close', () => {
    unsubscribe();
    clearInterval(heartbeat);
    clearTimeout(expiry);
  });
}
