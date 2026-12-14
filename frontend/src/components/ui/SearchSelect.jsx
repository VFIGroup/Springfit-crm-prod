import { useEffect, useId, useRef, useState } from 'react'
import { cn } from '../../lib/cn'
import { CheckIcon, ChevronDownIcon, SearchIcon } from '../icons'

const VARIANTS = {
  // Matches <Input> / <Select variant="field">: for forms
  field: 'h-12.5 border-field-line bg-field pl-4 text-[0.90625rem] focus-visible:bg-surface',
  // Matches <Select variant="filter">: for toolbars and filters
  filter: 'h-11.5 border-line bg-surface pl-4 text-sm shadow-xs',
}
const GAP = 6
const EDGE = 8
const MAX_HEIGHT = 380

/** Puts the open list under the button (or above it when there is more room there), on screen. */
function place(trigger, panel, minWidth) {
  const rect = trigger.getBoundingClientRect()
  const width = Math.min(Math.max(rect.width, minWidth), window.innerWidth - EDGE * 2)
  const left = Math.min(Math.max(rect.left, EDGE), window.innerWidth - width - EDGE)
  const below = window.innerHeight - rect.bottom - GAP - EDGE
  const above = rect.top - GAP - EDGE
  const down = below >= 260 || below >= above
  Object.assign(panel.style, {
    left: `${left}px`,
    right: 'auto',
    width: `${width}px`,
    top: down ? `${rect.bottom + GAP}px` : 'auto',
    bottom: down ? 'auto' : `${window.innerHeight - rect.top + GAP}px`,
    maxHeight: `${Math.min(down ? below : above, MAX_HEIGHT)}px`,
  })
}

const matches = (option, needle) =>
  !needle || [option.label, option.hint, option.group, option.keywords].some((text) => text && String(text).toLowerCase().includes(needle))

/**
 * A dropdown with a search box, for long lists (people, cities, shops). Use <Select> for short ones.
 * The list opens in the top layer (HTML popover), so it is never cut off by a dialog or a scrolling
 * panel and works inside <Dialog>. Arrow keys move, Enter picks, Escape closes.
 *
 * @param {string} value                 Selected value ('' = none)
 * @param {(value: string) => void} onChange
 * @param {{ value: string, label: string, hint?: string, group?: string, keywords?: string }[]} options
 *        `hint` is shown in grey (e.g. the team); `group` adds headings (keep options in group order);
 *        `keywords` are searched but not shown (e.g. a shop code).
 * @param {string} [emptyLabel]          First choice meaning "none / all" (value ''), e.g. "All cities"
 * @param {string} [placeholder]         Shown when nothing is picked and there is no emptyLabel
 * @param {string} label                 Accessible name (also for the search box)
 * @param {boolean} [highlight]          Tint the button while a value is picked (active filters)
 * @param {number} [searchFrom]          Show the search box from this many options (default 8)
 * Other props (id, data-autofocus, aria-invalid…) go to the button, so <FormField id> labels it.
 */
