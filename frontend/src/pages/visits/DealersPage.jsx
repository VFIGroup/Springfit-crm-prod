import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { useDealers, useFieldPeople } from '../../api/visits'
import { useAuth } from '../../auth/useAuth'
import { PageHeader } from '../../components/PageHeader'
import { SearchField } from '../../components/SearchField'
import {
  AlertIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronsUpDownIcon,
  ListIcon,
  MapIcon,
  MapPinIcon,
  PlusIcon,
  StoreIcon,
  UploadIcon,
} from '../../components/icons'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pagination } from '../../components/ui/Pagination'
import { Pill } from '../../components/ui/Pill'
import { SearchSelect } from '../../components/ui/SearchSelect'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Spinner } from '../../components/ui/Spinner'
import { P } from '../../constants/permissions'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { LeadViewTabs } from '../leads/LeadViewTabs'
import { AddVisitDialog } from './AddVisitDialog'
import { DealerDialog } from './DealerDialog'
import { DealerDrawer } from './DealerDrawer'
import { ImportDealersDialog } from './ImportDealersDialog'
import { MapView } from './MapView'
import { hasLocation, useVisitLookups } from './visitFormat'

const PAGE_SIZES = [50, 25, 100]
const filterSelect = 'h-10 text-[0.8125rem]'
const cell = 'border-b border-line-soft px-3 py-3 align-middle'

// Sortable columns: key = the API sort; `desc` = the first click sorts newest/most first.
const COLUMNS = [
  { label: 'Code', sort: 'code', className: 'w-24 pl-5' },
  { label: 'Shop', sort: 'name' },
  { label: 'City', sort: 'city', className: 'w-44' },
  { label: 'Contact', className: 'w-52' },
  { label: 'Visited by', className: 'w-48' },
  { label: 'Last visit', sort: 'lastVisit', desc: true, className: 'w-36' },
  { label: 'Status', className: 'w-28 pr-5' },
]

