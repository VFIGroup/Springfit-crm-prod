import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, LabelList, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Card, CardHeader } from '../../components/ui/Card'
import { AnimatedNumber } from '../../components/ui/AnimatedNumber'
import { CHART, bucketLabels, useChartMotion } from './chartTheme'
import { ChartTooltipBox, LegendItem } from './charts'

const count = (n) => n.toLocaleString('en-IN')

function EmptyChart({ children = 'Nothing in this time yet.' }) {
  return <p className="flex min-h-40 flex-1 items-center justify-center text-center text-[0.8125rem] text-muted">{children}</p>
}

/* ---------------- Pipeline donut ---------------- */

function PipelineTooltip({ active, payload, total }) {
  if (!active || !payload?.length) return null
  const row = payload[0].payload
  const share = total ? Math.round((row.count / total) * 100) : 0
  return <ChartTooltipBox title={row.label} rows={[{ label: 'Open leads', value: `${count(row.count)} · ${share}%`, color: row.color }]} />
}

/** Open leads by status, now (not limited to the range). Colours follow the status, in a fixed order. */
export function PipelineCard({ pipeline }) {
  const motion = useChartMotion()
  const rows = pipeline.statuses.map((row, index) => ({ ...row, color: CHART.series[index % CHART.series.length] }))
  const shown = rows.filter((row) => row.count > 0)
  return (
    <Card className="h-full gap-4">
      <CardHeader title="Pipeline" subtitle="Open leads by status, right now" />
      {pipeline.open === 0 ? (
        <EmptyChart>No open leads.</EmptyChart>
      ) : (
        <div className="flex flex-1 flex-wrap items-center gap-x-6 gap-y-4">
          <div className="relative mx-auto size-44 flex-none">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={shown}
                  dataKey="count"
                  nameKey="label"
                  innerRadius="66%"
                  outerRadius="100%"
                  startAngle={90}
                  endAngle={-270}
                  stroke={CHART.surface}
                  strokeWidth={2}
                  cornerRadius={4}
                  {...motion}
                >
                  {shown.map((row) => (
                    <Cell key={row.status} fill={row.color} />
                  ))}
                </Pie>
                <Tooltip content={<PipelineTooltip total={pipeline.open} />} />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <AnimatedNumber value={pipeline.open} from={0} className="text-[1.625rem] leading-none font-bold" />
              <span className="mt-1 text-xs text-muted">open</span>
            </div>
          </div>
          <ul className="flex min-w-44 flex-1 flex-col gap-2.5">
            {rows.map((row) => (
              <li key={row.status}>
                <LegendItem color={row.color} label={row.label} value={count(row.count)} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  )
}

/* ---------------- Leads over time ---------------- */

const TREND = [
  { key: 'received', label: 'New leads', color: CHART.series[0] },
  { key: 'sales', label: 'Sales', color: CHART.series[1] },
]

function TrendTooltip({ active, payload }) {
  if (!active || !payload?.length) return null
  const row = payload[0].payload
  return (
    <ChartTooltipBox
      title={row.full}
      rows={[
        ...TREND.map((line) => ({ label: line.label, value: count(row[line.key]), color: line.color })),
        { label: 'Calls made', value: count(row.calls) },
      ]}
    />
  )
}

/** New leads and sales per hour (today) or per day. */
export function TrendCard({ data }) {
  const motion = useChartMotion()
  const rows = data.series.map((bucket) => ({ ...bucket, ...bucketLabels(bucket, data.range.unit) }))
  const totals = { received: data.kpis.received.value, sales: data.kpis.sales.value }
  const empty = rows.every((row) => row.received === 0 && row.sales === 0)
  const tickGap = rows.length > 31 ? 24 : 12
  return (
    <Card className="h-full gap-4">
      <CardHeader
        title="Leads over time"
        subtitle={data.range.unit === 'hour' ? 'Today, by hour' : 'By day'}
        action={
          <div className="flex flex-wrap gap-x-5 gap-y-1.5">
            {TREND.map((line) => (
              <LegendItem key={line.key} color={line.color} label={line.label} value={count(totals[line.key])} />
            ))}
          </div>
        }
      />
      {empty ? (
        <EmptyChart />
      ) : (
        <div className="h-72">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={rows} margin={{ top: 8, right: 8, left: -14, bottom: 0 }}>
              <defs>
                {TREND.map((line) => (
                  <linearGradient key={line.key} id={`trend-${line.key}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={line.color} stopOpacity={0.24} />
                    <stop offset="100%" stopColor={line.color} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid vertical={false} stroke={CHART.grid} strokeDasharray="3 4" />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={{ stroke: CHART.grid }}
                tick={{ fill: CHART.axis, fontSize: 11 }}
                minTickGap={tickGap}
                tickMargin={8}
              />
              <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: CHART.axis, fontSize: 11 }} width={44} />
              <Tooltip cursor={{ stroke: CHART.cursor, strokeWidth: 1.5 }} content={<TrendTooltip />} />
              {TREND.map((line) => (
                <Area
                  key={line.key}
                  type="monotone"
                  dataKey={line.key}
                  name={line.label}
                  stroke={line.color}
                  strokeWidth={2}
                  fill={`url(#trend-${line.key})`}
                  dot={false}
                  activeDot={{ r: 4.5, strokeWidth: 2, stroke: CHART.surface, fill: line.color }}
                  {...motion}
                />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </Card>
  )
}

/* ---------------- Breakdown bars (sources, brands) ---------------- */

function BreakdownTooltip({ active, payload, total }) {
  if (!active || !payload?.length) return null
  const row = payload[0].payload
  const share = total ? Math.round((row.count / total) * 100) : 0
  return <ChartTooltipBox rows={[{ label: row.label, value: `${count(row.count)} · ${share}%` }]} />
}

/** One-colour horizontal bars, largest first, with the number at the end. */
export function BreakdownCard({ title, subtitle, rows, color = CHART.series[0] }) {
  const motion = useChartMotion()
  const total = rows.reduce((sum, row) => sum + row.count, 0)
  return (
    <Card className="h-full gap-4">
      <CardHeader title={title} subtitle={subtitle} />
      {total === 0 ? (
        <EmptyChart />
      ) : (
        <div style={{ height: rows.length * 38 + 8 }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 44, left: 0, bottom: 4 }} barCategoryGap={10}>
              <XAxis type="number" hide allowDecimals={false} />
              <YAxis
                type="category"
                dataKey="label"
                width={118}
                tickLine={false}
                axisLine={false}
                tick={{ fill: 'var(--color-ink-2)', fontSize: 12 }}
              />
              <Tooltip cursor={{ fill: 'var(--color-page)' }} content={<BreakdownTooltip total={total} />} />
              <Bar dataKey="count" fill={color} radius={[0, 4, 4, 0]} maxBarSize={16} {...motion}>
                <LabelList dataKey="count" position="right" fill={CHART.ink} fontSize={12} fontWeight={600} formatter={count} />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </Card>
  )
}
