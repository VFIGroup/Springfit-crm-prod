import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { CheckIcon, ChevronDownIcon, SearchIcon } from '../../components/icons'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { brandColor } from '../distribution/distributionFormat'

/**
 * The Owner filter: one person, picked from a searchable list grouped by team (on All teams) or
 * a single team's people. Same look as MultiFilter.
 *
 * @param {{ id, name, isSelf?, team?: { id, name, brand } }[]} people
 * @param {boolean} grouped   Show team headings (All teams)
 */
export function PersonFilter({ label, value, onChange, people, allLabel, grouped, className }) {
  const id = useId()
  const rootRef = useRef(null)
  const inputRef = useRef(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const current = people.find((person) => person.id === value)

  useEffect(() => {
    if (!open) return undefined
    inputRef.current?.focus()
    const onPointer = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false)
    }
    const onKey = (event) => event.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const matches = people.filter(
      (person) =>
        !needle || person.name.toLowerCase().includes(needle) || person.team?.name.toLowerCase().includes(needle),
    )
    if (!grouped) return [{ key: 'all', team: null, people: matches }]
    const byTeam = new Map()
    for (const person of matches) {
      const key = person.team?.id ?? 'none'
      if (!byTeam.has(key)) byTeam.set(key, { key, team: person.team ?? null, people: [] })
      byTeam.get(key).people.push(person)
    }
    return [...byTeam.values()].sort((a, b) => (a.team?.name ?? '~').localeCompare(b.team?.name ?? '~'))
  }, [people, query, grouped])

  function pick(personId) {
    onChange(personId)
    setOpen(false)
    setQuery('')
  }

  const row = cn(
    'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[0.8125rem] transition-colors hover:bg-page',
    focusRing,
  )
  const nameOf = (person) => (person.isSelf ? `${person.name} (you)` : person.name)
  const empty = groups.every((group) => group.people.length === 0)

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={id}
        aria-label={`${label}: ${current ? current.name : allLabel}`}
        title={label}
        className={cn(
          'flex h-10 w-full cursor-pointer items-center gap-2 rounded-control border border-line bg-surface pr-3 pl-3.5 text-left text-[0.8125rem] text-ink shadow-xs transition-colors',
          focusRing,
          value && 'border-focus/60 bg-lavender/40',
        )}
      >
        <span className="min-w-0 flex-1 truncate">{current ? nameOf(current) : value ? 'Selected person' : allLabel}</span>
        <ChevronDownIcon size={18} className={cn('flex-none text-muted transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <div
          id={id}
          className="absolute top-full left-0 z-30 mt-2 flex w-full min-w-64 flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_18px_48px_-12px_rgb(29_27_47_/_0.25)] motion-safe:animate-rise"
        >
          <label className="flex items-center gap-2 border-b border-line-soft px-3 py-2.5 text-muted">
            <SearchIcon size={15} />
            <span className="sr-only">Find a person</span>
            <input
              ref={inputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={grouped ? 'Find a person or team' : 'Find a person'}
              className="min-w-0 flex-1 bg-transparent text-[0.8125rem] text-ink outline-none placeholder:text-muted"
            />
          </label>
          <div role="listbox" aria-label={label} className="flex max-h-80 flex-col overflow-y-auto p-1.5 scrollbar-thin">
            <button type="button" role="option" aria-selected={!value} onClick={() => pick('')} className={cn(row, 'font-semibold')}>
              <span className="min-w-0 flex-1 truncate">{allLabel}</span>
              {!value && <CheckIcon size={14} strokeWidth={2.6} className="text-accent-ink" />}
            </button>
            <div className="mx-2 my-1 h-px bg-line-soft" aria-hidden="true" />
            {empty && <p className="px-2.5 py-3 text-[0.8125rem] text-muted">Nobody matches “{query}”.</p>}
            {groups.map((group) =>
              group.people.length === 0 ? null : (
                <div key={group.key} className="flex flex-col">
                  {grouped && (
                    <p className="flex items-center gap-1.5 px-2.5 pt-2 pb-1 text-[0.6875rem] font-bold tracking-wide text-muted uppercase">
                      <span
                        className="size-1.5 rounded-full"
                        style={{ background: group.team?.brand ? brandColor(group.team.brand) : 'var(--color-line)' }}
                      />
                      {group.team?.name ?? 'No team'}
                    </p>
                  )}
                  {group.people.map((person) => {
                    const selected = person.id === value
                    return (
                      <button
                        key={person.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => pick(person.id)}
                        className={cn(row, selected ? 'font-semibold text-ink' : 'text-ink-2')}
                      >
                        <span className="min-w-0 flex-1 truncate">{nameOf(person)}</span>
                        {selected && <CheckIcon size={14} strokeWidth={2.6} className="text-accent-ink" />}
                      </button>
                    )
                  })}
                </div>
              ),
            )}
          </div>
        </div>
      )}
    </div>
  )
}
