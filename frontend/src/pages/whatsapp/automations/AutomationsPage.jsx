import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useAutomationMeta, useAutomations, useAutomationSummary } from '../../../api/automations'
import { useAuth } from '../../../auth/useAuth'
import { PageHeader } from '../../../components/PageHeader'
import { SearchField } from '../../../components/SearchField'
import { AlertIcon, BoltIcon, PlusIcon, SlidersIcon } from '../../../components/icons'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Input } from '../../../components/ui/Input'
import { Pagination } from '../../../components/ui/Pagination'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Spinner } from '../../../components/ui/Spinner'
import { P } from '../../../constants/permissions'
import { useDebouncedValue } from '../../../hooks/useDebouncedValue'
import { cn } from '../../../lib/cn'
import { focusRing } from '../../../lib/styles'
import { AutomationModeBanner, AutomationStatusPill, KpiTile } from './AutomationBits'
import { AutomationSettingsDialog } from './AutomationSettingsDialog'
import { ShoppingSetup } from './ShoppingSetup'
import { AVAILABILITY_INFO, formatCount, formatDateTime, formatInr, knownSum, STATUS_INFO, STATUS_KEYS } from './automationFormat'

const PAGE_SIZE = 20
const cell = 'border-b border-line-soft px-3 py-3 align-middle'
const COLUMNS = [
  { label: 'Automation', className: 'pl-5' },
  { label: 'Status', className: 'w-40' },
  { label: 'Started', className: 'w-24 text-right' },
  { label: 'Sent', className: 'w-24 text-right' },
  { label: 'Delivered', className: 'w-24 text-right' },
  { label: 'Read', className: 'w-20 text-right' },
  { label: 'Failed', className: 'w-20 text-right' },
  { label: 'Not sent', className: 'w-24 text-right' },
  { label: 'Est. cost', className: 'w-28 text-right' },
  { label: 'Changed', className: 'w-44 pr-5' },
]
const pct = (part, whole) => (whole ? `${Math.round((part / whole) * 1000) / 10}%` : '–')

function TriggerCatalog({ meta }) {
  if (!meta) return <Skeleton className="h-48 rounded-section" />
  return (
    <Card className="gap-4">
      <CardHeader
        title="What can start an automation"
        subtitle="Checked against what the CRM really receives from Shopify and keeps about leads. Unavailable triggers can be drafted but never switched on."
      />
      <div className="grid gap-5 lg:grid-cols-2">
        {meta.triggerGroups.map((group) => (
          <section key={group.key} aria-label={group.label} className="flex flex-col gap-2">
            <h3 className="text-[0.8125rem] font-bold text-ink">{group.label}</h3>
            <ul className="flex flex-col divide-y divide-line-soft rounded-control border border-line">
              {meta.triggers
                .filter((trigger) => trigger.group === group.key)
                .map((trigger) => {
                  const info = AVAILABILITY_INFO[trigger.availability]
                  return (
                    <li key={trigger.key} className="flex flex-col gap-1 px-3.5 py-2.5">
                      <span className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[0.84375rem] font-semibold text-ink">{trigger.label}</span>
                        <span className="flex items-center gap-1.5">
                          {trigger.availability === 'available' && (
                            <Pill tone={trigger.enabled ? 'mint' : 'neutral'} size="sm">
                              {trigger.enabled ? 'Switched on' : 'Switched off'}
                            </Pill>
                          )}
                          <Pill tone={info.tone} size="sm">{info.label}</Pill>
                        </span>
                      </span>
                      <span className="text-[0.78125rem] text-ink-2">{trigger.description}</span>
                      {trigger.needs && <span className="text-[0.75rem] text-muted">{trigger.needs}</span>}
                      {trigger.note && <span className="text-[0.75rem] text-muted">{trigger.note}</span>}
                    </li>
                  )
                })}
            </ul>
          </section>
        ))}
      </div>
    </Card>
  )
}

