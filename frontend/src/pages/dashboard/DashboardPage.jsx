import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useLeadDashboard } from '../../api/dashboard'
import { useAuth } from '../../auth/useAuth'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Skeleton } from '../../components/ui/Skeleton'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { useUrlParams } from '../../hooks/useUrlParams'
import { AddLeadDialog } from '../leads/AddLeadDialog'
import { useLeadLookups } from '../leads/leadFormat'
import { BreakdownCard, PipelineCard, TrendCard } from './ChartCards'
import { RANGES } from './chartTheme'
import { BrandFilter, RangeSwitch } from './DashboardFilters'
import { DashboardHeader } from './DashboardHeader'
import { FocusBanner } from './FocusBanner'
import { KpiCards } from './KpiCards'
import { FollowUpsCard, RecentLeadsCard, TeamCard } from './ListCards'

const DEFAULT_RANGE = '7d'

// Column spans on wide screens (12 columns); one column below 1280px.
const SPAN = {
  4: 'xl:col-span-4',
  5: 'xl:col-span-5',
  7: 'xl:col-span-7',
  8: 'xl:col-span-8',
  12: 'xl:col-span-12',
}

/** A card slot in the grid that rises in after the ones before it. */
function Slot({ span, order, children }) {
  return (
    <div className={cn('min-w-0 motion-safe:animate-card-in', SPAN[span])} style={{ animationDelay: `${order * 60}ms` }}>
      {children}
    </div>
  )
}

function DashboardSkeleton() {
  return (
    <div aria-hidden="true" className="grid gap-4 xl:grid-cols-12">
      <div className="grid gap-4 sm:grid-cols-2 xl:col-span-7">
        {[0, 1, 2, 3].map((n) => (
          <Skeleton key={n} className="h-44 rounded-section" />
        ))}
      </div>
      <Skeleton className="h-80 rounded-section xl:col-span-5 xl:h-auto" />
      <Skeleton className="h-96 rounded-section xl:col-span-8" />
      <Skeleton className="h-96 rounded-section xl:col-span-4" />
    </div>
  )
}

/**
 * Lead dashboard: headline numbers, pipeline, trends and short lists for a range and brand.
 * What it covers follows the person's role (their own leads, their team, region or everything).
 * The range and brand live in the URL, so refresh and shared links keep them.
 */
export function DashboardPage() {
  const { can } = useAuth()
  const navigate = useNavigate()
  const lookups = useLeadLookups()
  const [params, update] = useUrlParams()
  const range = RANGES.some((option) => option.id === params.get('range')) ? params.get('range') : DEFAULT_RANGE
  const brand = params.get('brand') ?? ''
  const dashboard = useLeadDashboard(range, brand)
  const [adding, setAdding] = useState(false)
  const data = dashboard.data
  const brands = lookups.config?.brands ?? []

  const labelled = (rows, label) => rows.map((row) => ({ ...row, label: label(row.key) }))
  const own = data?.scope === 'own'

  // Card order and widths. Sales execs (own leads) get no team table; one brand needs no brand split.
  const cards = data
    ? [
        { key: 'trend', span: 8, node: <TrendCard data={data} /> },
        own
          ? { key: 'followups', span: 4, node: <FollowUpsCard followUps={data.followUps} lookups={lookups} /> }
          : {
              key: 'sources',
              span: 4,
              node: <BreakdownCard title="Leads by source" subtitle="Where new leads came from" rows={labelled(data.sources, (key) => lookups.source(key).label)} />,
            },
        !own && { key: 'team', span: 7, node: <TeamCard team={data.team} /> },
        !own && { key: 'followups', span: 5, node: <FollowUpsCard followUps={data.followUps} lookups={lookups} showOwner /> },
        { key: 'recent', span: own || brand ? (own ? 8 : 12) : 8, node: <RecentLeadsCard leads={data.recent} lookups={lookups} /> },
        own && {
          key: 'sources',
          span: 4,
          node: <BreakdownCard title="Leads by source" subtitle="Where your new leads came from" rows={labelled(data.sources, (key) => lookups.source(key).label)} />,
        },
        !own && !brand && {
          key: 'brands',
          span: 4,
          node: <BreakdownCard title="Leads by brand" subtitle="New leads per brand" rows={labelled(data.brands, lookups.brand)} color="var(--color-chart-3)" />,
        },
      ].filter(Boolean)
    : []

  return (
    <>
      <title>VFI CRM · Dashboard</title>
      <DashboardHeader onAddLead={can(P.LEAD_CREATE) ? () => setAdding(true) : undefined} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <BrandFilter brands={brands} value={brand} onChange={(key) => update({ brand: key })} />
        <RangeSwitch value={range} onChange={(id) => update({ range: id === DEFAULT_RANGE ? '' : id })} />
      </div>

      <FocusBanner />

      {dashboard.isError && !data && (
        <Alert className="flex flex-wrap items-center justify-between gap-3">
          <span>Couldn’t load the dashboard. {dashboard.error?.message}</span>
          <Button variant="secondary" size="sm" onClick={() => dashboard.refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!data && !dashboard.isError && <DashboardSkeleton />}

      {data && (
        <div
          aria-busy={dashboard.isPlaceholderData || undefined}
          className={cn('grid gap-4 transition-opacity xl:grid-cols-12', dashboard.isPlaceholderData && 'opacity-70')}
        >
          <div className="min-w-0 xl:col-span-7">
            <KpiCards data={data} />
          </div>
          <Slot span={5} order={4}>
            <PipelineCard pipeline={data.pipeline} />
          </Slot>
          {cards.map((card, index) => (
            <Slot key={card.key} span={card.span} order={5 + index}>
              {card.node}
            </Slot>
          ))}
        </div>
      )}

      {adding && (
        <AddLeadDialog lookups={lookups} onClose={() => setAdding(false)} onOpenLead={(id) => navigate(`/leads?lead=${id}`)} />
      )}
    </>
  )
}
