import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useCampaignMeta, useCampaigns } from '../../../api/campaigns'
import { useAuth } from '../../../auth/useAuth'
import { PageHeader } from '../../../components/PageHeader'
import { SearchField } from '../../../components/SearchField'
import { AlertIcon, MegaphoneIcon, PlusIcon, SlidersIcon } from '../../../components/icons'
import { Button } from '../../../components/ui/Button'
import { Card } from '../../../components/ui/Card'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Input } from '../../../components/ui/Input'
import { Pagination } from '../../../components/ui/Pagination'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Spinner } from '../../../components/ui/Spinner'
import { P } from '../../../constants/permissions'
import { useDebouncedValue } from '../../../hooks/useDebouncedValue'
import { cn } from '../../../lib/cn'
import { focusRing } from '../../../lib/styles'
import { CampaignStatusPill, KpiTile, ServerModeBanner } from './CampaignBits'
import { CampaignSettingsDialog } from './CampaignSettingsDialog'
import {
  formatCount,
  formatDateTime,
  formatInr,
  formatPercent,
  formatShortDate,
  knownSum,
  PURPOSE_LABELS,
  STATUS_INFO,
  STATUS_KEYS,
} from './campaignFormat'

const PAGE_SIZE = 20
const cell = 'border-b border-line-soft px-3 py-3 align-middle'
const COLUMNS = [
  { label: 'Campaign', className: 'pl-5' },
  { label: 'Status', className: 'w-32' },
  { label: 'Recipients', className: 'w-28 text-right' },
  { label: 'Sent', className: 'w-24 text-right' },
  { label: 'Delivered', className: 'w-28 text-right' },
  { label: 'Read', className: 'w-24 text-right' },
  { label: 'Failed', className: 'w-24 text-right' },
  { label: 'Cost', className: 'w-36 text-right' },
  { label: 'When', className: 'w-44 pr-5' },
]

function whenOf(campaign) {
  if (campaign.status === 'scheduled') return { label: 'Starts', at: campaign.schedule?.at }
  if (campaign.completedAt) return { label: 'Finished', at: campaign.completedAt }
  if (campaign.startedAt) return { label: 'Started', at: campaign.startedAt }
  return { label: 'Created', at: campaign.createdAt }
}

function costOf(campaign) {
  const cost = campaign.cost
  if (!cost) return { main: '–' }
  // Our own sums either way, never what Meta billed: from its delivery
  // reports once there are some, before that the estimate.
  if (cost.recorded !== null && cost.recorded !== undefined && (cost.recorded > 0 || campaign.status === 'completed')) {
    return { main: formatInr(knownSum(cost.recorded, cost.recordedUnknown)) ?? '–', sub: cost.recordedUnknown ? `calculated, ${formatCount(cost.recordedUnknown)} without a rate` : 'calculated' }
  }
  if (!campaign.audience?.summary && !campaign.stats.recipients) return { main: '–', sub: 'not counted yet' }
  if (cost.estimate !== null && cost.estimate !== undefined) return { main: formatInr(cost.estimate), sub: 'estimated' }
  return { main: 'Not estimated', sub: cost.unpriced ? `${formatCount(cost.unpriced)} without a rate` : 'no rate known', muted: true }
}