export function SearchSelect({
  value,
  onChange,
  options,
  emptyLabel,
  placeholder = 'Choose…',
  label,
  searchPlaceholder = 'Search',
  variant = 'field',
  highlight = false,
  searchFrom = 8,
  minWidth = 240,
  disabled = false,
  className,
  wrapperClassName,
  ...buttonProps
}) {
  const panelId = useId()
  const listId = useId()
  const triggerRef = useRef(null)
  const panelRef = useRef(null)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)

  const all = emptyLabel !== undefined ? [{ value: '', label: emptyLabel, empty: true }, ...options] : options
  const needle = query.trim().toLowerCase()
  const items = all.filter((option) => option.empty || matches(option, needle))
  const current = options.find((option) => option.value === value)
  const searchable = options.length >= searchFrom

  // While open: follow the button when the page or a dialog scrolls, or the window resizes.
  useEffect(() => {
    if (!open) return undefined
    const follow = () => triggerRef.current && panelRef.current && place(triggerRef.current, panelRef.current, minWidth)
    window.addEventListener('resize', follow)
    window.addEventListener('scroll', follow, true)
    return () => {
      window.removeEventListener('resize', follow)
      window.removeEventListener('scroll', follow, true)
    }
  }, [open, minWidth])

  // Keep the highlighted option in view while moving with the arrow keys.
  useEffect(() => {
    if (open) listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  function onBeforeToggle(event) {
    if (event.newState !== 'open') return
    place(triggerRef.current, event.currentTarget, minWidth)
    setQuery('')
    setActive(Math.max(0, all.findIndex((option) => option.value === (value ?? ''))))
  }

  function onToggle(event) {
    const isOpen = event.newState === 'open'
    setOpen(isOpen)
    if (isOpen) (inputRef.current ?? listRef.current)?.focus()
    else if (panelRef.current?.contains(document.activeElement) || document.activeElement === document.body)
      triggerRef.current?.focus()
  }

  function pick(option) {
    onChange(option.value)
    panelRef.current?.hidePopover()
    triggerRef.current?.focus()
  }

  function onKeyDown(event) {
    const last = items.length - 1
    const moves = { ArrowDown: Math.min(active + 1, last), ArrowUp: Math.max(active - 1, 0), Home: 0, End: last, PageDown: Math.min(active + 8, last), PageUp: Math.max(active - 8, 0) }
    if (event.key in moves && !(searchable && (event.key === 'Home' || event.key === 'End'))) {
      event.preventDefault()
      setActive(moves[event.key])
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (items[active]) pick(items[active])
    } else if (event.key === 'Tab') {
      panelRef.current?.hidePopover()
    }
  }

  const optionId = (index) => `${listId}-${index}`

  return (
    <div className={cn('relative', wrapperClassName)}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        popoverTarget={panelId}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={label ? `${label}: ${current?.label ?? emptyLabel ?? placeholder}` : undefined}
        onKeyDown={(event) => {
          if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !open) {
            event.preventDefault()
            panelRef.current?.showPopover()
          }
        }}
        className={cn(
          'flex w-full cursor-pointer items-center gap-2 rounded-control border pr-3 text-left text-ink outline-none transition-colors',
          'focus-visible:border-focus focus-visible:ring-3 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-rose-ink',
          VARIANTS[variant],
          open && 'border-focus ring-3 ring-focus-ring',
          highlight && value && 'border-focus/60 bg-lavender/40',
          className,
        )}
        {...buttonProps}
      >
        <span className={cn('min-w-0 flex-1 truncate', !current && !(emptyLabel && !value) && 'text-muted')}>
          {current?.label ?? (value ? 'Selected' : (emptyLabel ?? placeholder))}
        </span>
        <ChevronDownIcon size={18} className={cn('flex-none text-muted transition-transform', open && 'rotate-180')} />
      </button>

      <div
        ref={panelRef}
        id={panelId}
        popover="auto"
        onBeforeToggle={onBeforeToggle}
        onToggle={onToggle}
        className="m-0 flex-col overflow-hidden rounded-2xl border border-line bg-surface p-0 text-ink shadow-[0_18px_48px_-12px_rgb(29_27_47_/_0.28)] [&:popover-open]:flex"
      >
        {searchable && (
          <label className="flex flex-none items-center gap-2 border-b border-line-soft px-3 py-2.5 text-muted">
            <SearchIcon size={15} />
            <span className="sr-only">{`Search ${label ?? ''}`.trim()}</span>
            <input
              ref={inputRef}
              role="combobox"
              aria-expanded={open}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={items[active] ? optionId(active) : undefined}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                // Highlight the first match (not "All…"), so Enter picks what was typed for.
                const typed = event.target.value.trim().toLowerCase()
                setActive(emptyLabel !== undefined && typed && options.some((option) => matches(option, typed)) ? 1 : 0)
              }}
              onKeyDown={onKeyDown}
              placeholder={searchPlaceholder}
              className="min-w-0 flex-1 bg-transparent text-[0.8125rem] text-ink outline-none placeholder:text-muted"
            />
          </label>
        )}
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={label}
          tabIndex={searchable ? undefined : -1}
          onKeyDown={searchable ? undefined : onKeyDown}
          aria-activedescendant={!searchable && items[active] ? optionId(active) : undefined}
          className="flex min-h-0 flex-1 flex-col overflow-y-auto p-1.5 outline-none scrollbar-thin"
        >
          {items.map((option, index) => {
            const heading = option.group && option.group !== items[index - 1]?.group ? option.group : null
            const selected = option.value === (value ?? '')
            return (
              <div key={option.value || '__empty'} className="contents">
                {heading && <p className="px-2.5 pt-2.5 pb-1 text-[0.6875rem] font-bold tracking-wide text-muted uppercase">{heading}</p>}
                <div
                  id={optionId(index)}
                  role="option"
                  aria-selected={selected}
                  data-active={index === active}
                  onPointerMove={() => index !== active && setActive(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pick(option)}
                  className={cn(
                    'flex min-h-9 flex-none cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[0.8125rem]',
                    index === active && 'bg-page',
                    selected ? 'font-semibold text-ink' : 'text-ink-2',
                    option.empty && 'font-semibold',
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {option.hint && <span className="max-w-[45%] flex-none truncate text-[0.75rem] font-normal text-muted">{option.hint}</span>}
                  <CheckIcon size={14} strokeWidth={2.6} className={cn('flex-none text-accent-ink', !selected && 'invisible')} />
                </div>
                {option.empty && items.length > 1 && <div className="mx-2 my-1 h-px flex-none bg-line-soft" aria-hidden="true" />}
              </div>
            )
          })}
          {items.length === (emptyLabel !== undefined ? 1 : 0) && (
            <p className="px-2.5 py-3 text-[0.8125rem] text-muted">{needle ? `Nothing matches “${query.trim()}”.` : 'Nothing to choose yet.'}</p>
          )}
        </div>
      </div>
    </div>
  )
}

