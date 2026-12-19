import { useSyncExternalStore } from 'react'

/**
 * Chart colours: theme tokens, so every chart follows the colour theme. chart-1..5 are the
 * categorical slots, in this order (checked with the dataviz palette validator for every theme's
 * surface, including colour-blind simulation: adjacent slots stay apart).
 */
export const CHART = {
  series: ['var(--color-chart-1)', 'var(--color-chart-2)', 'var(--color-chart-3)', 'var(--color-chart-4)', 'var(--color-chart-5)'],
  grid: 'var(--color-line)',
  axis: 'var(--color-muted)',
  ink: 'var(--color-ink)',
  surface: 'var(--color-surface)',
  cursor: 'var(--color-line)',
}

/** Recharts motion: one gentle ease-out; none for people who turned animations off. */
export const CHART_MOTION_MS = 750

const REDUCED = '(prefers-reduced-motion: reduce)'
const subscribeMotion = (onChange) => {
  const query = window.matchMedia?.(REDUCED)
  query?.addEventListener('change', onChange)
  return () => query?.removeEventListener('change', onChange)
}

/** True when the person asked their device for less motion. */
export function useReducedMotion() {
  return useSyncExternalStore(subscribeMotion, () => Boolean(window.matchMedia?.(REDUCED).matches), () => false)
}

/** Props that switch a Recharts series' animation on or off. */
export function useChartMotion() {
  const reduced = useReducedMotion()
  return { isAnimationActive: !reduced, animationDuration: CHART_MOTION_MS, animationEasing: 'ease-out' }
}

const ist = (options) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', ...options })
const dayFmt = ist({ day: 'numeric', month: 'short' })
const weekdayFmt = ist({ weekday: 'short', day: 'numeric', month: 'short' })
const hourFmt = ist({ hour: 'numeric', hour12: true })

/** Axis label and tooltip title for a bucket: "9 am" for hours, "19 Dec" / "Sat, 19 Dec" for days. */
export function bucketLabels(bucket, unit) {
  const date = new Date(bucket.start)
  if (unit === 'hour') {
    const label = hourFmt.format(date).replace(' ', ' ')
    return { label, full: `Today, ${label}` }
  }
  return { label: dayFmt.format(date), full: weekdayFmt.format(date) }
}

/** Time ranges, in the order the switch shows them (the API accepts the same ids). */
export const RANGES = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' },
  { id: '90d', label: '90 days' },
]
