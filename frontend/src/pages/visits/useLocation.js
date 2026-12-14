import { useEffect, useRef, useState } from 'react'
import { api } from '../../lib/api'

/**
 * Phone location for the field app. Browsers only give it on https (or localhost) and after the
 * person allows it, so every error has a plain explanation of what to do.
 */

const MESSAGES = {
  1: 'Location is blocked. Allow location for this site in your browser settings, then try again.',
  2: 'Your phone can’t find its location right now. Step outside or turn on GPS, then try again.',
  3: 'Finding your location took too long. Try again.',
}

export class LocationError extends Error {
  constructor(code, message) {
    super(message ?? MESSAGES[code] ?? 'Could not get your location.')
    this.code = code
  }
}

const toFix = (position) => ({
  lat: position.coords.latitude,
  lng: position.coords.longitude,
  accuracyM: Math.round(position.coords.accuracy),
  at: new Date(position.timestamp).toISOString(),
})

/** One accurate reading: { lat, lng, accuracyM, at }. Rejects with a LocationError. */
export function getPosition({ timeout = 20_000, maximumAge = 15_000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new LocationError(0, 'This browser can’t share location. Use Chrome on your phone.'))
      return
    }
    navigator.geolocation.getCurrentPosition(
      (position) => resolve(toFix(position)),
      (error) => reject(new LocationError(error.code)),
      { enableHighAccuracy: true, timeout, maximumAge },
    )
  })
}

/** Follows the phone's position while `enabled`. Returns { position, error }. */
export function useWatchPosition(enabled = true) {
  const [position, setPosition] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    if (!enabled || !('geolocation' in navigator)) return undefined
    const id = navigator.geolocation.watchPosition(
      (next) => {
        setPosition(toFix(next))
        setError(null)
      },
      (failure) => setError(new LocationError(failure.code)),
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 30_000 },
    )
    return () => navigator.geolocation.clearWatch(id)
  }, [enabled])

  return { position, error }
}

const SEND_EVERY_MS = 2 * 60_000
const KEEP_EVERY_MS = 60_000
const KEEP_AFTER_M = 40

const metresBetween = (a, b) => {
  const toRad = (deg) => (deg * Math.PI) / 180
  const h =
    Math.sin(toRad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(toRad(b.lng - a.lng) / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h))
}

/**
 * While the working day runs (and this page is open), sends the GPS trail every 2 minutes:
 * a point each minute or each 40 m moved. Stops when the server says the day has ended.
 * Phones pause this when the screen is off; that is a browser limit.
 */
export function useDayTracking(active, position) {
  const buffer = useRef([])
  const lastKept = useRef(null)

  useEffect(() => {
    if (!active || !position) return
    const previous = lastKept.current
    const moved = previous ? metresBetween(previous, position) : Infinity
    const waited = previous ? Date.parse(position.at) - Date.parse(previous.at) : Infinity
    if (moved >= KEEP_AFTER_M || waited >= KEEP_EVERY_MS) {
      buffer.current.push(position)
      lastKept.current = position
    }
  }, [active, position])

  useEffect(() => {
    if (!active) return undefined
    const flush = async () => {
      if (buffer.current.length === 0) return
      const points = buffer.current.splice(0, 200)
      try {
        await api.post('/visits/my-day/pings', { points })
      } catch {
        buffer.current.unshift(...points) // offline: try again next time
      }
    }
    const timer = setInterval(flush, SEND_EVERY_MS)
    const onHide = () => document.visibilityState === 'hidden' && flush()
    document.addEventListener('visibilitychange', onHide)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onHide)
      flush()
    }
  }, [active])
}
