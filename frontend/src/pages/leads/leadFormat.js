import { useEffect, useMemo, useState } from 'react'
import { useLeadConfig } from '../../api/leads'
import { CLOCK, formatMoment } from '../../lib/format'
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

/**
 * Received-date filter. The URL keeps a short `range` value:
 *   preset        today, yesterday, 24h, 7d, 30d, 90d   (7d = today and the 6 days before)
 *   last N        last-6h, last-45d                     (rolling, from now)
 *   custom        2026-12-01T09:00~2026-12-09T18:00     (local time, either side optional)
 * `from`/`to` are worked out when the filter is applied, so "today" stays today.
 */
export const RECEIVED_RANGES = [
  { key: '', label: 'Any time' },
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: '24h', label: 'Last 24 hours' },
  { key: '7d', label: 'Last 7 days' },
  { key: '30d', label: 'Last 30 days' },
  { key: '90d', label: 'Last 90 days' },
]

const HOUR_MS = 60 * 60 * 1000
const LAST_PATTERN = /^last-(\d{1,4})([hd])$/
const CUSTOM_SEPARATOR = '~'

const startOfDay = (date) => {
  const copy = new Date(date)
  copy.setHours(0, 0, 0, 0)
  return copy
}

export const lastRange = (amount, unit) => `last-${amount}${unit}`
export const customRange = (from, to) => `${from ?? ''}${CUSTOM_SEPARATOR}${to ?? ''}`

/** { from?: Date, to?: Date } for a range value. Unknown values mean no limit. */
export function rangeBounds(range, now = new Date()) {
  if (!range) return {}
  if (range.includes(CUSTOM_SEPARATOR)) {
    const [from, to] = range.split(CUSTOM_SEPARATOR).map((part) => (part ? new Date(part) : undefined))
    return {
      from: from && !Number.isNaN(from.getTime()) ? from : undefined,
      to: to && !Number.isNaN(to.getTime()) ? to : undefined,
    }
  }
  const last = LAST_PATTERN.exec(range)
  if (last) {
    const hours = Number(last[1]) * (last[2] === 'd' ? 24 : 1)
    return { from: new Date(now.getTime() - hours * HOUR_MS) }
  }
  const today = startOfDay(now)
  switch (range) {
    case 'today':
      return { from: today }
    case 'yesterday':
      return { from: new Date(today.getTime() - 24 * HOUR_MS), to: new Date(today.getTime() - 1) }
    case '24h':
      return { from: new Date(now.getTime() - 24 * HOUR_MS) }
    default: {
      const days = { '7d': 6, '30d': 29, '90d': 89 }[range]
      if (days === undefined) return {}
      const from = new Date(today)
      from.setDate(from.getDate() - days)
      return { from }
    }
  }
}

/** Short label for the filter button and chip. */
export function describeRange(range) {
  if (!range) return 'Any time'
  const preset = RECEIVED_RANGES.find((item) => item.key === range)
  if (preset) return preset.label
  const last = LAST_PATTERN.exec(range)
  if (last) {
    const amount = Number(last[1])
    const unit = last[2] === 'd' ? 'day' : 'hour'
    return `Last ${amount} ${unit}${amount === 1 ? '' : 's'}`
  }
  if (range.includes(CUSTOM_SEPARATOR)) {
    const { from, to } = rangeBounds(range)
    const short = (date) => formatMoment(date, { day: 'numeric', month: 'short', ...CLOCK })
    if (from && to) return `${short(from)} – ${short(to)}`
    if (from) return `Since ${short(from)}`
    if (to) return `Until ${short(to)}`
  }
  return 'Any time'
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
