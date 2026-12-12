import { useLayoutEffect, useRef, useState } from 'react'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { formatCount } from './leadFormat'

/**
 * The named views (All, Mine, Unassigned…) as a segmented control. A highlight slides to the
 * selected view; each view shows its live count.
 *
 * views: [{ key, label, hint }]   counts: { [key]: { count, capped } }
 */
export function LeadViewTabs({ views, value, counts, onChange, label = 'Lead views', small = false }) {
  const containerRef = useRef(null)
  const [indicator, setIndicator] = useState(null)

  // Measure the selected tab and move the highlight there (also when counts change its width).
  useLayoutEffect(() => {
    const container = containerRef.current
    const active = container?.querySelector('[aria-pressed="true"]')
    if (!active) return undefined

    const measure = () => setIndicator({ left: active.offsetLeft, width: active.offsetWidth })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(active)
    return () => observer.disconnect()
  }, [value, counts, views.length])

  return (
    <div
      ref={containerRef}
      role="group"
      aria-label={label}
      className="relative flex w-fit max-w-full gap-1 overflow-x-auto rounded-control border border-line bg-page/70 p-1 scrollbar-thin"
    >
      {indicator && (
        <span
          aria-hidden="true"
          className="absolute top-1 bottom-1 rounded-[10px] bg-surface shadow-card ring-1 ring-line transition-[left,width] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none"
          style={{ left: indicator.left, width: indicator.width }}
        />
      )}
      {views.map((view) => {
        const selected = view.key === value
        const count = counts?.[view.key]
        return (
          <button
            key={view.key}
            type="button"
            aria-pressed={selected}
            title={view.hint}
            onClick={() => onChange(view.key)}
            className={cn(
              'relative z-10 flex flex-none cursor-pointer items-center gap-2 rounded-[10px] font-semibold whitespace-nowrap transition-colors',
              small ? 'h-8 px-3 text-[0.8125rem]' : 'h-10 px-3.5 text-[0.84375rem]',
              focusRing,
              selected ? 'text-ink' : 'text-ink-3 hover:text-ink',
            )}
          >
            {view.label}
            {count && (
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 text-[0.71875rem] font-bold tabular-nums transition-colors',
                  selected ? view.badgeTone ?? 'bg-accent-tint text-accent-ink' : 'bg-line-soft text-muted',
                )}
              >
                {formatCount(count.count, count.capped)}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
