import { useMemo, useState } from 'react'
import { useDealers } from '../../api/visits'
import { SearchField } from '../../components/SearchField'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { Dialog } from '../../components/ui/Dialog'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { WEEK } from './planFormat'
import { hasLocation, placeLine } from './visitFormat'

const toStop = (dealer) => ({
  id: dealer.id,
  code: dealer.code,
  name: dealer.name,
  type: dealer.type,
  status: dealer.status,
  area: dealer.area,
  city: dealer.city,
  lat: dealer.lat,
  lng: dealer.lng,
})

/** Pick shops to add to one day of a beat plan. The person's own shops come first. */
export function PickShopsDialog({ open, onClose, person, day, dayLabel, already, onAdd }) {
  const dealers = useDealers({ view: 'map' }, { enabled: open })
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState(() => new Set())
  const [onlyTheirs, setOnlyTheirs] = useState(true)

  // Which other days each shop is already on, e.g. "Mon, Thu".
  const onDays = useMemo(() => {
    const map = new Map()
    for (const item of WEEK) {
      for (const stop of already[item.key] ?? []) {
        map.set(stop.id, [...(map.get(stop.id) ?? []), item.short])
      }
    }
    return map
  }, [already])
  const onThisDay = useMemo(() => new Set((already[day] ?? []).map((stop) => stop.id)), [already, day])

  const all = dealers.data?.dealers ?? []
  const isTheirs = (dealer) => dealer.assignedTo.some((ref) => ref.id === person?.id)
  const theirCount = all.filter(isTheirs).length
  const term = search.trim().toLowerCase()
  const list = all
    .filter((dealer) => !onlyTheirs || theirCount === 0 || isTheirs(dealer))
    .filter((dealer) => !term || [dealer.name, dealer.code, dealer.area, dealer.city].some((value) => value?.toLowerCase().includes(term)))
    .sort((a, b) => Number(onDays.has(a.id)) - Number(onDays.has(b.id)) || a.name.localeCompare(b.name))

  const toggle = (id) =>
    setPicked((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const add = () => {
    onAdd(all.filter((dealer) => picked.has(dealer.id)).map(toStop))
    onClose()
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      placement="right"
      size="md"
      title={`Add shops to ${dayLabel}`}
      description={person ? `For ${person.name}` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={add} disabled={picked.size === 0}>
            Add {picked.size || ''} shop{picked.size === 1 ? '' : 's'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <SearchField label="Search shops" placeholder="Name, code or area" value={search} onChange={(event) => setSearch(event.target.value)} className="max-w-none flex-none" data-autofocus />
        {theirCount > 0 && theirCount < all.length && (
          <label className="flex items-center gap-2 text-[0.8125rem] text-ink-2">
            <Checkbox checked={onlyTheirs} onChange={(event) => setOnlyTheirs(event.target.checked)} />
            Only {person?.name ? `${person.name.split(' ')[0]}’s` : 'their'} shops ({theirCount})
          </label>
        )}
        {dealers.isError ? (
          <p className="text-[0.875rem] text-rose-ink">{dealers.error.message}</p>
        ) : !dealers.data ? (
          <div className="flex flex-col gap-2">
            {[1, 2, 3, 4].map((key) => (
              <Skeleton key={key} className="h-14" />
            ))}
          </div>
        ) : list.length === 0 ? (
          <p className="py-8 text-center text-[0.875rem] text-muted">{all.length === 0 ? 'No shops yet. Add dealers first.' : 'No shops match.'}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {list.slice(0, 300).map((dealer) => {
              const disabled = onThisDay.has(dealer.id)
              const days = onDays.get(dealer.id)
              return (
                <li key={dealer.id}>
                  <label
                    className={cn(
                      'flex items-center gap-3 rounded-xl border px-3 py-2.5 transition-colors',
                      disabled ? 'border-transparent opacity-50' : 'cursor-pointer border-line hover:bg-page',
                      picked.has(dealer.id) && 'border-focus bg-accent-tint/60',
                    )}
                  >
                    <Checkbox checked={disabled || picked.has(dealer.id)} disabled={disabled} onChange={() => toggle(dealer.id)} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[0.875rem] font-semibold">{dealer.name}</span>
                      <span className="truncate text-[0.75rem] text-muted">
                        {placeLine(dealer) || dealer.code}
                        {!hasLocation(dealer) && ' · no location yet'}
                      </span>
                    </span>
                    {days && <span className="flex-none text-[0.75rem] text-muted">{disabled ? 'On this day' : `On ${days.join(', ')}`}</span>}
                  </label>
                </li>
              )
            })}
          </ul>
        )}
        {list.length > 300 && <p className="text-[0.75rem] text-muted">Showing 300 of {list.length}. Search to narrow it down.</p>}
      </div>
    </Dialog>
  )
}