/** WhatsApp → Campaigns: every campaign of the person's brands, with totals and filters. */
export function CampaignsPage() {
  const { can } = useAuth()
  const navigate = useNavigate()
  const meta = useCampaignMeta()
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const q = useDebouncedValue(search.trim(), 300)
  const filters = {
    q: q || undefined,
    status: params.get('status') || undefined,
    brand: params.get('brand') || undefined,
    purpose: params.get('purpose') || undefined,
    from: params.get('from') || undefined,
    to: params.get('to') || undefined,
    page: Number(params.get('page') ?? 1),
    limit: PAGE_SIZE,
  }
  const list = useCampaigns(filters)
  const data = list.data
  const totals = data?.totals
  const brands = meta.data?.brands ?? []
  const filtered = Boolean(filters.q || filters.status || filters.brand || filters.purpose || filters.from || filters.to)

  const setParam = (changes) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        for (const [key, value] of Object.entries(changes)) {
          if (!value) next.delete(key)
          else next.set(key, value)
        }
        if (!('page' in changes)) next.delete('page')
        return next
      },
      { replace: true },
    )

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Campaigns"
        eyebrow="WhatsApp broadcasts from each brand’s own number"
        actions={
          <>
            {can(P.WHATSAPP_MANAGE) && (
              <Button variant="secondary" onClick={() => setSettingsOpen(true)}>
                <SlidersIcon size={18} /> Rates and limits
              </Button>
            )}
            {can(P.CAMPAIGN_CREATE) && (
              <Button onClick={() => navigate('/whatsapp/campaigns/new')}>
                <PlusIcon size={18} /> Create campaign
              </Button>
            )}
          </>
        }
      />
      <ServerModeBanner meta={meta.data} />

      <section aria-label="Totals" className="grid grid-cols-2 gap-3 sm:grid-cols-4 2xl:grid-cols-8">
        <KpiTile label="Campaigns" value={totals && formatCount(totals.campaigns)} sub={totals && `${totals.byStatus.running ?? 0} running · ${totals.byStatus.scheduled ?? 0} scheduled`} />
        <KpiTile label="Recipients" value={totals && formatCount(totals.recipients)} />
        <KpiTile label="Sent" value={totals && formatCount(totals.sent)} sub="Accepted by WhatsApp" />
        <KpiTile label="Delivered" value={totals && formatCount(totals.delivered)} sub={totals && `${formatPercent(totals.deliveryRate)} of sent`} />
        <KpiTile label="Read" value={totals && formatCount(totals.read)} sub={totals && `${formatPercent(totals.readRate)} of sent`} />
        <KpiTile label="Failed" value={totals && formatCount(totals.failed)} tone={totals?.failed ? 'text-rose-ink' : undefined} />
        <KpiTile
          label="Estimated cost"
          value={totals && formatInr(totals.cost.estimate)}
          sub={totals?.cost.estimateMissing ? `${totals.cost.estimateMissing} campaign${totals.cost.estimateMissing === 1 ? '' : 's'} not in the sum` : 'Recipients × rate'}
          title="Recipients × the rate of their country and the template’s category. Meta’s invoice is the final word."
        />
        <KpiTile
          label="Calculated cost"
          value={totals && formatInr(totals.cost.recorded)}
          sub={totals?.cost.recordedMissing ? `${totals.cost.recordedMissing} incomplete` : 'Chargeable messages × rate'}
          title="Delivered messages Meta calls chargeable × the rate they were sent at. A calculation, not Meta’s bill."
        />
      </section>

      <Card className="min-w-0 gap-4 px-0 pt-4 pb-3">
        <div className="flex flex-wrap items-center gap-2 px-5">
          <SearchField
            label="Search campaigns"
            placeholder="Campaign name"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setParam({ q: event.target.value })
            }}
            className="h-10 basis-64 gap-2 px-3.5 [&_input]:text-[0.8125rem]"
          />
          <Select variant="filter" aria-label="Status" value={filters.status ?? ''} onChange={(e) => setParam({ status: e.target.value })} className="h-10 text-[0.8125rem]" wrapperClassName="w-40">
            <option value="">All statuses</option>
            {STATUS_KEYS.map((key) => (
              <option key={key} value={key}>{STATUS_INFO[key].label}</option>
            ))}
          </Select>
          {brands.length > 1 && (
            <Select variant="filter" aria-label="Brand" value={filters.brand ?? ''} onChange={(e) => setParam({ brand: e.target.value })} className="h-10 text-[0.8125rem]" wrapperClassName="w-44">
              <option value="">All brands</option>
              {brands.map((brand) => (
                <option key={brand.key} value={brand.key}>{brand.label}</option>
              ))}
            </Select>
          )}
          <Select variant="filter" aria-label="Purpose" value={filters.purpose ?? ''} onChange={(e) => setParam({ purpose: e.target.value })} className="h-10 text-[0.8125rem]" wrapperClassName="w-36">
            <option value="">All purposes</option>
            <option value="marketing">Marketing</option>
            <option value="utility">Utility</option>
          </Select>
          <div className="flex items-center gap-1.5">
            <Input type="date" aria-label="Created from" value={filters.from ?? ''} max={filters.to} onChange={(e) => setParam({ from: e.target.value })} className="h-10 w-38 text-[0.8125rem]" />
            <span className="text-muted" aria-hidden>–</span>
            <Input type="date" aria-label="Created until" value={filters.to ?? ''} min={filters.from} onChange={(e) => setParam({ to: e.target.value })} className="h-10 w-38 text-[0.8125rem]" />
          </div>
          {filtered && (
            <Button variant="ghost" size="sm" onClick={() => { setSearch(''); setParams({}, { replace: true }) }}>
              Clear filters
            </Button>
          )}
          {list.isFetching && list.isPlaceholderData && <Spinner size={18} className="text-accent-ink" />}
        </div>

        {list.isError ? (
          <EmptyState icon={AlertIcon} tone="rose" title="Can’t load campaigns" description={list.error.message} action={<Button variant="secondary" onClick={() => list.refetch()}>Try again</Button>} />
        ) : data && data.campaigns.length === 0 ? (
          <EmptyState
            icon={MegaphoneIcon}
            title={filtered ? 'No campaigns match' : 'No campaigns yet'}
            description={filtered ? 'Try other filters.' : 'Build a campaign: choose an approved template, pick who gets it, personalise it and send it for approval.'}
            action={!filtered && can(P.CAMPAIGN_CREATE) && <Button onClick={() => navigate('/whatsapp/campaigns/new')}><PlusIcon size={18} /> Create campaign</Button>}
          />
        ) : (
          <div className="overflow-x-auto px-2 scrollbar-thin">
            <ul aria-label="Campaigns" className={cn('flex flex-col lg:hidden', list.isPlaceholderData && 'opacity-60')}>
              {!data
                ? Array.from({ length: 5 }, (_, i) => <li key={i} className="border-b border-line-soft px-3 py-3.5"><Skeleton className="h-14 rounded-lg" /></li>)
                : data.campaigns.map((campaign) => {
                    const when = whenOf(campaign)
                    return (
                      <li key={campaign.id} className="border-b border-line-soft last:border-0">
                        <Link to={`/whatsapp/campaigns/${campaign.id}`} className={cn('flex flex-col gap-1.5 rounded-xl px-3 py-3 hover:bg-page', focusRing)}>
                          <span className="flex items-start justify-between gap-3">
                            <span className="min-w-0 font-semibold text-ink">{campaign.name}</span>
                            <CampaignStatusPill status={campaign.status} approval={campaign.approval} />
                          </span>
                          <span className="text-[0.8125rem] text-muted">
                            {campaign.brandLabel} · {PURPOSE_LABELS[campaign.purpose]} · {when.label} {formatShortDate(when.at)}
                          </span>
                          <span className="flex flex-wrap gap-x-4 gap-y-1 text-[0.8125rem] text-ink-2 tabular-nums">
                            {campaign.stats.recipients || campaign.audience.summary ? (
                              <span>{formatCount(campaign.stats.recipients || campaign.audience.summary?.eligible)} recipients</span>
                            ) : (
                              <span className="text-muted">Audience not counted yet</span>
                            )}
                            {campaign.launched?.at && (
                              <>
                                <span>{formatCount(campaign.stats.sent)} sent</span>
                                {campaign.stats.sent > 0 && <span>{formatPercent(campaign.stats.readRate)} read</span>}
                              </>
                            )}
                            {campaign.stats.failed > 0 && <span className="text-rose-ink">{formatCount(campaign.stats.failed)} failed</span>}
                          </span>
                        </Link>
                      </li>
                    )
                  })}
            </ul>
            <table aria-label="Campaigns" className={cn('hidden w-full min-w-[64rem] border-separate border-spacing-0 text-left text-[0.84375rem] lg:table', list.isPlaceholderData && 'opacity-60')}>
              <thead>
                <tr>
                  {COLUMNS.map((column) => (
                    <th key={column.label} scope="col" className={cn('border-b border-line bg-surface px-3 py-2.5 text-[0.71875rem] font-bold tracking-[0.08em] whitespace-nowrap text-muted uppercase', column.className)}>{column.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {!data
                  ? Array.from({ length: 6 }, (_, i) => (
                      <tr key={i}>{COLUMNS.map((column) => <td key={column.label} className={cn(cell, column.className)}><Skeleton className="h-4 w-3/4 rounded-md" /></td>)}</tr>
                    ))
                  : data.campaigns.map((campaign) => {
                      const when = whenOf(campaign)
                      const cost = costOf(campaign)
                      return (
                        <tr key={campaign.id} className="group hover:bg-page">
                          <td className={cn(cell, 'pl-5')}>
                            <Link to={`/whatsapp/campaigns/${campaign.id}`} className={cn('flex flex-col gap-0.5 rounded-md', focusRing)}>
                              <span className="font-semibold text-ink group-hover:text-accent-ink">{campaign.name}</span>
                              <span className="text-[0.78125rem] text-muted">
                                {campaign.brandLabel} · {PURPOSE_LABELS[campaign.purpose]}
                                {campaign.template && <> · {campaign.template.name}</>}
                                {campaign.dryRun && <> · dry run</>}
                              </span>
                            </Link>
                          </td>
                          <td className={cell}><CampaignStatusPill status={campaign.status} approval={campaign.approval} /></td>
                          <td className={cn(cell, 'text-right tabular-nums')}>{formatCount(campaign.stats.recipients || campaign.audience.summary?.eligible)}</td>
                          {campaign.launched?.at ? (
                            <>
                              <td className={cn(cell, 'text-right tabular-nums')}>{formatCount(campaign.stats.sent)}</td>
                              <td className={cn(cell, 'text-right tabular-nums')}>
                                {formatCount(campaign.stats.delivered)}
                                <span className="block text-[0.75rem] text-muted">{formatPercent(campaign.stats.deliveryRate)}</span>
                              </td>
                              <td className={cn(cell, 'text-right tabular-nums')}>
                                {formatCount(campaign.stats.read)}
                                <span className="block text-[0.75rem] text-muted">{formatPercent(campaign.stats.readRate)}</span>
                              </td>
                              <td className={cn(cell, 'text-right tabular-nums', campaign.stats.failed > 0 && 'text-rose-ink')}>{formatCount(campaign.stats.failed)}</td>
                            </>
                          ) : (
                            <td colSpan={4} className={cn(cell, 'text-center text-[0.8125rem] text-muted')}>Not sent yet</td>
                          )}
                          <td className={cn(cell, 'text-right tabular-nums')}>
                            <span className={cost.muted ? 'text-muted' : undefined}>{cost.main}</span>
                            {cost.sub && <span className="block text-[0.75rem] text-muted">{cost.sub}</span>}
                          </td>
                          <td className={cn(cell, 'pr-5 text-[0.8125rem]')}>
                            <span className="block text-muted">{when.label}</span>
                            <span className="text-ink-2">{formatDateTime(when.at)}</span>
                          </td>
                        </tr>
                      )
                    })}
              </tbody>
            </table>
          </div>
        )}
        {data && (
          <div className="px-5">
            <Pagination {...data.pagination} onPageChange={(page) => setParam({ page: String(page) })} itemLabel="campaigns" />
          </div>
        )}
      </Card>
      {settingsOpen && <CampaignSettingsDialog open onClose={() => setSettingsOpen(false)} />}
    </div>
  )
}
