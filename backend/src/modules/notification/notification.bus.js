/**
 * In-process publish/subscribe for live notifications (the SSE stream subscribes, notify()
 * publishes). Fine for one server process. With several processes or servers, replace the
 * emitter with Redis pub/sub here; nothing else changes.
 */
import { EventEmitter } from 'node:events';

const emitter = new EventEmitter();
emitter.setMaxListeners(0); // one listener per open browser tab

const channel = (userId) => `user:${userId}`;

export function publish(userId, event) {
  emitter.emit(channel(userId), event);
}

/** @returns {() => void} unsubscribe */
export function subscribe(userId, listener) {
  emitter.on(channel(userId), listener);
  return () => emitter.off(channel(userId), listener);
}

export function listenerCount(userId) {
  return emitter.listenerCount(channel(userId));
}

/**
 * Topics everyone allowed can listen to (e.g. 'distribution' for the live distribution view).
 * Who may subscribe is checked by the route, not here.
 */
const topic = (name) => `topic:${name}`;

export function publishTopic(name, event) {
  emitter.emit(topic(name), event);
}

/** @returns {() => void} unsubscribe */
export function subscribeTopic(name, listener) {
  emitter.on(topic(name), listener);
  return () => emitter.off(topic(name), listener);
}

export function topicListenerCount(name) {
  return emitter.listenerCount(topic(name));
}

/** Sends an event to everyone who has the CRM open (e.g. "reload your lead lists"). */
export function publishAll(event) {
  for (const name of emitter.eventNames()) {
    if (typeof name === 'string' && name.startsWith('user:')) emitter.emit(name, event);
  }
}
