/**
 * Small helpers shared by the visit screens: labels, distances, durations, days and links.
 * Labels come from GET /visits/config; the fallbacks keep screens readable while it loads.
 */
import { useVisitConfig } from '../../api/visits'

export const STATUS_FALLBACK = {
  planned: { label: 'Planned', tone: 'sky' },
  in_progress: { label: 'At the shop', tone: 'sun' },
  completed: { label: 'Done', tone: 'mint' },
  missed: { label: 'Missed', tone: 'rose' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
}

/** Solid fill per visit status (dots, numbered bubbles, map pins). */
export const STATUS_DOT = {
  planned: 'bg-accent',
  in_progress: 'bg-sun-solid',
  completed: 'bg-mint-solid',
  missed: 'bg-rose-solid',
  cancelled: 'bg-neutral-solid',
}

export function useVisitLookups() {
  const config = useVisitConfig()
  const find = (list, key) => list?.find((item) => item.key === key)
  const data = config.data
  return {
    config: data,
    settings: data?.settings ?? { checkInRadiusM: 200, shortVisitMinutes: 5 },
    today: data?.today ?? todayIST(),
    status: (key) => find(data?.visitStatuses, key) ?? STATUS_FALLBACK[key] ?? { label: key, tone: 'neutral' },
    purpose: (key) => find(data?.purposes, key)?.label ?? 'Visit',
    dealerStatus: (key) => find(data?.dealerStatuses, key) ?? { label: key, tone: 'neutral' },
    dealerType: (key) => find(data?.dealerTypes, key) ?? { key, label: 'Partner', tone: 'sky' },
    planStatus: (key) => find(data?.planStatuses, key) ?? { label: key, tone: 'neutral' },
    brand: (key) => find(data?.brands, key)?.label ?? key,
  }
}

/** "2026-12-14" for today in India. */
export function todayIST(date = new Date()) {
  return new Date(date.getTime() + 330 * 60_000).toISOString().slice(0, 10)
}

export function addDays(day, count) {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + count)
  return date.toISOString().slice(0, 10)
}

/** Monday of the week `day` falls in. */
export function weekStart(day) {
  const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7
  return addDays(day, -weekday)
}

const dayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const longDayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })

/** "Today", "Tomorrow", "Yesterday" or "Mon 15 Dec". */
export function dayLabel(day, today = todayIST()) {
  if (day === today) return 'Today'
  if (day === addDays(today, 1)) return 'Tomorrow'
  if (day === addDays(today, -1)) return 'Yesterday'
  return dayFormat.format(new Date(`${day}T00:00:00Z`))
}

export const longDay = (day) => longDayFormat.format(new Date(`${day}T00:00:00Z`))
export const shortDay = (day) => dayFormat.format(new Date(`${day}T00:00:00Z`))

const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })
/** "10:42 am" in India time. */
export const clockTime = (value) => (value ? clock.format(new Date(value)).replace(/\s?(am|pm)$/i, (m) => ` ${m.trim().toLowerCase()}`) : '')

/** "40 m", "1.2 km", "15 km". */
export function formatDistance(metres) {
  if (metres === null || metres === undefined || Number.isNaN(metres)) return ''
  if (metres < 1000) return `${Math.max(1, Math.round(metres / 5) * 5)} m`
  const km = metres / 1000
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`
}

/** "12 min", "1 h 5 min". */
export function formatMinutes(minutes) {
  if (minutes === null || minutes === undefined) return ''
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours} h ${rest} min` : `${hours} h`
}

/** "mm:ss" or "h:mm:ss" since a moment, for live timers. */
export function elapsed(from, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - new Date(from).getTime()) / 1000))
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  const pad = (value) => String(value).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

/** Metres between two { lat, lng } points. */
export function distanceM(a, b) {
  if (!a || !b || a.lat === null || b.lat === null || a.lat === undefined || b.lat === undefined) return null
  const toRad = (deg) => (deg * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h))
}

export const hasLocation = (item) => item && item.lat !== null && item.lat !== undefined && item.lng !== null && item.lng !== undefined

/**
 * The shop's real spot (check-in, office or field), not a rough one worked out from its PIN code
 * (`locationApprox`). Only a real spot is good for the check-in distance and turn-by-turn directions.
 */
export const hasExactLocation = (item) => hasLocation(item) && !item.locationApprox

/** Distance to a shop for display: "≈ 2.1 km" when the shop's spot is only rough. */
export const shopDistance = (metres, dealer) => (dealer?.locationApprox ? `≈ ${formatDistance(metres)}` : formatDistance(metres))

/** Google Maps turn-by-turn directions to a point (opens the Maps app on phones). */
export const directionsUrl = ({ lat, lng }) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`

/** Google Maps search for an address, when the shop has no saved location. */
export const searchUrl = (dealer) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([dealer.name, dealer.address, dealer.area, dealer.city].filter(Boolean).join(', '))}`

/** Directions to the shop's real spot; with only a rough spot (or none), a Google Maps search for the shop by name and address. */
export const mapsUrl = (dealer) => (hasExactLocation(dealer) ? directionsUrl(dealer) : searchUrl(dealer))

export const telUrl = (phone) => `tel:${String(phone).replace(/[^\d+]/g, '')}`

/** "Connaught Place, Delhi" */
/** A new store's "New shop" purpose says the same as its "New store" tag, so it isn't repeated. */
export const showPurpose = (visit) => !(visit.dealer?.newStore && visit.purpose === 'new_shop')

export const placeLine = (dealer) => [dealer?.area, dealer?.city].filter(Boolean).join(', ')

/** "Sharma Furniture" -> "SF" */
export function initials(name = '') {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join('')
}

/** Parses "28.61, 77.20" or a Google Maps link into { lat, lng }. */
export function parseCoordinates(text) {
  const match = /(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/.exec(String(text ?? ''))
  if (!match) return null
  const lat = Number(match[1])
  const lng = Number(match[2])
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null
}

/** The four feedback boxes after a visit. */
export const FEEDBACK_FIELDS = [
  { key: 'said', label: 'What the dealer said', hint: 'Their mood, sales, what customers ask for' },
  { key: 'needs', label: 'What they need', hint: 'Stock, sizes, display, samples' },
  { key: 'support', label: 'Support they asked for', hint: 'Payment, delivery, a complaint, training' },
  { key: 'suggestions', label: 'Suggestions', hint: 'Offers, ideas, competitor news' },
]
