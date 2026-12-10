/**
 * Who is online: someone with the CRM open has a live notification stream (every signed-in
 * screen keeps one). A short grace period covers reconnects (token refresh, network blips).
 *
 * In-process, like the event bus. With several API processes, keep this in Redis instead.
 */
import { listenerCount } from './notification.bus.js';

const GRACE_MS = 90_000;
const lastSeen = new Map(); // userId -> ms

/** Call when a person's stream closes. */
export function markSeen(userId) {
  lastSeen.set(String(userId), Date.now());
}

export function isOnline(userId, now = Date.now()) {
  const id = String(userId);
  return listenerCount(id) > 0 || now - (lastSeen.get(id) ?? 0) < GRACE_MS;
}
