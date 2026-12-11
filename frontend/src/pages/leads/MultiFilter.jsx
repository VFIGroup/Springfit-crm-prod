import { useEffect, useId, useRef, useState } from 'react'
import { CheckIcon, ChevronDownIcon } from '../../components/icons'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

/** "meta,google" ⇄ ['meta', 'google'] (the URL keeps the comma form). */
export const splitList = (value) => (value ? value.split(',').filter(Boolean) : [])

/** What a filter's button and chip say: "Meta", "Meta, Google" or "Meta +2". */
export function describePicked(picked, labelFor) {
  if (picked.length === 0) return ''
  if (picked.length <= 2) return picked.map(labelFor).join(', ')
  return `${labelFor(picked[0])} +${picked.length - 1}`
}

/**
 * A filter dropdown where several options can be ticked. Changes apply as they're ticked.
 *
 * @param {string} value       Comma list of picked option values ('' = all)
 * @param {(value: string) => void} onChange
 * @param {{ value, label, color? }[]} options
 * @param {string} allLabel    Shown when nothing is picked ("All sources")
 */
export function MultiFilter({ label, value, onChange, options, allLabel, className }) {
  const id = useId()
  const rootRef = useRef(null)
  const [open, setOpen] = useState(false)
  const picked = splitList(value)
  const labelFor = (key) => options.find((option) => option.value === key)?.label ?? key

  useEffect(() => {
    if (!open) return undefined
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

  function toggle(key) {
    const next = picked.includes(key) ? picked.filter((item) => item !== key) : [...picked, key]
    // Keep the options' order, so the URL and the chip read the same way every time.
    onChange(options.filter((option) => next.includes(option.value)).map((option) => option.value).join(','))
  }

  const row = cn(
    'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[0.8125rem] transition-colors hover:bg-page',
    focusRing,
  )
  const box = (checked) =>
    cn(
      'flex size-4.5 flex-none items-center justify-center rounded-[5px] border transition-colors',
      checked ? 'border-accent bg-accent text-white' : 'border-field-line bg-surface',
    )

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={id}
        aria-label={`${label}: ${picked.length ? describePicked(picked, labelFor) : allLabel}`}
        title={label}
        className={cn(
          'flex h-10 w-full cursor-pointer items-center gap-2 rounded-control border border-line bg-surface pr-3 pl-3.5 text-left text-[0.8125rem] text-ink shadow-xs transition-colors',
          focusRing,
          picked.length > 0 && 'border-focus/60 bg-lavender/40',
        )}
      >
        <span className="min-w-0 flex-1 truncate">{picked.length ? describePicked(picked, labelFor) : allLabel}</span>
        {picked.length > 1 && (
          <span className="flex-none rounded-full bg-accent px-1.5 text-[0.6875rem] font-bold text-white tabular-nums">
            {picked.length}
          </span>
        )}
        <ChevronDownIcon size={18} className={cn('flex-none text-muted transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <div
          id={id}
          role="group"
          aria-label={label}
          className="absolute top-full left-0 z-30 mt-2 flex max-h-80 w-full min-w-56 flex-col overflow-y-auto rounded-2xl border border-line bg-surface p-1.5 shadow-[0_18px_48px_-12px_rgb(29_27_47_/_0.25)] scrollbar-thin motion-safe:animate-rise"
        >
          <button type="button" onClick={() => onChange('')} className={cn(row, 'font-semibold')}>
            <span className={box(picked.length === 0)}>{picked.length === 0 && <CheckIcon size={12} strokeWidth={3} />}</span>
            {allLabel}
          </button>
          <div className="mx-2 my-1 h-px bg-line-soft" aria-hidden="true" />
          {options.map((option) => {
            const checked = picked.includes(option.value)
            return (
              <button
                key={option.value}
                type="button"
                role="checkbox"
                aria-checked={checked}
                onClick={() => toggle(option.value)}
                className={cn(row, checked ? 'font-semibold text-ink' : 'text-ink-2')}
              >
                <span className={box(checked)}>{checked && <CheckIcon size={12} strokeWidth={3} />}</span>
                {option.color && (
                  <span className="size-2 flex-none rounded-full" style={{ background: option.color }} aria-hidden="true" />
                )}
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
