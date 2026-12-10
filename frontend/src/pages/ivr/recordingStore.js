import { useSyncExternalStore } from 'react'
import { fetchIvrRecording } from '../../api/ivr'

/**
 * One audio player for the whole app, so only one call recording plays at a time. The desk
 * table's play button and the call history's player read the same state.
 *
 * Recordings are downloaded through the CRM (signed-in request) and kept in memory for a few
 * replays; nothing is saved to disk.
 */
const CACHE_LIMIT = 8
const IDLE = Object.freeze({ key: null, status: 'idle', time: 0, duration: 0, error: null })

const cache = new Map() // key -> object URL, most recently used last
const listeners = new Set()
let state = IDLE
let audio = null
let download = null // AbortController of the download in progress

const keyOf = (leadId, callId) => `${leadId}:${callId}`

function set(changes) {
  state = { ...state, ...changes }
  for (const listener of listeners) listener()
}

function player() {
  if (audio) return audio
  audio = new Audio()
  audio.addEventListener('timeupdate', () => state.key && set({ time: audio.currentTime }))
  audio.addEventListener('durationchange', () => {
    if (state.key && Number.isFinite(audio.duration)) set({ duration: audio.duration })
  })
  audio.addEventListener('playing', () => state.key && set({ status: 'playing' }))
  audio.addEventListener('pause', () => state.status === 'playing' && set({ status: 'paused' }))
  audio.addEventListener('ended', () => {
    audio.currentTime = 0
    set({ status: 'paused', time: 0 })
  })
  audio.addEventListener('error', () => {
    if (state.key && audio.getAttribute('src')) set({ status: 'error', error: "This recording can't be played." })
  })
  return audio
}

async function urlFor(key, leadId, callId, signal) {
  if (cache.has(key)) {
    const url = cache.get(key)
    cache.delete(key)
    cache.set(key, url)
    return url
  }
  const url = URL.createObjectURL(await fetchIvrRecording(leadId, callId, { signal }))
  cache.set(key, url)
  for (const [oldKey, oldUrl] of cache) {
    if (cache.size <= CACHE_LIMIT) break
    cache.delete(oldKey)
    URL.revokeObjectURL(oldUrl)
  }
  return url
}

/** Stops whatever is playing (only if it belongs to `leadId`, when given). */
export function stopRecording(leadId) {
  if (!state.key || (leadId && !state.key.startsWith(`${leadId}:`))) return
  download?.abort()
  download = null
  if (audio) {
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
  state = IDLE
  for (const listener of listeners) listener()
}

/** Play, pause or resume this call's recording. Starting one stops any other. */
export async function toggleRecording(leadId, callId) {
  const key = keyOf(leadId, callId)
  const element = player()
  if (state.key === key) {
    if (state.status === 'playing') return element.pause()
    if (state.status === 'paused') return element.play().catch(() => {})
    if (state.status === 'loading') return undefined
  }
  stopRecording()
  const controller = new AbortController()
  download = controller
  set({ key, status: 'loading', time: 0, duration: 0, error: null })
  try {
    const url = await urlFor(key, leadId, callId, controller.signal)
    if (download !== controller) return undefined // stopped, or another recording started
    download = null
    element.src = url
    await element.play()
  } catch (error) {
    if (error.name === 'AbortError' || state.key !== key) return undefined
    set({ status: 'error', error: error.message || "Couldn't play the recording." })
  }
  return undefined
}

export function seekRecording(leadId, callId, seconds) {
  if (state.key !== keyOf(leadId, callId) || !audio) return
  audio.currentTime = seconds
  set({ time: seconds })
}

function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const snapshot = () => state

/** This call's player: { status: 'idle' | 'loading' | 'playing' | 'paused' | 'error', time, duration, error }. */
export function useRecording(leadId, callId) {
  const current = useSyncExternalStore(subscribe, snapshot)
  return current.key === keyOf(leadId, callId) ? current : IDLE
}