/** WhatsApp → Automations: numbers, every automation of the person's brands, and what can start one. */
export function AutomationsPage() {
  const { can } = useAuth()
  const navigate = useNavigate()
  const meta = useAutomationMeta()
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const q = useDebouncedValue(search.trim(), 300)
  const range = { brand: params.get('brand') || undefined, from: params.get('from') || undefined, to: params.get('to') || undefined }
  const filters = {
    ...range,
    q: q || undefined,
    status: params.get('status') || undefined,
    trigger: params.get('trigger') || undefined,
    page: Number(params.get('page') ?? 1),
    limit: PAGE_SIZE,
  }
  const summary = useAutomationSummary(range)
  const list = useAutomations(filters)
  const data = list.data
  const totals = summary.data?.totals
  const byStatus = summary.data?.byStatus
  const brands = meta.data?.brands ?? []
  const triggers = meta.data?.triggers ?? []
  const filtered = Boolean(filters.q || filters.status || filters.trigger || range.brand || range.from || range.to)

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
        title="Automations"
        eyebrow="WhatsApp messages sent when something happens"
        actions={
          <>
            {can(P.AUTOMATION_MANAGE) && (
              <Button variant="secondary" onClick={() => setSettingsOpen(true)}>
                <SlidersIcon size={18} /> Switches and limits
              </Button>
            )}
            {can(P.AUTOMATION_CREATE) && (
              <Button onClick={() => navigate('/whatsapp/automations/new')}>
                <PlusIcon size={18} /> Create automation
              </Button>
            )}
          </>
        }
      />
      <AutomationModeBanner serverMode={meta.data?.serverMode} />

      <div className="flex flex-wrap items-center gap-2">
        {brands.length > 1 && (
          <Select variant="filter" aria-label="Brand" value={range.brand ?? ''} onChange={(e) => setParam({ brand: e.target.value })} className="h-10 text-[0.8125rem]" wrapperClassName="w-44">
            <option value="">All brands</option>
            {brands.map((brand) => (
              <option key={brand.key} value={brand.key}>{brand.label}</option>
            ))}
          </Select>
        )}
        <div className="flex items-center gap-1.5">
          <Input type="date" aria-label="From" value={range.from ?? ''} max={range.to} onChange={(e) => setParam({ from: e.target.value })} className="h-10 w-38 text-[0.8125rem]" />
          <span className="text-muted" aria-hidden>–</span>
          <Input type="date" aria-label="Until" value={range.to ?? ''} min={range.from} onChange={(e) => setParam({ to: e.target.value })} className="h-10 w-38 text-[0.8125rem]" />
        </div>
        <span className="text-[0.78125rem] text-muted">{range.from || range.to ? 'Numbers for these dates (IST)' : 'Numbers for all time'}</span>
        {summary.isFetching && summary.isPlaceholderData && <Spinner size={18} className="text-accent-ink" />}
      </div>

      <section aria-label="Totals" className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-6 2xl:grid-cols-11">
        <KpiTile label="On" value={byStatus && formatCount(byStatus.active)} sub={byStatus && `${byStatus.paused} paused`} />
        <KpiTile label="Drafts" value={byStatus && formatCount(byStatus.draft + byStatus.pending_approval + byStatus.approved)} sub={byStatus && `${byStatus.pending_approval} waiting for approval`} />
        <KpiTile label="Journeys started" value={totals && formatCount(totals.triggered)} />
        <KpiTile label="Sent" value={totals && formatCount(totals.sent)} sub="Accepted by WhatsApp" />
        <KpiTile label="Delivered" value={totals && formatCount(totals.delivered)} sub={totals && `${pct(totals.delivered, totals.sent)} of sent`} />
        <KpiTile label="Read" value={totals && formatCount(totals.read)} sub={totals && `${pct(totals.read, totals.sent)} of sent`} />
        <KpiTile label="Failed" value={totals && formatCount(totals.failed)} sub={totals?.unconfirmed ? `+${totals.unconfirmed} unconfirmed` : undefined} tone={totals?.failed ? 'text-rose-ink' : undefined} />
        <KpiTile label="Not sent" value={totals && formatCount(totals.skipped)} sub="Consent, limits, quiet rules" />
        <KpiTile label="Dry runs" value={totals && formatCount(totals.dryRun)} sub="Nothing sent" />
        <KpiTile
          label="Conversions"
          value={totals && (totals.attributionMeasured ? formatCount(totals.conversions) : '–')}
          sub={totals && (totals.attributionMeasured ? `${formatInr(totals.revenue)} within ${summary.data.attributionDays} days` : 'Measured for selling automations')}
          title="A sale on the lead, or a new order from the customer, within 7 days of the journey’s first real message. Last touch, so other channels may share the credit."
        />
        <KpiTile
          label="Estimated cost"
          value={totals && (formatInr(knownSum(totals.estimatedCost, totals.costUnknown)) ?? '–')}
          sub={totals?.costUnknown ? `${totals.costUnknown} without a rate, not in the sum` : 'Messages sent × rate'}
          title="Messages sent × the rate of the day for the template’s category and the person’s country. Meta’s invoice is the final word."
        />
      </section>

      <Card className="min-w-0 gap-4 px-0 pt-4 pb-3">
        <div className="flex flex-wrap items-center gap-2 px-5">
          <SearchField
            label="Search automations"
            placeholder="Automation name"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setParam({ q: event.target.value })
            }}
            className="h-10 basis-64 gap-2 px-3.5 [&_input]:text-[0.8125rem]"
          />
          <Select variant="filter" aria-label="Status" value={filters.status ?? ''} onChange={(e) => setParam({ status: e.target.value })} className="h-10 text-[0.8125rem]" wrapperClassName="w-48">
            <option value="">All but archived</option>
            {STATUS_KEYS.map((key) => (
              <option key={key} value={key}>{STATUS_INFO[key].label}</option>
            ))}
            <option value="all">Everything</option>
          </Select>
          <Select variant="filter" aria-label="Trigger" value={filters.trigger ?? ''} onChange={(e) => setParam({ trigger: e.target.value })} className="h-10 text-[0.8125rem]" wrapperClassName="w-56">
            <option value="">All triggers</option>
            {triggers.map((trigger) => (
              <option key={trigger.key} value={trigger.key}>{trigger.label}</option>
            ))}
          </Select>
          {filtered && (
            <Button variant="ghost" size="sm" onClick={() => { setSearch(''); setParams({}, { replace: true }) }}>
              Clear filters
            </Button>
          )}
          {list.isFetching && list.isPlaceholderData && <Spinner size={18} className="text-accent-ink" />}
        </div>

        {list.isError ? (
          <EmptyState icon={AlertIcon} tone="rose" title="Can’t load automations" description={list.error.message} action={<Button variant="secondary" onClick={() => list.refetch()}>Try again</Button>} />
        ) : data && data.items.length === 0 ? (
          <EmptyState
            icon={BoltIcon}
            title={filtered ? 'No automations match' : 'No automations yet'}
            description={filtered ? 'Try other filters.' : 'Pick what starts it (a Shopify order, a cart left behind or a lead), add messages, waits and conditions, and send it for approval. Everything starts switched off.'}
            action={!filtered && can(P.AUTOMATION_CREATE) && <Button onClick={() => navigate('/whatsapp/automations/new')}><PlusIcon size={18} /> Create automation</Button>}
          />
        ) : (
          <div className="overflow-x-auto px-2 scrollbar-thin">
            <ul aria-label="Automations" className={cn('flex flex-col lg:hidden', list.isPlaceholderData && 'opacity-60')}>
              {!data
                ? Array.from({ length: 4 }, (_, i) => <li key={i} className="border-b border-line-soft px-3 py-3.5"><Skeleton className="h-14 rounded-lg" /></li>)
                : data.items.map((item) => (
                    <li key={item.id} className="border-b border-line-soft last:border-0">
                      <Link to={`/whatsapp/automations/${item.id}`} className={cn('flex flex-col gap-1.5 rounded-xl px-3 py-3 hover:bg-page', focusRing)}>
                        <span className="flex items-start justify-between gap-3">
                          <span className="min-w-0 font-semibold text-ink">{item.name}</span>
                          <AutomationStatusPill status={item.status} mode={item.mode} />
                        </span>
                        <span className="text-[0.8125rem] text-muted">{item.brandLabel} · {item.trigger.label} · {item.stepCount} message{item.stepCount === 1 ? '' : 's'}</span>
                        <span className="flex flex-wrap gap-x-4 gap-y-1 text-[0.8125rem] text-ink-2 tabular-nums">
                          <span>{formatCount(item.stats.triggered)} started</span>
                          <span>{formatCount(item.stats.sent)} sent</span>
                          {item.stats.dryRun > 0 && <span>{formatCount(item.stats.dryRun)} dry run</span>}
                          {item.stats.failed > 0 && <span className="text-rose-ink">{formatCount(item.stats.failed)} failed</span>}
                        </span>
                      </Link>
                    </li>
                  ))}
            </ul>
            <table aria-label="Automations" className={cn('hidden w-full min-w-[66rem] border-separate border-spacing-0 text-left text-[0.84375rem] lg:table', list.isPlaceholderData && 'opacity-60')}>
              <thead>
                <tr>
                  {COLUMNS.map((column) => (
                    <th key={column.label} scope="col" className={cn('border-b border-line bg-surface px-3 py-2.5 text-[0.71875rem] font-bold tracking-[0.08em] whitespace-nowrap text-muted uppercase', column.className)}>{column.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {!data
                  ? Array.from({ length: 5 }, (_, i) => (
                      <tr key={i}>{COLUMNS.map((column) => <td key={column.label} className={cn(cell, column.className)}><Skeleton className="h-4 w-3/4 rounded-md" /></td>)}</tr>
                    ))
                  : data.items.map((item) => (
                      <tr key={item.id} className="group hover:bg-page">
                        <td className={cn(cell, 'pl-5')}>
                          <Link to={`/whatsapp/automations/${item.id}`} className={cn('flex flex-col gap-0.5 rounded-md', focusRing)}>
                            <span className="font-semibold text-ink group-hover:text-accent-ink">{item.name}</span>
                            <span className="text-[0.78125rem] text-muted">
                              {item.brandLabel} · {item.trigger.label} · {item.stepCount} message{item.stepCount === 1 ? '' : 's'}
                              {item.trigger.availability !== 'available' && <> · trigger unavailable</>}
                            </span>
                          </Link>
                        </td>
                        <td className={cell}><AutomationStatusPill status={item.status} mode={item.mode} /></td>
                        <td className={cn(cell, 'text-right tabular-nums')}>{formatCount(item.stats.triggered)}</td>
                        <td className={cn(cell, 'text-right tabular-nums')}>
                          {formatCount(item.stats.sent)}
                          {item.stats.dryRun > 0 && <span className="block text-[0.75rem] text-muted">{formatCount(item.stats.dryRun)} dry</span>}
                        </td>
                        <td className={cn(cell, 'text-right tabular-nums')}>
                          {formatCount(item.stats.delivered)}
                          <span className="block text-[0.75rem] text-muted">{pct(item.stats.delivered, item.stats.sent)}</span>
                        </td>
                        <td className={cn(cell, 'text-right tabular-nums')}>{formatCount(item.stats.read)}</td>
                        <td className={cn(cell, 'text-right tabular-nums', item.stats.failed > 0 && 'text-rose-ink')}>{formatCount(item.stats.failed)}</td>
                        <td className={cn(cell, 'text-right tabular-nums')}>{formatCount(item.stats.skipped)}</td>
                        <td className={cn(cell, 'text-right tabular-nums')}>{formatInr(knownSum(item.stats.estimatedCost, item.stats.costUnknown)) ?? '–'}</td>
                        <td className={cn(cell, 'pr-5 text-[0.8125rem] text-ink-2')}>{formatDateTime(item.updatedAt)}</td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
        )}
        {data && (
          <div className="px-5">
            <Pagination {...data.pagination} onPageChange={(page) => setParam({ page: String(page) })} itemLabel="automations" />
          </div>
        )}
      </Card>

      <ShoppingSetup />
      <TriggerCatalog meta={meta.data} />
      {settingsOpen && <AutomationSettingsDialog open onClose={() => setSettingsOpen(false)} meta={meta.data} />}
    </div>
  )
}