/** Dealer shops (partners and exclusive partners) in scope: a table, or pins on a map. */
export function DealersPage() {
  const { can } = useAuth()
  const lookups = useVisitLookups()
  const manager = can(P.VISIT_MANAGE)
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === 'map' ? 'map' : 'list'
  const [search, setSearch] = useState(params.get('q') ?? '')
  const query = useDebouncedValue(search, 300)
  const page = Number(params.get('page') ?? 1)
  const size = Number(params.get('size')) || PAGE_SIZES[0]
  const sort = params.get('sort') || 'name'
  const type = params.get('type') ?? ''
  const filters = {
    q: query || undefined,
    status: params.get('status') || undefined,
    city: params.get('city') || undefined,
    assignedTo: params.get('person') || undefined,
    noLocation: params.get('noLocation') === '1' ? 'true' : undefined,
  }
  const hasFilters = Object.values(filters).some(Boolean)
  const list = useDealers({
    ...filters,
    type: type || undefined,
    view,
    ...(view === 'list' && { page, limit: size, sort }),
  })
  const people = useFieldPeople({ enabled: can(P.VISIT_VIEW) || manager })
  const [openId, setOpenId] = useState(null)
  const [dialog, setDialog] = useState(null) // 'add' | 'import' | 'field'
  const data = list.data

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
  const clearFilters = () => {
    setSearch('')
    setParam({ q: null, status: null, city: null, person: null, noLocation: null })
  }

  const typeTabs = [
    { key: '', label: 'All' },
    ...(lookups.config?.dealerTypes ?? []).map((item) => ({ key: item.key, label: `${item.label}s` })),
  ]
  const typeCounts = data?.typeCounts
  const tabCounts = typeCounts && {
    '': { count: Object.values(typeCounts).reduce((sum, count) => sum + count, 0) },
    ...Object.fromEntries(Object.entries(typeCounts).map(([key, count]) => [key, { count }])),
  }

  const markers = (view === 'map' ? (data?.dealers ?? []) : [])
    .filter(hasLocation)
    .map((dealer) => ({ id: dealer.id, kind: 'shop', lat: dealer.lat, lng: dealer.lng, tone: dealer.status, title: dealer.locationApprox ? `${dealer.name} (rough spot from its PIN code)` : dealer.name, onClick: () => setOpenId(dealer.id) }))
  const withoutLocation = view === 'map' ? (data?.dealers ?? []).filter((dealer) => !hasLocation(dealer)).length : 0
  const empty = data && data.dealers.length === 0

  return (
    // On desktop the page is exactly the screen height and only the table scrolls (see AppLayout).
    <div data-layout="fill" className="flex flex-col gap-5 lg:min-h-0 lg:flex-1">
      <PageHeader
        title="Dealers"
        eyebrow="Partner shops your field team visits"
        actions={
          <>
            {manager && (
              <Button variant="secondary" onClick={() => setDialog('import')}>
                <UploadIcon size={18} /> Import
              </Button>
            )}
            {manager ? (
              <Button onClick={() => setDialog('add')}>
                <PlusIcon size={18} /> Add dealer
              </Button>
            ) : (
              can(P.VISIT_FIELD) && (
                <Button onClick={() => setDialog('field')}>
                  <PlusIcon size={18} /> New shop
                </Button>
              )
            )}
          </>
        }
      />

      <Card className="min-w-0 flex-1 gap-4 px-0 pt-4 pb-3 lg:min-h-0">
        <div className="flex flex-col gap-3 px-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <LeadViewTabs label="Dealer type" views={typeTabs} value={type} counts={tabCounts} onChange={(key) => setParam({ type: key })} />
            <div className="flex items-center gap-3">
              {list.isFetching && list.isPlaceholderData && <Spinner size={18} className="text-accent-ink" />}
              <ViewToggle view={view} onChange={(next) => setParam({ view: next === 'list' ? null : next })} />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SearchField
              label="Search dealers"
              placeholder="Shop, code, area or phone"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                setParam({ q: event.target.value })
              }}
              className="h-10 basis-72 gap-2 px-3.5 [&_input]:text-[0.8125rem]"
            />
            <Select variant="filter" value={params.get('status') ?? ''} onChange={(event) => setParam({ status: event.target.value })} aria-label="Status" className={filterSelect} wrapperClassName="w-48">
              <option value="">Active and new</option>
              {(lookups.config?.dealerStatuses ?? []).map((item) => (
                <option key={item.key} value={item.key}>{item.label}</option>
              ))}
            </Select>
            {(data?.cities.length ?? 0) > 1 && (
              <SearchSelect
                variant="filter"
                label="City"
                value={params.get('city') ?? ''}
                onChange={(city) => setParam({ city })}
                options={data.cities.map((city) => ({ value: city, label: city }))}
                emptyLabel="All cities"
                searchPlaceholder="Find a city"
                highlight
                className="h-10 pl-3.5 text-[0.8125rem]"
                wrapperClassName="w-40"
              />
            )}
            {(people.data?.length ?? 0) > 1 && (
              <SearchSelect
                variant="filter"
                label="Field executive"
                value={params.get('person') ?? ''}
                onChange={(person) => setParam({ person })}
                options={people.data.map((person) => ({ value: person.id, label: person.name, hint: person.team?.name }))}
                emptyLabel="Everyone’s shops"
                searchPlaceholder="Find a person"
                minWidth={280}
                highlight
                className="h-10 pl-3.5 text-[0.8125rem]"
                wrapperClassName="w-48"
              />
            )}
            <button
              type="button"
              aria-pressed={params.get('noLocation') === '1'}
              onClick={() => setParam({ noLocation: params.get('noLocation') === '1' ? null : '1' })}
              className={cn(
                'flex h-10 cursor-pointer items-center gap-2 rounded-control border px-3.5 text-[0.8125rem] font-medium shadow-xs transition-colors',
                params.get('noLocation') === '1' ? 'border-focus bg-accent-tint text-accent-ink' : 'border-line bg-surface text-ink-2 hover:text-ink',
                focusRing,
              )}
            >
              <MapPinIcon size={15} /> Not on map yet
            </button>
            {hasFilters && (
              <button type="button" onClick={clearFilters} className={cn('h-10 cursor-pointer rounded-control px-2.5 text-[0.8125rem] font-semibold text-accent-ink hover:underline', focusRing)}>
                Clear filters
              </button>
            )}
          </div>
        </div>

        {list.isError ? (
          <EmptyState icon={AlertIcon} tone="rose" title="Can’t load dealers" description={list.error.message} />
        ) : empty ? (
          <EmptyState
            icon={StoreIcon}
            title={hasFilters || type ? 'No dealers match' : 'No dealers yet'}
            description={
              hasFilters || type
                ? 'Try a different search or clear the filters.'
                : manager
                  ? 'Add dealers one by one, or import your list from a spreadsheet.'
                  : 'Your manager assigns shops to you. You can also add a new shop you find.'
            }
            action={
              hasFilters ? (
                <Button variant="secondary" onClick={clearFilters}>Clear filters</Button>
              ) : (
                manager &&
                !type && (
                  <div className="flex gap-2">
                    <Button onClick={() => setDialog('import')} variant="secondary">
                      <UploadIcon size={18} /> Import
                    </Button>
                    <Button onClick={() => setDialog('add')}>
                      <PlusIcon size={18} /> Add dealer
                    </Button>
                  </div>
                )
              )
            }
          />
        ) : view === 'map' ? (
          <div className="flex flex-col gap-2 px-4 lg:min-h-0 lg:flex-1">
            {data ? (
              <MapView cooperative="touch" markers={markers} fitKey={JSON.stringify({ ...filters, type })} className="h-[60dvh] lg:h-auto lg:min-h-0 lg:flex-1" ariaLabel="Map of dealers" />
            ) : (
              <Skeleton className="h-[60dvh] rounded-2xl lg:h-auto lg:flex-1" />
            )}
            <p className="px-1 text-[0.8125rem] text-muted">
              {data && `${markers.length} on the map`}
              {withoutLocation > 0 && (
                <>
                  {' · '}
                  <button type="button" onClick={() => setParam({ noLocation: '1', view: null })} className={cn('cursor-pointer font-semibold text-accent-ink hover:underline', focusRing)}>
                    {withoutLocation} without a pin yet
                  </button>
                </>
              )}
            </p>
          </div>
        ) : (
          <div className="overflow-auto px-2 scrollbar-thin lg:min-h-48 lg:flex-1">
            <ul aria-label="Dealers" className={cn('flex flex-col md:hidden', list.isPlaceholderData && 'opacity-60')}>
              {!data
                ? Array.from({ length: 6 }, (_, index) => (
                    <li key={index} className="border-b border-line-soft px-3 py-3.5">
                      <Skeleton className="h-10 rounded-lg" />
                    </li>
                  ))
                : data.dealers.map((dealer) => (
                    <DealerCard key={dealer.id} dealer={dealer} lookups={lookups} onOpen={() => setOpenId(dealer.id)} />
                  ))}
            </ul>
            <table aria-label="Dealers" aria-busy={list.isFetching} className={cn('hidden w-full min-w-[64rem] border-separate border-spacing-0 text-left text-[0.84375rem] transition-opacity md:table', list.isPlaceholderData && 'opacity-60')}>
              <thead>
                <tr>
                  {COLUMNS.map((column) => (
                    <SortableHeader key={column.label} column={column} sort={sort} onSort={(next) => setParam({ sort: next === 'name' ? null : next })} />
                  ))}
                </tr>
              </thead>
              <tbody>
                {!data
                  ? Array.from({ length: 8 }, (_, index) => (
                      <tr key={index}>
                        {COLUMNS.map((column) => (
                          <td key={column.label} className={cn(cell, column.className)}>
                            <Skeleton className="h-4 w-3/4 rounded-md" />
                          </td>
                        ))}
                      </tr>
                    ))
                  : data.dealers.map((dealer) => (
                      <DealerRow key={dealer.id} dealer={dealer} lookups={lookups} active={dealer.id === openId} onOpen={() => setOpenId(dealer.id)} />
                    ))}
              </tbody>
            </table>
          </div>
        )}

        {view === 'list' && data?.pagination && data.total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-soft px-5 pt-3">
            <div className="min-w-0 flex-1">
              <Pagination {...data.pagination} onPageChange={(next) => setParam({ page: next > 1 ? String(next) : null })} itemLabel={data.total === 1 ? 'dealer' : 'dealers'} />
            </div>
            <Select
              variant="filter"
              aria-label="Rows per page"
              value={String(size)}
              onChange={(event) => setParam({ size: event.target.value === String(PAGE_SIZES[0]) ? null : event.target.value })}
              wrapperClassName="w-36"
              className="h-9 text-[0.8125rem]"
            >
              {[...PAGE_SIZES].sort((a, b) => a - b).map((option) => (
                <option key={option} value={option}>{option} per page</option>
              ))}
            </Select>
          </div>
        )}
      </Card>

      <DealerDrawer dealerId={openId} onClose={() => setOpenId(null)} />
      {dialog === 'add' && <DealerDialog open onClose={() => setDialog(null)} onSaved={(dealer) => setOpenId(dealer.id)} />}
      {dialog === 'import' && <ImportDealersDialog open onClose={() => setDialog(null)} />}
      {dialog === 'field' && <AddVisitDialog open onClose={() => setDialog(null)} />}
    </div>
  )
}

