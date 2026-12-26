import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useAudienceOverview } from '../../../api/audience'
import { AlertIcon, CheckCircleIcon, ContactIcon, ListIcon, SendIcon, UserPlusIcon, XCircleIcon } from '../../../components/icons'
import { Card, CardHeader } from '../../../components/ui/Card'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Skeleton } from '../../../components/ui/Skeleton'
import { formatRelativeTime } from '../../../lib/format'
import { cn } from '../../../lib/cn'
import { focusRing } from '../../../lib/styles'
import { CHART, useChartMotion } from '../../dashboard/chartTheme'
import { ChartTooltipBox, LegendItem } from '../../dashboard/charts'
import { ConsentPill, StatTile } from './audienceBits'
import { labelsFrom, number } from './audienceFormat'

const dayLabel = (day) => new Date(`${day}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

function GrowthChart({ days }) {
  const motion = useChartMotion()
  return (
    <div className="h-56 w-full" role="img" aria-label={`Contacts added per day over the last 30 days: ${days.reduce((sum, day) => sum + day.added, 0)} in total`}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={days} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
          <defs>
            <linearGradient id="audience-growth" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={CHART.series[0]} stopOpacity={0.3} />
              <stop offset="100%" stopColor={CHART.series[0]} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={CHART.grid} strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="day" tickFormatter={dayLabel} tick={{ fill: CHART.axis, fontSize: 11 }} tickLine={false} axisLine={false} minTickGap={24} />
          <YAxis allowDecimals={false} tick={{ fill: CHART.axis, fontSize: 11 }} tickLine={false} axisLine={false} width={44} />
          <Tooltip
            cursor={{ stroke: CHART.cursor }}
            content={({ active, payload }) =>
              active && payload?.length ? (
                <ChartTooltipBox title={dayLabel(payload[0].payload.day)} rows={[{ label: 'Added', value: number(payload[0].value), color: CHART.series[0] }]} />
              ) : null
            }
          />
          <Area type="monotone" dataKey="added" stroke={CHART.series[0]} strokeWidth={2} fill="url(#audience-growth)" {...motion} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

/** One bar split into opted in / unknown / opted out, with a legend. */
function ConsentBar({ totals }) {
  const parts = [
    { key: 'optedIn', label: 'Opted in', value: totals.optedIn, color: 'var(--color-mint-solid)' },
    { key: 'unknown', label: 'Unknown', value: totals.unknown, color: 'var(--color-neutral-solid)' },
    { key: 'optedOut', label: 'Opted out', value: totals.optedOut, color: 'var(--color-rose-solid)' },
  ]
  const total = Math.max(1, totals.contacts)
  return (
    <div className="flex flex-col gap-3">
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-page" aria-hidden="true">
        {parts.map((part) => (
          <span key={part.key} style={{ width: `${(part.value / total) * 100}%`, background: part.color }} />
        ))}
      </div>
      <div className="flex flex-col gap-2">
        {parts.map((part) => (
          <LegendItem key={part.key} color={part.color} label={part.label} value={`${number(part.value)} · ${Math.round((part.value / total) * 100)}%`} />
        ))}
      </div>
    </div>
  )
}

export function OverviewTab({ brand, config, goTo }) {
  const overview = useAudienceOverview(brand || undefined)
  const data = overview.data
  const labels = labelsFrom(config)

  if (overview.isError) {
    return <EmptyState icon={AlertIcon} tone="rose" title="Can’t load the audience" description={overview.error.message} />
  }
  const totals = data?.totals
  const loading = !data
  const change = data?.growth.changePct

  return (
    <div className={cn('flex flex-col gap-5', overview.isPlaceholderData && 'opacity-70')}>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        <StatTile label="Unique contacts" icon={ContactIcon} loading={loading} value={number(totals?.contacts)} hint={brand ? labels.brand(brand) : 'All brands, one per brand and number'} />
        <StatTile label="Reachable on WhatsApp" icon={SendIcon} tone="sky" loading={loading} value={number(totals?.reachable)} hint="Mobile number, not opted out or blocked" />
        <StatTile label="Opted in" icon={CheckCircleIcon} tone="mint" loading={loading} value={number(totals?.optedIn)} hint={`${number(totals?.eligible)} eligible for campaigns`} />
        <StatTile label="Opted out" icon={XCircleIcon} tone="rose" loading={loading} value={number(totals?.optedOut)} hint={`${number(totals?.suppressed)} on the do-not-contact list`} />
        <StatTile label="Saved segments" icon={ListIcon} tone="peach" loading={loading} value={number(totals?.segments)} hint={totals ? `${totals.dynamicSegments} dynamic · ${totals.staticSegments} static` : null} />
        <StatTile
          label="Added in 30 days"
          icon={UserPlusIcon}
          tone="sun"
          loading={loading}
          value={number(data?.growth.added30)}
          hint={change === null || change === undefined ? `${number(data?.growth.added7)} in the last 7 days` : `${change >= 0 ? '+' : ''}${change}% on the 30 days before`}
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card className="gap-4">
          <CardHeader title="Audience growth" subtitle="New contacts per day (first enquiry, customer record or import), last 30 days" />
          {loading ? <Skeleton className="h-56 rounded-xl" /> : <GrowthChart days={data.growth.days} />}
        </Card>
        <Card className="gap-4">
          <CardHeader title="WhatsApp consent" subtitle="Nobody is opted in automatically" />
          {loading ? <Skeleton className="h-24 rounded-xl" /> : <ConsentBar totals={totals} />}
          {!loading && (
            <ul className="flex flex-col gap-2 border-t border-line-soft pt-3 text-[0.8125rem]">
              {data.origins.map((origin) => (
                <li key={origin.origin} className="flex items-center justify-between gap-2">
                  <span className="text-ink-2">Known from: {origin.label}</span>
                  <span className="font-semibold tabular-nums">{number(origin.count)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        {!brand && (
          <Card className="gap-3 px-0 pb-3">
            <CardHeader className="px-6.5" title="By brand" subtitle="Each brand has its own number, consent and tags" />
            <table className="w-full border-separate border-spacing-0 text-left text-[0.84375rem]" aria-label="Contacts by brand">
              <thead>
                <tr className="text-[0.71875rem] font-bold tracking-[0.08em] text-muted uppercase">
                  <th scope="col" className="border-b border-line px-6.5 py-2">Brand</th>
                  <th scope="col" className="border-b border-line px-3 py-2 text-right">Contacts</th>
                  <th scope="col" className="border-b border-line px-6.5 py-2 text-right">Eligible</th>
                </tr>
              </thead>
              <tbody>
                {(data?.brands ?? []).map((row) => (
                  <tr key={row.brand}>
                    <td className="border-b border-line-soft px-6.5 py-2.5">
                      <button type="button" onClick={() => goTo('contacts', { brand: row.brand })} className={cn('cursor-pointer font-semibold hover:text-accent-ink', focusRing)}>
                        {row.label}
                      </button>
                    </td>
                    <td className="border-b border-line-soft px-3 py-2.5 text-right tabular-nums">{number(row.contacts)}</td>
                    <td className="border-b border-line-soft px-6.5 py-2.5 text-right tabular-nums">{number(row.eligible)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
        <Card className={cn('gap-3', brand && 'xl:col-span-2')}>
          <CardHeader
            title="Recently added"
            subtitle={data?.sync?.lastRunAt ? `Audience updated ${formatRelativeTime(data.sync.lastRunAt)}` : 'Not built yet: press Refresh'}
            action={
              <button type="button" onClick={() => goTo('contacts', { sort: 'added' })} className={cn('cursor-pointer text-[0.8125rem] font-semibold text-accent-ink hover:underline', focusRing)}>
                See all
              </button>
            }
          />
          {loading ? (
            <Skeleton className="h-40 rounded-xl" />
          ) : data.recent.length === 0 ? (
            <p className="py-6 text-center text-[0.84375rem] text-muted">No contacts yet. They appear as leads, customers and chats come in, or from an import.</p>
          ) : (
            <ul className="flex flex-col">
              {data.recent.map((contact) => (
                <li key={contact.id} className="flex items-center justify-between gap-3 border-b border-line-soft py-2.5 last:border-0">
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-semibold">{contact.name}</span>
                    <span className="text-[0.78125rem] text-muted tabular-nums">
                      {contact.phone} · {labels.brand(contact.brand)}
                      {contact.city && ` · ${contact.city}`}
                    </span>
                  </span>
                  <span className="flex flex-none items-center gap-2">
                    <span className="hidden text-[0.78125rem] text-muted sm:inline">{formatRelativeTime(contact.firstSeenAt)}</span>
                    <ConsentPill status={contact.consent.status} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  )
}
