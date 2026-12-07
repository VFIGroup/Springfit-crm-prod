import { useEffect, useMemo, useState } from 'react'
import { useLeadConfig } from '../../api/leads'
import { AVATAR_TONES } from '../../constants/tones'

const countFormatter = new Intl.NumberFormat('en-IN')

/** 2914 -> "2,914"; capped counts -> "10,000+". */
export function formatCount(count, capped = false) {
  if (count === undefined || count === null) return ''
  return `${countFormatter.format(count)}${capped ? '+' : ''}`
}

/** Minutes -> "38m", "2h 5m", "3d". */
export function formatDuration(minutes) {
  if (minutes < 60) return `${Math.max(1, Math.floor(minutes))}m`
  if (minutes < 24 * 60) {
    const hours = Math.floor(minutes / 60)
    const rest = Math.floor(minutes % 60)
    return rest ? `${hours}h ${rest}m` : `${hours}h`
  }
  return `${Math.floor(minutes / (24 * 60))}d`
}

/** Compact "time ago" for tables: "just now", "7m ago", "2h ago", "3d ago", then "28 Nov". */
export function formatAgo(date, now = Date.now()) {
  if (!date) return ''
  const minutes = minutesSince(date, now)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${Math.floor(minutes)}m ago`
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))}d ago`
  const value = new Date(date)
  const sameYear = value.getFullYear() === new Date(now).getFullYear()
  return value.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
}

export const minutesSince = (date, now = Date.now()) => (now - new Date(date).getTime()) / 60_000

/**
 * A new lead nobody owns yet is "waiting". Returns null, 'warn' (sun) or 'alert' (rose)
 * based on the thresholds from the server config.
 */
export function waitingLevel(lead, thresholds, now) {
  // History leads are old on purpose: they are not waiting for anyone.
  if (!thresholds || lead.isHistory || lead.status !== 'new' || lead.assignedTo) return null
  const minutes = minutesSince(lead.receivedAt, now)
  if (minutes >= thresholds.alert) return 'alert'
  if (minutes >= thresholds.warn) return 'warn'
  return null
}

/** Received-date presets for the filter. `from` is worked out when the filter is applied. */
export const RECEIVED_RANGES = [
  { key: '', label: 'Any time' },
  { key: 'today', label: 'Today' },
  { key: '7d', label: 'Last 7 days' },
  { key: '30d', label: 'Last 30 days' },
  { key: '90d', label: 'Last 90 days' },
]

export function rangeStart(key, now = new Date()) {
  if (!key) return undefined
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  const days = { today: 0, '7d': 6, '30d': 29, '90d': 89 }[key]
  if (days === undefined) return undefined
  start.setDate(start.getDate() - days)
  return start.toISOString()
}

/** Re-renders every `intervalMs` so "5 min ago" and waiting timers stay current. */
export function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}

const byKey = (list = []) => Object.fromEntries(list.map((item) => [item.key, item]))

/**
 * Labels and tones for sources, brands and statuses, all from GET /leads/config,
 * so the frontend never hard-codes them.
 */
export function useLeadLookups() {
  const config = useLeadConfig()
  return useMemo(() => {
    const data = config.data
    const sources = byKey(data?.sources)
    const brands = byKey(data?.brands)
    const statuses = byKey(data?.statuses)
    return {
      config: data,
      isPending: config.isPending,
      isError: config.isError,
      source: (key) => sources[key] ?? { key, label: key, tone: 'neutral' },
      brand: (key) => brands[key]?.label ?? key,
      status: (key) => statuses[key] ?? { key, label: key, tone: 'neutral' },
    }
  }, [config.data, config.isPending, config.isError])
}

/** Stable avatar colour per id, so a person always gets the same tone. */
export function toneFor(id = '') {
  const sum = [...String(id)].reduce((total, char) => total + char.charCodeAt(0), 0)
  return AVATAR_TONES[sum % AVATAR_TONES.length]
}
