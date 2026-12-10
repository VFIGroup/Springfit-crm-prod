/** "Priya Sharma" -> "PS" */
export function getInitials(name = '') {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('')
}

/** "Good afternoon · Friday, 4 December" */
export function greetingLine(date = new Date()) {
  const hour = date.getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'
  const weekday = date.toLocaleDateString('en-GB', { weekday: 'long' })
  const dayMonth = date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
  return `${greeting} · ${weekday}, ${dayMonth}`
}

const RELATIVE_UNITS = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
]
const relativeFormatter = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

/** "just now", "5 minutes ago", "yesterday", "3 weeks ago". */
export function formatRelativeTime(value) {
  if (!value) return null
  const seconds = (new Date(value).getTime() - Date.now()) / 1000
  if (Math.abs(seconds) < 45) return 'just now'
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= size || unit === 'minute') {
      return relativeFormatter.format(Math.round(seconds / size), unit)
    }
  }
  return null
}

/** "4 Dec 2026" */
export function formatDate(value) {
  if (!value) return null
  return new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

/** The 12-hour clock every time in the app uses: "2:05 PM". */
export const CLOCK = Object.freeze({ hour: 'numeric', minute: '2-digit', hour12: true })

/** Formats a moment with the given options, writing am/pm in capitals. */
export function formatMoment(value, options, locale = 'en-GB') {
  return new Date(value).toLocaleString(locale, options).replace(/\b(am|pm)\b/i, (meridiem) => meridiem.toUpperCase())
}

/** "4 Dec 2026, 2:05 PM" */
export function formatDateTime(value) {
  if (!value) return null
  return formatMoment(value, { day: 'numeric', month: 'short', year: 'numeric', ...CLOCK })
}

/** "2:05 PM" */
export function formatTime(value) {
  if (!value) return null
  return formatMoment(value, CLOCK)
}

/** 1 -> "1 user", 3 -> "3 users" */
export function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`
}
