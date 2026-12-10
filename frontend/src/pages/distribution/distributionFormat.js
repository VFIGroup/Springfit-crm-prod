/** Labels and small helpers shared by the Distribution Studio and the Leads control strip. */

export const STATUS_INFO = {
  off: { label: 'Off', long: 'Distribution is off', tone: 'neutral', dot: 'bg-muted' },
  live: { label: 'Live', long: 'Live: sharing leads', tone: 'mint', dot: 'bg-src-web' },
  outside_hours: { label: 'Paused', long: 'Outside office hours', tone: 'sun', dot: 'bg-sun-ink' },
}

export const METHODS = [
  { key: 'round_robin', label: 'Round robin', hint: 'Everyone gets equal turns.' },
  { key: 'weighted', label: 'Weighted', hint: 'Turns follow each person’s weight: 2 gets two for every one.' },
  { key: 'fewest_open', label: 'Fewest open', hint: 'Whoever has the fewest open leads goes next.' },
]
export const methodLabel = (key) => METHODS.find((method) => method.key === key)?.label ?? key

export const QUEUE_REASONS = {
  no_team: { label: 'No team for this brand', short: 'No team', tone: 'rose' },
  no_members: { label: 'Nobody in the team’s rotation', short: 'No one available', tone: 'sun' },
  all_at_cap: { label: 'Everyone is at the open-lead limit', short: 'At limit', tone: 'peach' },
  off: { label: 'Distribution is off', short: 'Off', tone: 'neutral' },
  outside_hours: { label: 'Outside office hours', short: 'After hours', tone: 'sun' },
}

export const SOURCE_STYLE = {
  meta: { dot: 'bg-src-meta', tile: 'bg-lavender text-lavender-ink' },
  google: { dot: 'bg-src-google', tile: 'bg-peach text-peach-ink' },
  website: { dot: 'bg-src-web', tile: 'bg-mint text-mint-ink' },
  ivr: { dot: 'bg-sky-ink', tile: 'bg-sky text-sky-ink' },
  manual: { dot: 'bg-muted', tile: 'bg-neutral text-neutral-ink' },
}
export const sourceStyle = (key) => SOURCE_STYLE[key] ?? SOURCE_STYLE.manual

export const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** "35 s", "4 min", "1 h 20 min" */
export function formatWait(ms) {
  if (ms === null || ms === undefined) return '—'
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours < 24) return rest ? `${hours} h ${rest} min` : `${hours} h`
  return `${Math.round(hours / 24)} d`
}

const IST = 'Asia/Kolkata'

/** "Wed 10:00" (IST) */
export function formatShift(iso) {
  return new Date(iso).toLocaleString('en-IN', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: IST })
}

/** "10 Dec 2026" (IST) */
export function formatDay(iso) {
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: IST })
}

/** "14:05:09" (IST) */
export function formatClock(iso) {
  return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: IST })
}

/** 'YYYY-MM-DD' of a moment, in IST (for <input type="date">). */
export function istDateValue(date = new Date()) {
  return new Date(date.getTime() + 330 * 60_000).toISOString().slice(0, 10)
}

/** Midnight IST of a 'YYYY-MM-DD' date, as an ISO string. */
export const istMidnight = (value) => new Date(`${value}T00:00:00+05:30`).toISOString()

export const shiftDays = (value, days) => {
  const date = new Date(`${value}T12:00:00+05:30`)
  date.setUTCDate(date.getUTCDate() + days)
  return istDateValue(date)
}
