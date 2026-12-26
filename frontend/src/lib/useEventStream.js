import { useEffect, useRef } from 'react'
import { api } from './api'

const MIN_RETRY_MS = 2_000
const MAX_RETRY_MS = 60_000
const QUICK_RECONNECT_MS = 300 // the server closes streams when the sign-in token runs out

/** The JSON payload of one Server-Sent Events block (its `data:` lines), or null. */
function parseEvent(block) {
  const data = block
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart())
    .join('\n')
  if (!data) return null // heartbeat comment or retry hint
  try {
    return JSON.parse(data)
  } catch {
    return null
  }
}

/**
 * Keeps a live Server-Sent Events connection to `path` open while `enabled`.
 *
 * - The access token goes in the Authorization header (fetch streaming), never in the URL.
 * - Reconnects on its own: quickly when the server ends the stream (token expiry), with growing
 *   waits after errors, and at once when the device comes back online.
 * - `onEvent(event, { reconnected })`: `reconnected` is true for the `ready` event of a
 *   reconnection, so callers can refetch anything they may have missed.
 */
export function useEventStream(path, onEvent, { enabled = true } = {}) {
  const handler = useRef(onEvent)
  useEffect(() => {
    handler.current = onEvent
  }, [onEvent])

  useEffect(() => {
    if (!enabled) return undefined
    let stopped = false
    let controller = null
    let retryTimer = null
    let failures = 0
    let connectedBefore = false

    function scheduleReconnect(delay) {
      if (stopped) return
      clearTimeout(retryTimer)
      retryTimer = setTimeout(connect, delay)
    }

    async function connect() {
      if (stopped) return
      controller = new AbortController()
      try {
        const response = await api.stream(path, { signal: controller.signal })
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ''
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += value.replace(/\r\n?/g, '\n')
          let boundary = buffer.indexOf('\n\n')
          while (boundary !== -1) {
            const event = parseEvent(buffer.slice(0, boundary))
            buffer = buffer.slice(boundary + 2)
            if (event) {
              const reconnected = event.type === 'ready' && connectedBefore
              if (event.type === 'ready') {
                failures = 0
                connectedBefore = true
              }
              handler.current(event, { reconnected })
            }
            boundary = buffer.indexOf('\n\n')
          }
        }
        scheduleReconnect(QUICK_RECONNECT_MS)
      } catch (error) {
        // If the session ended, the auth provider signs out and this effect is cleaned up.
        if (stopped || error?.name === 'AbortError') return
        failures += 1
        const wait = Math.min(MAX_RETRY_MS, MIN_RETRY_MS * 2 ** (failures - 1))
        scheduleReconnect(wait + Math.random() * 1000)
      }
    }

    function onOnline() {
      failures = 0
      controller?.abort()
      scheduleReconnect(0)
    }

    // Leaving the page (another address, not a click inside the CRM): the browser may keep it frozen
    // for Back, with this connection still open. A few of those use up the six connections a browser
    // allows per site on HTTP/1.1, and the next page hangs. So close it, and open it again on Back.
    function onPageHide() {
      clearTimeout(retryTimer)
      controller?.abort()
    }
    function onPageShow(event) {
      if (event.persisted) scheduleReconnect(0)
    }

    connect()
    window.addEventListener('online', onOnline)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      stopped = true
      clearTimeout(retryTimer)
      controller?.abort()
      window.removeEventListener('online', onOnline)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [path, enabled])
}
