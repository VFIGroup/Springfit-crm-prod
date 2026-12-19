import { Area, AreaChart, ResponsiveContainer } from 'recharts'
import { cn } from '../../lib/cn'
import { CHART, useChartMotion } from './chartTheme'

/** The tooltip box every dashboard chart uses. `rows`: [{ label, value, color? }]. */
export function ChartTooltipBox({ title, rows }) {
  return (
    <div className="min-w-40 rounded-lg border border-line bg-surface px-3 py-2.5 text-[0.75rem] shadow-card">
      {title && <p className="mb-1.5 font-semibold text-ink">{title}</p>}
      {rows.map((row) => (
        <div key={row.label} className="flex items-center gap-2 py-0.5">
          {row.color && <span className="size-2 flex-none rounded-xs" style={{ background: row.color }} />}
          <span className="flex-1 text-muted">{row.label}</span>
          <span className="font-semibold text-ink tabular-nums">{row.value}</span>
        </div>
      ))}
    </div>
  )
}

/** Small trend line under a KPI: no axes, just the shape. Decorative (the number says it). */
export function Sparkline({ data, dataKey, color = CHART.series[0], id }) {
  const motion = useChartMotion()
  const gradient = `spark-${id}`
  return (
    <div aria-hidden="true" className="h-12 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 4, right: 2, bottom: 2, left: 2 }}>
          <defs>
            <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.28} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <Area
            type="monotone"
            dataKey={dataKey}
            stroke={color}
            strokeWidth={2}
            fill={`url(#${gradient})`}
            dot={false}
            activeDot={false}
            connectNulls
            {...motion}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

/** Coloured square + label + value, for chart legends. */
export function LegendItem({ color, label, value, className }) {
  return (
    <span className={cn('flex min-w-0 items-center gap-2 text-[0.8125rem]', className)}>
      <span aria-hidden="true" className="size-2.5 flex-none rounded-xs" style={{ background: color }} />
      <span className="min-w-0 truncate text-ink-2">{label}</span>
      {value !== undefined && <span className="ml-auto pl-2 font-semibold text-ink tabular-nums">{value}</span>}
    </span>
  )
}
