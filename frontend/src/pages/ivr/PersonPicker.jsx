import { useState } from 'react'
import { AlertIcon, UsersIcon } from '../../components/icons'
import { SearchField } from '../../components/SearchField'
import { Avatar } from '../../components/ui/Avatar'
import { EmptyState } from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { toneFor } from '../leads/leadFormat'

/**
 * A searchable list of people to pick one from (radio group).
 * people: [{ id, name, title?, team?: { name } }]   query: a React Query result for them
 */
export function PersonPicker({ query, value, onChange, label, emptyTitle, emptyText, sortFirst }) {
  const [search, setSearch] = useState('')
  const all = query.data ?? []
  const term = search.trim().toLowerCase()
  const people = all
    .filter((person) => !term || person.name.toLowerCase().includes(term) || person.team?.name?.toLowerCase().includes(term))
    .sort((a, b) => (sortFirst ? Number(sortFirst(b)) - Number(sortFirst(a)) : 0))

  return (
    <div className="flex flex-col gap-3">
      {all.length > 6 && (
        <SearchField
          label={`Search ${label.toLowerCase()}`}
          placeholder="Search by name or team"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="max-w-none flex-none basis-auto"
        />
      )}
      <div
        role="radiogroup"
        aria-label={label}
        className="-mx-1 flex max-h-[min(16rem,40dvh)] flex-col gap-1 overflow-y-auto px-1 scrollbar-thin"
      >
        {query.isPending ? (
          Array.from({ length: 3 }, (_, index) => <Skeleton key={index} className="h-13 w-full rounded-xl" />)
        ) : query.isError ? (
          <EmptyState icon={AlertIcon} tone="rose" title="Couldn’t load people" description={query.error.message} />
        ) : all.length === 0 ? (
          <EmptyState icon={UsersIcon} title={emptyTitle} description={emptyText} />
        ) : people.length === 0 ? (
          <p className="px-2 py-6 text-center text-[0.84375rem] text-muted">Nobody matches that search.</p>
        ) : (
          people.map((person) => {
            const selected = person.id === value
            return (
              <button
                key={person.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onChange(person.id)}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-all duration-150',
                  focusRing,
                  selected
                    ? 'border-focus bg-lavender/60 shadow-[0_0_0_3px_var(--color-focus-ring)]'
                    : 'border-transparent hover:bg-page',
                )}
              >
                <Avatar name={person.name} userId={person.id} tone={toneFor(person.id)} />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-semibold">{person.name}</span>
                  <span className="truncate text-xs text-muted">
                    {[person.title, person.team?.name ?? 'No team'].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    'ml-auto flex size-5 flex-none items-center justify-center rounded-full border transition-colors',
                    selected ? 'border-accent bg-accent' : 'border-field-line',
                  )}
                >
                  {selected && <span className="size-2 rounded-full bg-white" />} {/* theme-ok: on the accent fill */}
                </span>
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}
