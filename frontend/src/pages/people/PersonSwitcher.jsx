import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useLeadTeams } from '../../api/leads'
import { ChevronsUpDownIcon, SearchIcon } from '../../components/icons'
import { cn } from '../../lib/cn'
import { getInitials } from '../../lib/format'
import { focusRing } from '../../lib/styles'

/**
 * "Switch person": a searchable list of everyone in the viewer's teams, grouped by team.
 * Keeps the chosen period when moving to another person.
 */
export function PersonSwitcher({ currentId, period }) {
  const navigate = useNavigate()
  const teams = useLeadTeams()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const box = useRef(null)
  const input = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    input.current?.focus()
    const close = (event) => !box.current?.contains(event.target) && setOpen(false)
    const onKey = (event) => event.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return (teams.data ?? [])
      .map((team) => ({
        ...team,
        people: team.people.filter(
          (person) => !needle || person.name.toLowerCase().includes(needle) || team.name.toLowerCase().includes(needle),
        ),
      }))
      .filter((team) => team.people.length > 0)
  }, [teams.data, query])

  function pick(id) {
    setOpen(false)
    setQuery('')
    if (id !== currentId) navigate(`/people/${id}${period && period !== 'week' ? `?period=${period}` : ''}`)
  }

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          'flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface px-3 text-[0.8125rem] font-semibold text-ink-2 shadow-xs transition-colors hover:bg-page hover:text-ink',
          focusRing,
        )}
      >
        Switch person
        <ChevronsUpDownIcon size={15} />
      </button>

      {open && (
        <div className="absolute right-0 z-40 mt-2 flex w-72 flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-card motion-safe:animate-rise">
          <label className="flex items-center gap-2 border-b border-line px-3.5 py-2.5 text-muted">
            <SearchIcon size={16} />
            <span className="sr-only">Find a person</span>
            <input
              ref={input}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Find a person or team"
              className="min-w-0 flex-1 bg-transparent text-[0.8125rem] text-ink outline-none placeholder:text-muted"
            />
          </label>
          <div role="listbox" className="max-h-80 overflow-y-auto p-1.5">
            {teams.isPending && <p className="px-3 py-4 text-[0.8125rem] text-muted">Loading people…</p>}
            {!teams.isPending && groups.length === 0 && (
              <p className="px-3 py-4 text-[0.8125rem] text-muted">Nobody matches “{query}”.</p>
            )}
            {groups.map((team) => (
              <div key={team.id} className="pb-1">
                <p className="flex items-center gap-1.5 px-2.5 pt-2 pb-1 text-[0.6875rem] font-bold tracking-wide text-muted uppercase">
                  {team.name}
                </p>
                {team.people.map((person) => {
                  const current = person.id === currentId
                  return (
                    <button
                      key={person.id}
                      type="button"
                      role="option"
                      aria-selected={current}
                      onClick={() => pick(person.id)}
                      className={cn(
                        'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors',
                        current ? 'bg-page' : 'hover:bg-page',
                        focusRing,
                      )}
                    >
                      <span className="relative flex-none">
                        <span
                          className={cn(
                            'flex size-7 items-center justify-center rounded-full text-[0.625rem] font-bold',
                            current ? 'bg-[#4B5BA0] text-white' : 'bg-[#EEF0F6] text-[#4B5BA0]',
                          )}
                        >
                          {getInitials(person.name)}
                        </span>
                        {person.online && (
                          <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-surface bg-src-web" />
                        )}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col leading-tight">
                        <span className={cn('truncate text-[0.8125rem] font-semibold', 'text-ink')}>
                          {person.name}
                        </span>
                        <span className="truncate text-[0.6875rem] text-muted">
                          {person.absentToday ? 'Absent today' : `${person.open} open lead${person.open === 1 ? '' : 's'}`}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
