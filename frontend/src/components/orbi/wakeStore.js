import { useSyncExternalStore } from 'react'

/**
 * Whether "Hey Orbi" is on for this person on this device. Switched in the Account window, used by
 * the Orbi launcher. Kept in localStorage so it survives a reload; the key starts with "vfi.orbi.",
 * so signing out turns it off (AuthProvider clears those keys).
 */
/** "Hey Orbi" is for Developers only for now (2026-12-22): nobody else can switch it on or use it. */
export const canUseHeyOrbi = (user) => user?.role?.slug === 'developer'

const keyFor = (userId) => `vfi.orbi.wake.${userId}`
const listeners = new Set()

function read(userId) {
  try {
    return Boolean(userId) && localStorage.getItem(keyFor(userId)) === '1'
  } catch {
    return false
  }
}

function subscribe(listener) {
  listeners.add(listener)
  window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

export function setWakeOn(userId, on) {
  try {
    if (on) localStorage.setItem(keyFor(userId), '1')
    else localStorage.removeItem(keyFor(userId))
  } catch {
    // storage blocked: it stays as it was
  }
  for (const listener of listeners) listener()
}

export function useWakeOn(userId) {
  return useSyncExternalStore(subscribe, () => read(userId), () => false)
}
