import {
  DownloadIcon,
  KeyIcon,
  MapPinIcon,
  PipelineIcon,
  ShieldIcon,
  SlidersIcon,
  TicketIcon,
} from '../../../components/icons'

export const PERIODS = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: '7d', label: 'Last 7 days' },
  { key: '30d', label: 'Last 30 days' },
  { key: '90d', label: 'Last 90 days' },
  { key: 'all', label: 'All time' },
  { key: 'custom', label: 'Pick dates' },
]
export const DEFAULT_PERIOD = '7d'

const startOfDay = (date) => {
  const day = new Date(date)
  day.setHours(0, 0, 0, 0)
  return day
}
const endOfDay = (date) => {
  const day = new Date(date)
  day.setHours(23, 59, 59, 999)
  return day
}
const daysAgo = (count) => {
  const day = new Date()
  day.setDate(day.getDate() - count)
  return day
}

/** 'YYYY-MM-DD' in local time, for date inputs. */
export const toDayInput = (date) => {
  const day = new Date(date)
  const pad = (value) => String(value).padStart(2, '0')
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
}

/** { from, to } as ISO strings for a period (custom: the two picked days, whole days). */
export function periodRange(period, fromDay, toDay) {
  switch (period) {
    case 'today':
      return { from: startOfDay(new Date()).toISOString() }
    case 'yesterday':
      return { from: startOfDay(daysAgo(1)).toISOString(), to: endOfDay(daysAgo(1)).toISOString() }
    case '30d':
      return { from: startOfDay(daysAgo(29)).toISOString() }
    case '90d':
      return { from: startOfDay(daysAgo(89)).toISOString() }
    case 'all':
      return {}
    case 'custom':
      return {
        ...(fromDay && { from: startOfDay(`${fromDay}T00:00:00`).toISOString() }),
        ...(toDay && { to: endOfDay(`${toDay}T00:00:00`).toISOString() }),
      }
    default:
      return { from: startOfDay(daysAgo(6)).toISOString() }
  }
}

/** The page the entry is about, when there is one to open. */
export function targetLink(target) {
  if (!target?.id) return null
  switch (target.type) {
    case 'user':
      return `/admin/users?user=${target.id}`
    case 'lead':
      return `/leads?lead=${target.id}`
    case 'customer':
      return `/customers/${target.id}`
    case 'ticket':
      return `/tickets/${target.id}`
    case 'role':
      return '/admin/roles'
    case 'team':
    case 'region':
      return '/admin/teams'
    default:
      return null
  }
}

const TARGET_NOUN = {
  user: 'Person',
  lead: 'Lead',
  customer: 'Customer',
  ticket: 'Ticket',
  role: 'Role',
  team: 'Team',
  region: 'Region',
  dealer: 'Shop',
  shop: 'Shop',
  warranty: 'Warranty',
  settings: 'Settings',
  service_settings: 'Service settings',
  customer_import: 'Import',
  distribution: 'Distribution',
  MetaPageConnection: 'Facebook page',
}
export const targetNoun = (type) => TARGET_NOUN[type] ?? 'Record'

const dayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
const dayFormatWithYear = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})

/** "Today", "Yesterday", "Monday, 14 December" (with the year when it isn't this year). */
export function dayHeading(value) {
  const day = toDayInput(value)
  if (day === toDayInput(new Date())) return 'Today'
  if (day === toDayInput(daysAgo(1))) return 'Yesterday'
  const date = new Date(value)
  return (date.getFullYear() === new Date().getFullYear() ? dayFormat : dayFormatWithYear).format(date)
}

/** [{ day, heading, entries }] in feed order. */
export function groupByDay(entries) {
  const groups = []
  for (const entry of entries) {
    const day = toDayInput(entry.at)
    const last = groups.at(-1)
    if (last?.day === day) last.entries.push(entry)
    else groups.push({ day, heading: dayHeading(entry.at), entries: [entry] })
  }
  return groups
}

export const METHOD_LABEL = { password: 'Password', email_code: 'Email code' }

export const CATEGORY_ICON = {
  sign_in: KeyIcon,
  access: ShieldIcon,
  data: DownloadIcon,
  leads: PipelineIcon,
  service: TicketIcon,
  visits: MapPinIcon,
  settings: SlidersIcon,
}

/** Soft background + ink for the round category badge in the feed; tone wins over category. */
export function badgeTone(entry) {
  if (entry.tone === 'rose') return 'rose'
  if (entry.tone === 'sun') return 'sun'
  if (entry.tone === 'mint') return 'mint'
  return { sign_in: 'lavender', access: 'sky', data: 'peach', leads: 'lavender', service: 'sky', visits: 'mint' }[
    entry.category
  ] ?? 'neutral'
}

/** "From → to" rows for the details panel, from an audit entry's changes. */
export function changeRows(changes) {
  if (!changes || typeof changes !== 'object') return []
  const show = (value) => {
    if (value === null || value === undefined || value === '') return '—'
    if (typeof value === 'boolean') return value ? 'Yes' : 'No'
    if (typeof value === 'object') return JSON.stringify(value)
    return String(value)
  }
  return Object.entries(changes).map(([field, value]) =>
    value && typeof value === 'object' && !Array.isArray(value) && 'from' in value && 'to' in value
      ? { field, from: show(value.from), to: show(value.to) }
      : { field, value: show(value) },
  )
}

export const humanizeKey = (key) => {
  const text = String(key)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}