function ViewToggle({ view, onChange }) {
  return (
    <div role="group" aria-label="View" className="flex rounded-control border border-line bg-page/70 p-1">
      {[
        { key: 'list', icon: ListIcon, label: 'Table' },
        { key: 'map', icon: MapIcon, label: 'Map' },
      ].map((item) => (
        <button
          key={item.key}
          type="button"
          aria-pressed={view === item.key}
          onClick={() => onChange(item.key)}
          className={cn(
            'flex h-8 cursor-pointer items-center gap-1.5 rounded-[10px] px-3 text-[0.8125rem] font-semibold transition-colors',
            view === item.key ? 'bg-surface text-ink shadow-card ring-1 ring-line' : 'text-ink-3 hover:text-ink',
            focusRing,
          )}
        >
          <item.icon size={15} /> {item.label}
        </button>
      ))}
    </div>
  )
}

function SortableHeader({ column, sort, onSort }) {
  const base = 'sticky top-0 z-10 border-b border-line bg-surface px-3 py-2.5 text-[0.71875rem] font-bold tracking-[0.08em] whitespace-nowrap text-muted uppercase'
  if (!column.sort) return <th scope="col" className={cn(base, column.className)}>{column.label}</th>
  const active = sort.replace(/^-/, '') === column.sort
  const desc = active && sort.startsWith('-')
  const next = active ? (desc ? column.sort : `-${column.sort}`) : column.desc ? `-${column.sort}` : column.sort
  const Icon = !active ? ChevronsUpDownIcon : desc ? ArrowDownIcon : ArrowUpIcon
  return (
    <th scope="col" aria-sort={active ? (desc ? 'descending' : 'ascending') : 'none'} className={cn(base, column.className)}>
      <button
        type="button"
        onClick={() => onSort(next)}
        className={cn('-mx-1 inline-flex cursor-pointer items-center gap-1 rounded-md px-1 uppercase hover:text-ink', active && 'text-ink', focusRing)}
      >
        {column.label}
        <Icon size={13} className={active ? 'text-accent-ink' : 'opacity-50'} />
      </button>
    </th>
  )
}

