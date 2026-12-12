import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDownIcon, ClockIcon } from '../../components/icons'
import { Button } from '../../components/ui/Button'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { RECEIVED_RANGES, customRange, describeRange, lastRange, rangeBounds } from './leadFormat'

const inputClass =
  'h-10 w-full rounded-xl border border-field-line bg-field px-3 text-[0.8125rem] text-ink outline-none focus:border-focus focus:bg-surface focus:ring-3 focus:ring-focus-ring'

/** "2026-12-09T18:00" (local time) for datetime-local inputs. */
function toLocalInput(date) {
  if (!date) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * "Received" filter: presets, "last N hours/days", or a custom from–to range.
 * value / onChange use the short `range` string (see leadFormat.js).
 */
export function TimeRangeFilter({ value, onChange, className, subject = 'date received', small = false }) {
  const id = useId()
  const rootRef = useRef(null)
  const [open, setOpen] = useState(false)
  const [amount, setAmount] = useState('6')
  const [unit, setUnit] = useState('h')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [error, setError] = useState('')

  // Start the custom fields from the current filter each time the panel opens.
  function toggle() {
    if (!open) {
      const bounds = rangeBounds(value)
      setFrom(toLocalInput(bounds.from))
      setTo(toLocalInput(bounds.to))
      setError('')
    }
    setOpen(!open)
  }

  useEffect(() => {
    if (!open) return undefined
    const onPointer = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false)
    }
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  function apply(range) {
    onChange(range)
    setOpen(false)
  }

  function applyLast(event) {
    event.preventDefault()
    const n = Number(amount)
    const max = unit === 'd' ? 3650 : 9999
    if (!Number.isInteger(n) || n < 1 || n > max) return setError(`Enter a whole number from 1 to ${max}.`)
    apply(lastRange(n, unit))
  }

  function applyCustom(event) {
    event.preventDefault()
    if (!from && !to) return setError('Choose a start, an end, or both.')
    if (from && to && new Date(from) > new Date(to)) return setError('The start must be before the end.')
    apply(customRange(from, to))
  }

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={id}
        aria-label={`Filter by ${subject}: ${describeRange(value)}`}
        title={`Filter by ${subject}`}
        className={cn(
          small ? 'h-9' : 'h-10',
          'flex w-full cursor-pointer items-center gap-2 rounded-control border border-line bg-surface pr-3 pl-3.5 text-left text-[0.8125rem] text-ink shadow-xs transition-colors',
          focusRing,
          value && 'border-focus/60 bg-lavender/40',
        )}
      >
        <ClockIcon size={15} className="flex-none text-muted" />
        <span className="min-w-0 flex-1 truncate">{describeRange(value)}</span>
        <ChevronDownIcon size={18} className={cn('flex-none text-muted transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <div
          id={id}
          className="absolute top-full right-0 z-30 mt-2 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-4 rounded-section border border-line bg-surface p-4 shadow-[0_18px_48px_-12px_rgb(29_27_47_/_0.25)] motion-safe:animate-rise"
        >
          <div className="flex flex-col gap-2">
            <span className="text-[0.71875rem] font-bold tracking-[0.08em] text-muted uppercase">Quick</span>
            <div className="flex flex-wrap gap-1.5">
              {RECEIVED_RANGES.map((range) => (
                <button
                  key={range.key || 'any'}
                  type="button"
                  onClick={() => apply(range.key)}
                  className={cn(
                    'cursor-pointer rounded-full border px-3 py-1 text-[0.78125rem] font-semibold transition-colors',
                    focusRing,
                    value === range.key
                      ? 'border-focus bg-accent-tint text-accent-ink'
                      : 'border-line text-ink-2 hover:border-field-line hover:text-ink',
                  )}
                >
                  {range.label}
                </button>
              ))}
            </div>
          </div>

          <form onSubmit={applyLast} className="flex flex-col gap-2 border-t border-line-soft pt-4">
            <span className="text-[0.71875rem] font-bold tracking-[0.08em] text-muted uppercase">Last…</span>
            <div className="flex gap-2">
              <input
                type="number"
                min={1}
                inputMode="numeric"
                value={amount}
                onChange={(event) => {
                  setAmount(event.target.value)
                  setError('')
                }}
                aria-label="How many"
                className={cn(inputClass, 'w-20 flex-none')}
              />
              <select
                value={unit}
                onChange={(event) => setUnit(event.target.value)}
                aria-label="Hours or days"
                className={cn(inputClass, 'flex-1 cursor-pointer')}
              >
                <option value="h">hours</option>
                <option value="d">days</option>
              </select>
              <Button type="submit" size="sm" className="h-10">
                Apply
              </Button>
            </div>
          </form>

          <form onSubmit={applyCustom} className="flex flex-col gap-2 border-t border-line-soft pt-4">
            <span className="text-[0.71875rem] font-bold tracking-[0.08em] text-muted uppercase">Custom range</span>
            <label className="flex flex-col gap-1 text-[0.75rem] font-semibold text-ink-2">
              From
              <input
                type="datetime-local"
                value={from}
                onChange={(event) => {
                  setFrom(event.target.value)
                  setError('')
                }}
                className={inputClass}
              />
            </label>
            <label className="flex flex-col gap-1 text-[0.75rem] font-semibold text-ink-2">
              To
              <input
                type="datetime-local"
                value={to}
                onChange={(event) => {
                  setTo(event.target.value)
                  setError('')
                }}
                className={inputClass}
              />
            </label>
            <Button type="submit" size="sm" className="mt-1 h-10">
              Apply range
            </Button>
          </form>

          {error && (
            <p role="alert" className="-mt-2 text-[0.78125rem] font-medium text-rose-ink">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
