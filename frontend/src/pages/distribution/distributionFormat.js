/** Labels, colours and small helpers shared by the Distribution console and the Leads page. */

export const STATUS_INFO = {
  off: { label: 'Off', badge: 'Off', long: 'Distribution is off', tone: 'neutral', dot: 'bg-muted' },
  dry_run: { label: 'Dry run', badge: 'Dry run', long: 'Dry run', tone: 'sky', dot: 'bg-sky-ink' },
  live: { label: 'Live', badge: 'Live', long: 'Live: routing new leads', tone: 'mint', dot: 'bg-src-web' },
  outside_hours: { label: 'Paused', badge: 'Paused', long: 'Outside office hours', tone: 'sun', dot: 'bg-sun-ink' },
}

/** Brand colours for the live flow, legend and team load bars. */
export const BRAND_COLORS = {
  springfit: '#8B7CF6',
  serta: '#3CCFB0',
  simmons: '#F2B544',
  amore: '#EE7BB5',
  durfi: '#5B9DF5',
}
export const brandColor = (key) => BRAND_COLORS[key] ?? '#9A99B0'

/** Source cards in the live flow, in display order. */
export const SOURCE_INFO = [
  { key: 'website', label: 'Website forms', sub: 'Shopify · brand stores' },
  { key: 'meta', label: 'Meta lead ads', sub: 'Facebook · Instagram' },
  { key: 'ivr', label: 'IVR', sub: 'Missed call · Sales line' },
  { key: 'google', label: 'Google Ads', sub: 'Lead form extensions' },
  { key: 'manual', label: 'Walk-in & manual', sub: 'Stores · Admin entry' },
]

export const SOURCE_STYLE = {
  meta: { dot: 'bg-src-meta' },
  google: { dot: 'bg-src-google' },
  website: { dot: 'bg-src-web' },
  ivr: { dot: 'bg-sky-ink' },
  manual: { dot: 'bg-muted' },
}
export const sourceStyle = (key) => SOURCE_STYLE[key] ?? SOURCE_STYLE.manual

export const METHODS = [
  { key: 'round_robin', label: 'Round robin', hint: 'Everyone gets equal turns.' },
  { key: 'weighted', label: 'Weighted', hint: 'Turns follow each person’s weight: 2 gets two for every one.' },
  { key: 'fewest_open', label: 'Fewest open', hint: 'Whoever has the fewest open leads goes next.' },
]
export const methodLabel = (key) => METHODS.find((method) => method.key === key)?.label ?? key

/** Why a lead is waiting or held. */
export const QUEUE_REASONS = {
  no_team: { label: 'No team takes this brand', short: 'no team', tone: 'rose' },
  no_members: { label: 'Nobody in the team’s rotation', short: 'no one in team', tone: 'sun' },
  nobody_online: { label: 'Nobody in the team is online', short: 'no one online', tone: 'sun' },
  all_at_cap: { label: 'Everyone is at the open-lead limit', short: 'at limit', tone: 'peach' },
  off: { label: 'Distribution is off', short: 'distribution off', tone: 'neutral' },
  outside_hours: { label: 'Outside office hours', short: 'after hours', tone: 'sun' },
  before_start: { label: 'Received before the start date', short: 'before start date', tone: 'neutral' },
}
export const reasonText = (key) => QUEUE_REASONS[key] ?? { label: key, short: key, tone: 'neutral' }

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

/** "7 days", "5 h", "12 min" since a moment. */
export function formatAge(iso, now = Date.now()) {
  if (!iso) return ''
  const minutes = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h`
  const days = Math.round(hours / 24)
  return `${days} ${days === 1 ? 'day' : 'days'}`
}

const IST = 'Asia/Kolkata'
const IST_OFFSET_MS = 330 * 60_000

/** "Wed 10:00" (IST) */
export function formatShift(iso) {
  return new Date(iso).toLocaleString('en-IN', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: IST })
}

/** "10 Dec 2026" (IST) */
export function formatDay(iso) {
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: IST })
}

/** "10 Dec 2026, 11:00" (IST) */
export function formatStart(iso) {
  const date = new Date(iso)
  const time = date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: IST })
  return `${formatDay(iso)}, ${time}`
}

/** { date: 'YYYY-MM-DD', time: 'HH:MM' } of a moment, in IST (for date and time inputs). */
export function istParts(date = new Date()) {
  const iso = new Date(date.getTime() + IST_OFFSET_MS).toISOString()
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) }
}

/** ISO string of an IST date and time. */
export const istMoment = (date, time = '00:00') => new Date(`${date}T${time}:00+05:30`).toISOString()

export function shiftDays(date, days) {
  const moment = new Date(`${date}T12:00:00+05:30`)
  moment.setUTCDate(moment.getUTCDate() + days)
  return istParts(moment).date
}