function DealerRow({ dealer, lookups, active, onOpen }) {
  const status = lookups.dealerStatus(dealer.status)
  const type = lookups.dealerType(dealer.type)
  const exclusive = dealer.type === 'exclusive'
  const people = dealer.assignedTo
  return (
    <tr onClick={onOpen} className={cn('group cursor-pointer transition-colors', active ? 'bg-accent-tint' : 'hover:bg-page')}>
      <td className={cn(cell, 'pl-5 text-[0.8125rem] font-medium text-muted tabular-nums')}>{dealer.code}</td>
      <td className={cell}>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                onOpen()
              }}
              className={cn('max-w-[22rem] cursor-pointer truncate text-left font-semibold text-ink group-hover:text-accent-ink', focusRing)}
            >
              {dealer.name}
            </button>
            {exclusive && <Pill tone={type.tone} size="sm" className="py-0.5">Exclusive</Pill>}
          </span>
          <span className="max-w-[22rem] truncate text-[0.78125rem] text-muted">{dealer.area || '—'}</span>
        </div>
      </td>
      <td className={cn(cell, 'text-ink-2')}>
        <span className="flex items-center gap-1.5">
          <span className="truncate">{dealer.city || '—'}</span>
          {!hasLocation(dealer) && <NotOnMap />}
        </span>
        {dealer.state && <span className="block text-[0.78125rem] text-muted">{dealer.state}</span>}
      </td>
      <td className={cell}>
        <span className="block max-w-48 truncate text-ink-2">{dealer.contactName || '—'}</span>
        <span className="block text-[0.78125rem] text-muted tabular-nums">{dealer.phone ?? 'No phone'}</span>
      </td>
      <td className={cell}>
        {people.length === 0 ? (
          <span className="text-[0.8125rem] text-muted">Unassigned</span>
        ) : (
          <span className="flex min-w-0 items-center gap-2">
            <span className="flex flex-none -space-x-2">
              {people.slice(0, 3).map((person) => (
                <Avatar key={person.id} name={person.name} userId={person.id} size="sm" className="size-7 text-[0.625rem] ring-2 ring-surface" />
              ))}
            </span>
            <span className="truncate text-ink-2">
              {people[0].name.split(' ')[0]}
              {people.length > 1 && <span className="text-muted"> +{people.length - 1}</span>}
            </span>
          </span>
        )}
      </td>
      <td className={cell}>
        <span className={cn('block', dealer.lastVisitAt ? 'text-ink-2' : 'text-muted')}>{dealer.lastVisitAt ? formatRelativeTime(dealer.lastVisitAt) : 'Never'}</span>
        {dealer.visitCount > 0 && (
          <span className="block text-[0.78125rem] text-muted">
            {dealer.visitCount} visit{dealer.visitCount === 1 ? '' : 's'}
          </span>
        )}
      </td>
      <td className={cn(cell, 'pr-5')}>
        <Pill tone={status.tone} size="sm">{status.label}</Pill>
      </td>
    </tr>
  )
}

