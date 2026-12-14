import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { useDealers, useFieldPeople } from '../../api/visits'
import { useAuth } from '../../auth/useAuth'
import { PageHeader } from '../../components/PageHeader'
import { SearchField } from '../../components/SearchField'
import { AlertIcon, ListIcon, MapIcon, MapPinIcon, PlusIcon, StoreIcon, UploadIcon } from '../../components/icons'
import { Button } from '../../components/ui/Button'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pagination } from '../../components/ui/Pagination'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { P } from '../../constants/permissions'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { AddVisitDialog } from './AddVisitDialog'
import { DealerDialog } from './DealerDialog'
import { DealerDrawer } from './DealerDrawer'
import { ImportDealersDialog } from './ImportDealersDialog'
import { MapView } from './MapView'
import { hasLocation, useVisitLookups } from './visitFormat'

const panel = 'rounded-2xl border border-line bg-surface shadow-card'

/** Dealers and distributors in scope, as a list or on a map. */
export function DealersPage() {
  const { can } = useAuth()
  const lookups = useVisitLookups()
  const manager = can(P.VISIT_MANAGE)
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === 'map' ? 'map' : 'list'
  const [search, setSearch] = useState(params.get('q') ?? '')
  const query = useDebouncedValue(search, 300)
  const page = Number(params.get('page') ?? 1)
  const filters = {
    q: query || undefined,
    status: params.get('status') || undefined,
    type: params.get('type') || undefined,
    city: params.get('city') || undefined,
    assignedTo: params.get('person') || undefined,
    noLocation: params.get('noLocation') === '1' ? 'true' : undefined,
  }
  const list = useDealers({ ...filters, view, page: view === 'list' ? page : undefined, limit: view === 'list' ? 25 : undefined })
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

  const markers = (data?.dealers ?? [])
    .filter(hasLocation)
    .map((dealer) => ({ id: dealer.id, kind: 'shop', lat: dealer.lat, lng: dealer.lng, tone: dealer.status, title: dealer.name, onClick: () => setOpenId(dealer.id) }))
  const withoutLocation = (data?.dealers ?? []).filter((dealer) => !hasLocation(dealer)).length

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Dealers"
        eyebrow={data ? `${data.total} shop${data.total === 1 ? '' : 's'}` : ' '}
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

      <div className="flex flex-wrap items-center gap-2.5">
        <SearchField
          label="Search dealers"
          placeholder="Name, code, area or city"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
            setParam({ q: event.target.value })
          }}
        />
        <Select variant="filter" value={params.get('status') ?? ''} onChange={(event) => setParam({ status: event.target.value })} aria-label="Status">
          <option value="">Active and new</option>
          {(lookups.config?.dealerStatuses ?? []).map((item) => (
            <option key={item.key} value={item.key}>{item.label}</option>
          ))}
        </Select>
        <Select variant="filter" value={params.get('type') ?? ''} onChange={(event) => setParam({ type: event.target.value })} aria-label="Type">
          <option value="">Dealers and distributors</option>
          {(lookups.config?.dealerTypes ?? []).map((item) => (
            <option key={item.key} value={item.key}>{item.label}s</option>
          ))}
        </Select>
        {(data?.cities.length ?? 0) > 1 && (
          <Select variant="filter" value={params.get('city') ?? ''} onChange={(event) => setParam({ city: event.target.value })} aria-label="City">
            <option value="">All cities</option>
            {data.cities.map((city) => (
              <option key={city} value={city}>{city}</option>
            ))}
          </Select>
        )}
        {(people.data?.length ?? 0) > 1 && (
          <Select variant="filter" value={params.get('person') ?? ''} onChange={(event) => setParam({ person: event.target.value })} aria-label="Executive">
            <option value="">Everyone’s shops</option>
            {people.data.map((person) => (
              <option key={person.id} value={person.id}>{person.name}</option>
            ))}
          </Select>
        )}
        <button
          type="button"
          aria-pressed={params.get('noLocation') === '1'}
          onClick={() => setParam({ noLocation: params.get('noLocation') === '1' ? null : '1' })}
          className={cn(
            'flex h-11.5 cursor-pointer items-center gap-2 rounded-control border px-3.5 text-sm font-medium shadow-xs transition-colors',
            params.get('noLocation') === '1' ? 'border-focus bg-accent-tint text-accent-ink' : 'border-line bg-surface text-ink-2 hover:text-ink',
            focusRing,
          )}
        >
          <MapPinIcon size={16} /> No location
        </button>
        <div className="ml-auto flex rounded-control border border-line bg-surface p-1 shadow-xs">
          {[
            { key: 'list', icon: ListIcon, label: 'List' },
            { key: 'map', icon: MapIcon, label: 'Map' },
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={view === item.key}
              onClick={() => setParam({ view: item.key === 'list' ? null : item.key })}
              className={cn(
                'flex h-9 cursor-pointer items-center gap-1.5 rounded-[0.65rem] px-3.5 text-sm font-semibold transition-colors',
                view === item.key ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink',
                focusRing,
              )}
            >
              <item.icon size={16} /> {item.label}
            </button>
          ))}
        </div>
      </div>

      {list.isError ? (
        <div className={panel}>
          <EmptyState icon={AlertIcon} tone="rose" title="Can’t load dealers" description={list.error.message} />
        </div>
      ) : !data ? (
        <Skeleton className="h-96 rounded-2xl" />
      ) : data.dealers.length === 0 ? (
        <div className={panel}>
          <EmptyState
            icon={StoreIcon}
            title={query || Object.values(filters).some(Boolean) ? 'No dealers match' : 'No dealers yet'}
            description={manager ? 'Add dealers one by one, or import your list from a spreadsheet.' : 'Your manager assigns shops to you. You can also add a new shop you find.'}
            action={
              manager && (
                <div className="flex gap-2">
                  <Button onClick={() => setDialog('import')} variant="secondary">
                    <UploadIcon size={18} /> Import
                  </Button>
                  <Button onClick={() => setDialog('add')}>
                    <PlusIcon size={18} /> Add dealer
                  </Button>
                </div>
              )
            }
          />
        </div>
      ) : view === 'map' ? (
        <div className={cn(panel, 'flex flex-col gap-2 p-2')}>
          <MapView markers={markers} fitKey={JSON.stringify(filters)} className="h-[65dvh]" ariaLabel="Map of dealers" />
          {withoutLocation > 0 && (
            <button type="button" onClick={() => setParam({ noLocation: '1', view: null })} className={cn('w-fit px-2 pb-1 text-left text-[0.8125rem] text-muted hover:text-ink', focusRing)}>
              {withoutLocation} shop{withoutLocation === 1 ? '' : 's'} not on the map (no location yet) →
            </button>
          )}
        </div>
      ) : (
        <div className={cn(panel, 'overflow-hidden')}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[46rem] text-left text-sm">
              <thead className="border-b border-line bg-page/60 text-[0.75rem] text-muted">
                <tr>
                  <th className="px-5 py-3 font-semibold">Shop</th>
                  <th className="px-3 py-3 font-semibold">Area</th>
                  <th className="px-3 py-3 font-semibold">Visited by</th>
                  <th className="px-3 py-3 font-semibold">Last visit</th>
                  <th className="px-3 py-3 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.dealers.map((dealer) => {
                  const status = lookups.dealerStatus(dealer.status)
                  return (
                    <tr key={dealer.id} onClick={() => setOpenId(dealer.id)} className="cursor-pointer border-b border-line last:border-0 hover:bg-page">
                      <td className="px-5 py-3">
                        <button type="button" onClick={() => setOpenId(dealer.id)} className={cn('flex items-center gap-3 text-left', focusRing)}>
                          <span className={cn('flex size-9 flex-none items-center justify-center rounded-xl', dealer.type === 'distributor' ? 'bg-lavender text-lavender-ink' : 'bg-accent-tint text-accent-ink')}>
                            <StoreIcon size={17} />
                          </span>
                          <span className="flex min-w-0 flex-col">
                            <span className="truncate font-semibold">{dealer.name}</span>
                            <span className="text-[0.75rem] text-muted">
                              {dealer.code} · {lookups.dealerType(dealer.type)}
                            </span>
                          </span>
                        </button>
                      </td>
                      <td className="px-3 py-3 text-ink-2">
                        <span className="flex items-center gap-1.5">
                          {!hasLocation(dealer) && <MapPinIcon size={14} className="text-sun-ink" aria-label="No location yet" />}
                          {[dealer.area, dealer.city].filter(Boolean).join(', ') || '—'}
                        </span>
                      </td>
                      <td className="max-w-48 truncate px-3 py-3 text-ink-2">{dealer.assignedTo.map((person) => person.name).join(', ') || '—'}</td>
                      <td className="px-3 py-3 text-ink-2">{dealer.lastVisitAt ? formatRelativeTime(dealer.lastVisitAt) : 'Never'}</td>
                      <td className="px-3 py-3">
                        <Pill tone={status.tone} size="sm">{status.label}</Pill>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {data.pagination && (
            <div className="border-t border-line px-5 py-3">
              <Pagination {...data.pagination} onPageChange={(next) => setParam({ page: String(next) })} itemLabel="dealers" />
            </div>
          )}
        </div>
      )}

      <DealerDrawer dealerId={openId} onClose={() => setOpenId(null)} />
      {dialog === 'add' && <DealerDialog open onClose={() => setDialog(null)} onSaved={(dealer) => setOpenId(dealer.id)} />}
      {dialog === 'import' && <ImportDealersDialog open onClose={() => setDialog(null)} />}
      {dialog === 'field' && <AddVisitDialog open onClose={() => setDialog(null)} />}
    </div>
  )
}
