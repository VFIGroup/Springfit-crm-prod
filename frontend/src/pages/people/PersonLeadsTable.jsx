import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useLeads } from '../../api/leads'
import { SearchField } from '../../components/SearchField'
import { Pagination } from '../../components/ui/Pagination'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { formatDate } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { MultiFilter } from '../leads/MultiFilter'

const PAGE_SIZE = 10

const DOT = {
  sky: 'bg-sky-ink',
  lavender: 'bg-lavender-ink',
  peach: 'bg-peach-ink',
  mint: 'bg-mint-ink',
  rose: 'bg-rose-ink',
  sun: 'bg-sun-ink',
  neutral: 'bg-muted',
}

const timeFmt = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })

export function StatusBadge({ status }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-0.5 text-[0.75rem] font-medium whitespace-nowrap text-ink-2">
      <span className={cn('size-1.5 rounded-full', DOT[status.tone] ?? DOT.neutral)} />
      {status.label}
    </span>
  )
}

function followUpText(date) {
  if (!date) return '—'
  const when = new Date(date)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  if (when < today) return { text: `Overdue · ${formatDate(when)}`, overdue: true }
  if (when < new Date(today.getTime() + 86_400_000)) return { text: `Today, ${timeFmt.format(when)}` }
  return { text: formatDate(when) }
}

/**
 * The person's leads: every lead they hold (server-side filters and paging), or the short lists
 * from their profile ("Worked on today", "Follow-ups due").
 */
