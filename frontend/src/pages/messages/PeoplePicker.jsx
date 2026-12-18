import { useState } from 'react'
import { useChatPeople } from '../../api/chat'
import { CheckIcon, SearchIcon } from '../../components/icons'
import { Skeleton } from '../../components/ui/Skeleton'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { ChatAvatar } from './ChatAvatar'

/**
 * Search and choose colleagues. With `multi`, rows toggle on and off (`selectedIds`); otherwise
 * choosing a person calls `onPick` at once. `excludeIds` hides people already in the chat.
 */
export function PeoplePicker({ multi = false, selectedIds = [], excludeIds = [], onPick, autoFocus = false, className }) {
  const [search, setSearch] = useState('')
  const debounced = useDebouncedValue(search.trim(), 200)
  const people = useChatPeople(debounced)
  const shown = (people.data ?? []).filter((person) => !excludeIds.includes(person.id))

  return (
    <div className={cn('flex min-h-0 flex-col gap-3', className)}>
      <label className="flex h-11 flex-none items-center gap-2.5 rounded-control border border-field-line bg-field px-3.5 text-muted focus-within:border-focus focus-within:bg-surface focus-within:ring-3 focus-within:ring-focus-ring">
        <SearchIcon size={17} />
        <span className="sr-only">Search people</span>
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search by name"
          data-autofocus={autoFocus ? '' : undefined}
          className="min-w-0 flex-1 bg-transparent text-[0.875rem] text-ink outline-none placeholder:text-muted"
        />
      </label>
      <ul className="-mx-2 flex min-h-0 flex-1 flex-col overflow-y-auto" aria-label="People">
        {people.isLoading &&
          [0, 1, 2, 3].map((index) => (
            <li key={index} className="flex items-center gap-3 px-2 py-2.5">
              <Skeleton className="size-9.5 rounded-full" />
              <Skeleton className="h-4 w-40" />
            </li>
          ))}
        {people.isError && <li className="px-2 py-6 text-center text-[0.84375rem] text-rose-ink">Could not load people. Try again.</li>}
        {!people.isLoading && !people.isError && shown.length === 0 && (
          <li className="px-2 py-6 text-center text-[0.84375rem] text-muted">{debounced ? `Nobody called “${debounced}”` : 'No one to add'}</li>
        )}
        {shown.map((person) => {
          const selected = selectedIds.includes(person.id)
          return (
            <li key={person.id}>
              <button
                type="button"
                onClick={() => onPick(person)}
                aria-pressed={multi ? selected : undefined}
                className={cn('flex w-full cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors hover:bg-page', focusRing)}
              >
                <ChatAvatar person={person} size="lg" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[0.90625rem] font-semibold">{person.name}</span>
                  {person.team && <span className="truncate text-[0.75rem] text-muted">{person.team}</span>}
                </span>
                {multi && (
                  <span
                    className={cn(
                      'flex size-6 flex-none items-center justify-center rounded-full border-2 transition-colors',
                      selected ? 'border-accent bg-accent text-white' : 'border-field-line',
                    )}
                  >
                    {selected && <CheckIcon size={14} />}
                  </span>
                )}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
