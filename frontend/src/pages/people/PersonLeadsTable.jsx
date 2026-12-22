import { useCallback, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useLeads } from '../../api/leads'
import { useAuth } from '../../auth/useAuth'
import { SearchField } from '../../components/SearchField'
import { Pagination } from '../../components/ui/Pagination'
import { P } from '../../constants/permissions'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { AssignLeadsDialog } from '../leads/AssignLeadsDialog'
import { BulkActionBar } from '../leads/BulkActionBar'
import { LeadDrawer } from '../leads/LeadDrawer'
import { LeadsTable } from '../leads/LeadsTable'
import { MultiFilter } from '../leads/MultiFilter'
import { useNow } from '../leads/leadFormat'

const PAGE_SIZE = 10
const NO_SELECTION = new Set()
const EMPTY_HINT = {
  all: 'Leads given to this person will appear here.',
  today: 'Nothing worked on yet today.',
  due: 'No follow-ups due.',
}

/**
 * The person's leads: every lead they hold (server-side filters and paging), or the short lists
 * from their profile ("Worked on today", "Follow-ups due"). Same table as the Leads page; a row
 * opens the lead's details right here (?lead=… in the URL, so refresh and Back keep it open).
 */
export function PersonLeadsTable({ personId, profile, lookups }) {
  const { can } = useAuth()
  const canAssign = can(P.LEAD_ASSIGN)
  const now = useNow()
  const [params, setParams] = useSearchParams()
  const openLeadId = params.get('lead')
  const openLead = (id) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        if (id) next.set('lead', id)
        else next.delete('lead')
        return next
      },
      { replace: true },
    )
  const [dialog, setDialog] = useState(null) // { leads } while the assign dialog is open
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
    status: (config?.statuses ?? [])
      .filter((item) => !item.retired)
      .map((item) => ({ value: item.key, label: item.label })),
    source: (config?.sources ?? []).map((item) => ({ value: item.key, label: item.label })),
    brand: (config?.brands ?? []).map((item) => ({ value: item.key, label: item.label })),
  }

  const tabs = [
    { key: 'all', label: 'All leads', count: tab === 'all' ? list.data?.pagination?.total : undefined },
    { key: 'today', label: 'Worked on today', count: profile?.lists.handledToday.length },
    { key: 'due', label: 'Follow-ups due', count: profile ? profile.today.dueToday + profile.today.overdue : undefined },
  ]
  const rows =
    (tab === 'all' ? list.data?.leads : tab === 'today' ? profile?.lists.handledToday : profile?.lists.dueToday) ?? []
  const loading = tab === 'all' ? list.isPending : !profile
  const hasFilters = tab === 'all' && Boolean(filters.search || filters.status || filters.source || filters.brand)
  const clearFilters = () => setFilters({ search: '', status: '', source: '', brand: '', page: 1 })

  // Selection belongs to the list it was made on: another tab, page or filter starts empty.
  const listKey = JSON.stringify([tab, filters])
  const [selection, setSelection] = useState({ key: listKey, ids: NO_SELECTION })
  const selectedIds = selection.key === listKey ? selection.ids : NO_SELECTION
  const toggle = useCallback(
    (id) =>
      setSelection((current) => {
        const next = new Set(current.key === listKey ? current.ids : NO_SELECTION)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return { key: listKey, ids: next }
      }),
    [listKey],
  )
  const toggleAll = useCallback(
    (ids, select) => setSelection({ key: listKey, ids: select ? new Set(ids) : NO_SELECTION }),
    [listKey],
  )
  const clearSelection = useCallback(() => setSelection({ key: listKey, ids: NO_SELECTION }), [listKey])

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
          {hasFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className={cn('cursor-pointer px-2 text-[0.8125rem] font-medium text-muted hover:text-ink', focusRing)}
            >
              Clear
            </button>
          )}
        </div>
      )}

      <div className="pt-2 pb-1">
        <LeadsTable
          leads={rows}
          isPending={loading || lookups.isPending}
          updating={tab === 'all' && list.isPlaceholderData}
          lookups={lookups}
          now={now}
          selectable={canAssign}
          selectedIds={selectedIds}
          onToggle={toggle}
          onToggleAll={toggleAll}
          onOpen={(lead) => openLead(lead.id)}
          canAssign={canAssign}
          onAssign={(lead) => setDialog({ leads: [lead] })}
          activeId={openLeadId}
          hasFilters={hasFilters}
          onClearFilters={clearFilters}
          emptyHint={EMPTY_HINT[tab]}
          markHistory
          firstSerial={tab === 'all' ? (filters.page - 1) * PAGE_SIZE + 1 : 1}
        />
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

      <BulkActionBar
        count={selectedIds.size}
        onAssign={canAssign ? () => setDialog({ leads: rows.filter((lead) => selectedIds.has(lead.id)) }) : null}
        onClear={clearSelection}
      />

      {openLeadId && (
        <LeadDrawer
          key={openLeadId}
          leadId={openLeadId}
          lookups={lookups}
          onClose={() => openLead(null)}
          onAssign={(lead) => setDialog({ leads: [lead] })}
        />
      )}

      {dialog && <AssignLeadsDialog leads={dialog.leads} onClose={() => setDialog(null)} onDone={clearSelection} />}
    </section>
  )
}