export function PersonLeadsTable({ personId, profile, lookups }) {
  const navigate = useNavigate()
  const [tab, setTab] = useState('all')
  const [filters, setFilters] = useState({ search: '', status: '', source: '', brand: '', page: 1 })
  const set = (key) => (value) => setFilters((current) => ({ ...current, [key]: value, page: 1 }))

  const list = useLeads(
    {
      ownerId: personId,
      view: 'all',
      search: filters.search.trim() || undefined,
      status: filters.status || undefined,
      source: filters.source || undefined,
      brand: filters.brand || undefined,
      page: filters.page,
      limit: PAGE_SIZE,
    },
    { enabled: tab === 'all' },
  )

  const config = lookups.config
  const options = {
    status: (config?.statuses ?? []).map((item) => ({ value: item.key, label: item.label })),
    source: (config?.sources ?? []).map((item) => ({ value: item.key, label: item.label })),
    brand: (config?.brands ?? []).map((item) => ({ value: item.key, label: item.label })),
  }

  const tabs = [
    { key: 'all', label: 'All leads', count: tab === 'all' ? list.data?.pagination?.total : undefined },
    { key: 'today', label: 'Worked on today', count: profile?.lists.handledToday.length },
    { key: 'due', label: 'Follow-ups due', count: profile ? profile.today.dueToday + profile.today.overdue : undefined },
  ]
  const rows =
    tab === 'all' ? list.data?.leads : tab === 'today' ? profile?.lists.handledToday : profile?.lists.dueToday
  const loading = tab === 'all' ? list.isPending : !profile

  return (
    <section className="flex flex-col rounded-2xl border border-line bg-surface shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 pt-4">
        <div role="tablist" className="flex gap-5">
          {tabs.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={tab === item.key}
              onClick={() => setTab(item.key)}
              className={cn(
                '-mb-px flex cursor-pointer items-center gap-2 border-b-2 pb-3 text-[0.84375rem] font-semibold transition-colors',
                tab === item.key ? 'border-ink text-ink' : 'border-transparent text-muted hover:text-ink-2',
                focusRing,
              )}
            >
              {item.label}
              {item.count !== undefined && (
                <span className="rounded-md bg-page px-1.5 py-0.5 text-[0.6875rem] text-ink-3 tabular-nums">{item.count}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      {tab === 'all' && (
        <div className="flex flex-wrap items-center gap-2.5 border-b border-line px-5 py-3">
          <SearchField
            label="Search leads"
            placeholder="Search name, phone or city"
            value={filters.search}
            onChange={(event) => set('search')(event.target.value)}
            className="h-10 basis-64"
          />
          <MultiFilter label="Status" value={filters.status} onChange={set('status')} options={options.status} allLabel="All statuses" />
          <MultiFilter label="Source" value={filters.source} onChange={set('source')} options={options.source} allLabel="All sources" />
          <MultiFilter label="Brand" value={filters.brand} onChange={set('brand')} options={options.brand} allLabel="All brands" />
          {(filters.search || filters.status || filters.source || filters.brand) && (
            <button
              type="button"
              onClick={() => setFilters({ search: '', status: '', source: '', brand: '', page: 1 })}
              className={cn('cursor-pointer px-2 text-[0.8125rem] font-medium text-muted hover:text-ink', focusRing)}
            >
              Clear
            </button>
          )}
        </div>
      )}

      <div className={cn('overflow-x-auto', tab === 'all' && list.isPlaceholderData && 'opacity-60')}>
        <table className="w-full min-w-[720px] text-left text-[0.8125rem]">
          <thead>
            <tr className="border-b border-line text-[0.71875rem] font-semibold tracking-wide text-muted uppercase">
              <th className="px-5 py-2.5 font-semibold">Lead</th>
              <th className="px-3 py-2.5 font-semibold">Brand</th>
              <th className="px-3 py-2.5 font-semibold">Source</th>
              <th className="px-3 py-2.5 font-semibold">Status</th>
              <th className="px-3 py-2.5 font-semibold">Next follow-up</th>
              <th className="px-3 py-2.5 text-right font-semibold">Calls</th>
              <th className="px-5 py-2.5 text-right font-semibold">Received</th>
            </tr>
          </thead>
          <tbody>
            {loading &&
              Array.from({ length: 5 }, (_, index) => (
                <tr key={index} className="border-b border-line-soft">
                  <td colSpan={7} className="px-5 py-3">
                    <Skeleton className="h-4 w-full" />
                  </td>
                </tr>
              ))}
            {!loading && rows?.length === 0 && (
              <tr>
                <td colSpan={7} className="px-5 py-12 text-center text-muted">
                  {tab === 'all' ? 'No leads match these filters.' : tab === 'today' ? 'Nothing worked on yet today.' : 'No follow-ups due.'}
                </td>
              </tr>
            )}
            {!loading &&
              rows?.map((lead) => {
                const followUp = followUpText(lead.nextFollowUpAt)
                return (
                  <tr
                    key={lead.id}
                    tabIndex={0}
                    onClick={() => navigate(`/leads?owner=${personId}&lead=${lead.id}`)}
                    onKeyDown={(event) => event.key === 'Enter' && navigate(`/leads?owner=${personId}&lead=${lead.id}`)}
                    className={cn('cursor-pointer border-b border-line-soft transition-colors last:border-0 hover:bg-page', focusRing)}
                  >
                    <td className="px-5 py-3">
                      <span className="block font-semibold text-ink">{lead.name}</span>
                      {lead.contactMasked && <span className="text-[0.75rem] text-muted">{lead.contactMasked}</span>}
                    </td>
                    <td className="px-3 py-3 text-ink-2">{lookups.brand(lead.brand)}</td>
                    <td className="px-3 py-3 text-ink-2">{lookups.source(lead.source).label}</td>
                    <td className="px-3 py-3">
                      <StatusBadge status={lookups.status(lead.status)} />
                    </td>
                    <td className={cn('px-3 py-3', followUp.overdue ? 'font-medium text-rose-ink' : 'text-ink-2')}>
                      {followUp.text ?? followUp}
                    </td>
                    <td className="px-3 py-3 text-right text-ink-2 tabular-nums">{lead.callAttempts ?? 0}</td>
                    <td className="px-5 py-3 text-right text-ink-2">{lead.receivedAt ? formatDate(lead.receivedAt) : '—'}</td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div>

      {tab === 'all' && list.data?.pagination && (
        <div className="border-t border-line px-5 py-3">
          <Pagination
            {...list.data.pagination}
            onPageChange={(page) => setFilters((current) => ({ ...current, page }))}
            itemLabel="leads"
          />
        </div>
      )}
    </section>
  )
}
