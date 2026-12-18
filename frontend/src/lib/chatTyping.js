import { useSyncExternalStore } from 'react'

/**
 * Who is typing in which chat right now ("Asha is typing…"). Fed by the live stream; an entry
 * disappears by itself a few seconds after the last "typing" signal.
 */
const TYPING_MS = 4500
const EMPTY = Object.freeze([])

const timers = new Map() // "chat:user" -> timeout
const names = new Map() // chat -> Map(user -> name)
const listeners = new Set()
let snapshot = {} // chat -> [names], replaced (never changed) so React can compare

function publish() {
  const next = {}
  for (const [chat, people] of names) if (people.size > 0) next[chat] = [...people.values()]
  snapshot = next
  for (const listener of listeners) listener()
}

export function setTyping(conversationId, user) {
  const key = `${conversationId}:${user.id}`
  clearTimeout(timers.get(key))
  const people = names.get(conversationId) ?? new Map()
  people.set(user.id, user.name)
  names.set(conversationId, people)
  timers.set(
    key,
    setTimeout(() => clearTyping(conversationId, user.id), TYPING_MS),
  )
  publish()
}

/** Someone stopped typing (their message arrived, or the signals stopped). */
export function clearTyping(conversationId, userId) {
  const key = `${conversationId}:${userId}`
  clearTimeout(timers.get(key))
  timers.delete(key)
  const people = names.get(conversationId)
  if (people?.delete(userId)) publish()
}

const subscribe = (listener) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Names of the people typing in this chat (stable array while nothing changes). */
export function useTypingNames(conversationId) {
  return useSyncExternalStore(
    subscribe,
    () => snapshot[conversationId] ?? EMPTY,
    () => EMPTY,
  )
}

/** All chats at once, for the chat list. */
export function useTypingByChat() {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => ({}),
  )
}
