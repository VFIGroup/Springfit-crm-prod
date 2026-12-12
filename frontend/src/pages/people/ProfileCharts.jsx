import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

/**
 * Muted series colours, checked with the dataviz palette validator (light surface: all pass).
 * Theme tokens, so the charts follow the colour theme (lighter series on dark themes).
 */
export const CHART = {
  primary: 'var(--color-chart-1)',
  secondary: 'var(--color-chart-2)',
  grid: 'var(--color-line)',
  axis: 'var(--color-muted)',
  ink: 'var(--color-ink)',
}

const SERIES = [
  { key: 'received', label: 'Leads received', color: CHART.primary },
  { key: 'handled', label: 'Leads worked on', color: CHART.secondary },
]

const dayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const weekdayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'Asia/Kolkata' })
const monthFmt = new Intl.DateTimeFormat('en-GB', { month: 'short', year: '2-digit', timeZone: 'Asia/Kolkata' })

function bucketLabel(bucket, unit, short) {
  const date = new Date(bucket.start)
  if (unit === 'month') return monthFmt.format(date)
  return short ? weekdayFmt.format(date) : dayFmt.format(date)
}

function SeriesTooltip({ active, payload }) {
  if (!active || !payload?.length) return null
  const row = payload[0].payload
  const lines = [
    ...SERIES.map((series) => ({ label: series.label, value: row[series.key], color: series.color })),
    { label: 'Calls logged', value: row.calls },
    { label: 'Sales', value: row.sales },
    { label: 'Junk', value: row.junk },
  ]
  return (
    <div className="min-w-44 rounded-lg border border-line bg-surface px-3 py-2.5 text-[0.75rem] shadow-card">
      <p className="mb-1.5 font-semibold text-ink">{row.full}</p>
      {lines.map((line) => (
        <div key={line.label} className="flex items-center gap-2 py-0.5">
          <span className="size-2 rounded-xs" style={{ background: line.color ?? 'transparent' }} />
          <span className="flex-1 text-muted">{line.label}</span>
          <span className="font-semibold text-ink tabular-nums">{line.value}</span>
        </div>
      ))}
    </div>
  )
}

/** Leads received vs leads worked on, per day (week, month) or per month (year). */
export function ActivityChart({ series, unit }) {
  const short = series.length <= 7
  const rows = series.map((bucket) => ({
    ...bucket,
    label: bucketLabel(bucket, unit, short),
    full: unit === 'month' ? monthFmt.format(new Date(bucket.start)) : weekdayFmt.format(new Date(bucket.start)),
  }))
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-5 text-[0.75rem] text-ink-2">
        {SERIES.map((series) => (
          <span key={series.key} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-xs" style={{ background: series.color }} />
            {series.label}
          </span>
        ))}
      </div>
      <div className="h-64">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} barGap={2} barCategoryGap={short ? '28%' : '18%'} margin={{ top: 8, right: 4, left: -18, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke={CHART.grid} />
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={{ stroke: CHART.grid }}
              tick={{ fill: CHART.axis, fontSize: 11 }}
              interval={series.length > 12 ? 4 : 0}
              tickMargin={8}
            />
            <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: CHART.axis, fontSize: 11 }} />
            <Tooltip cursor={{ fill: 'rgba(75, 91, 160, 0.06)' }} content={<SeriesTooltip />} />
            {SERIES.map((series) => (
              <Bar
                key={series.key}
                dataKey={series.key}
                name={series.label}
                fill={series.color}
                radius={[4, 4, 0, 0]}
                maxBarSize={22}
                animationDuration={600}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}

function CountTooltip({ active, payload }) {
  if (!active || !payload?.length) return null
  const row = payload[0].payload
  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2 text-[0.75rem] shadow-card">
      <span className="text-muted">{row.label}: </span>
      <span className="font-semibold text-ink tabular-nums">{row.count}</span>
    </div>
  )
}

/** One-colour horizontal bars with the value at the end: statuses, sources, brands. */
export function BreakdownChart({ rows, empty = 'Nothing to show yet.' }) {
  if (rows.length === 0 || rows.every((row) => row.count === 0)) {
    return <p className="py-8 text-center text-[0.8125rem] text-muted">{empty}</p>
  }
  return (
    <div style={{ height: rows.length * 34 + 8 }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 36, left: 0, bottom: 4 }} barCategoryGap={9}>
          <XAxis type="number" hide allowDecimals={false} />
          <YAxis
            type="category"
            dataKey="label"
            width={104}
            tickLine={false}
            axisLine={false}
            tick={{ fill: 'var(--color-ink-2)', fontSize: 12 }}
          />
          <Tooltip cursor={{ fill: 'rgba(75, 91, 160, 0.05)' }} content={<CountTooltip />} />
          <Bar
            dataKey="count"
            fill={CHART.primary}
            radius={[0, 4, 4, 0]}
            maxBarSize={14}
            animationDuration={600}
          >
            <LabelList dataKey="count" position="right" fill={CHART.ink} fontSize={12} fontWeight={600} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}