/** Shop with no map location yet (this is not about the PIN code); the first check-in there saves it. */
function NotOnMap() {
  return (
    <span title="Not on the map yet. Its location is saved at the first check-in, or set it with Edit." className="flex-none">
      <Pill tone="sun" size="sm" className="px-2 py-0.5 text-[0.6875rem]">Not on map</Pill>
    </span>
  )
}

/** Phone layout: one card per shop instead of the wide table. */
function DealerCard({ dealer, lookups, onOpen }) {
  const status = lookups.dealerStatus(dealer.status)
  const type = lookups.dealerType(dealer.type)
  return (
    <li className="border-b border-line-soft last:border-0">
      <button type="button" onClick={onOpen} className={cn('flex w-full cursor-pointer flex-col gap-1 rounded-xl px-3 py-3 text-left hover:bg-page', focusRing)}>
        <span className="flex items-start justify-between gap-3">
          <span className="min-w-0 font-semibold text-ink">{dealer.name}</span>
          <Pill tone={status.tone} size="sm" className="flex-none">{status.label}</Pill>
        </span>
        <span className="flex flex-wrap items-center gap-1.5 text-[0.8125rem] text-muted">
          {dealer.type === 'exclusive' && <Pill tone={type.tone} size="sm" className="py-0.5">Exclusive</Pill>}
          <span>{[dealer.code, dealer.area, dealer.city].filter(Boolean).join(' · ')}</span>
          {!hasLocation(dealer) && <NotOnMap />}
        </span>
        <span className="text-[0.8125rem] text-ink-2">
          {[dealer.contactName, dealer.phone].filter(Boolean).join(' · ') || 'No contact'}
          <span className="text-muted"> · {dealer.lastVisitAt ? `Visited ${formatRelativeTime(dealer.lastVisitAt)}` : 'Never visited'}</span>
        </span>
      </button>
    </li>
  )
}
