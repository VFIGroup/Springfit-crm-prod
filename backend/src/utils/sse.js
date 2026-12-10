/**
 * Server-Sent Events helper shared by the live streams (notifications, distribution).
 *
 * - Read by the browser with fetch(), so the access token travels in the Authorization header.
 * - Closes when the access token expires (at most 15 minutes): the client refreshes the token and
 *   reconnects, so a deactivated or signed-out user stops receiving events.
 * - Sends a comment every 25 s so proxies (nginx: 60 s read timeout) keep it open.
 */
import { verifyAccessToken } from '#utils/jwt.js';

const HEARTBEAT_MS = 25_000;
const MAX_STREAM_MS = 15 * 60 * 1000;

/**
 * Opens the stream on `res` and returns a `send(event)` function.
 * @param {() => void} onClose  cleanup (unsubscribe) when the client goes away
 */
export function openEventStream(req, res, onClose) {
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
  res.write('retry: 5000\n\n');

  const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
  const expiry = setTimeout(() => res.end(), lifetimeMs);
  req.on('close', () => {
    clearInterval(heartbeat);
    clearTimeout(expiry);
    onClose?.();
  });

  return (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
}
