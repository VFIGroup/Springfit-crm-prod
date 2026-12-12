import { ChevronRightIcon } from '../../components/icons'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

/**
 * "3 new leads arrived · Show" pill that slides in above the table when the live poll finds
 * leads matching the current view. Clicking it loads them at the top, where they glow briefly.
 */
export function NewLeadsBanner({ count, capped, onShow }) {
  if (!count) return null
  const label = `${count}${capped ? '+' : ''} new ${count === 1 ? 'lead' : 'leads'} arrived`

  return (
    <div className="flex justify-center px-5">
      <button
        type="button"
        onClick={onShow}
        aria-live="polite"
        className={cn(
          'group inline-flex h-9 cursor-pointer items-center gap-2.5 rounded-full bg-accent pr-3 pl-3.5 text-[0.8125rem] font-semibold text-white shadow-accent transition hover:bg-accent-hover',
          'motion-safe:animate-rise',
          focusRing,
        )}
      >
        <span className="relative flex size-2">
          <span className="absolute inset-0 rounded-full bg-white motion-safe:animate-ping-soft" /> {/* theme-ok: on the accent pill */}
          <span className="relative size-2 rounded-full bg-white" /> {/* theme-ok */}
        </span>
        {label}
        <span className="flex items-center gap-0.5 text-white/85 group-hover:text-white">
          Show
          <ChevronRightIcon size={15} className="transition-transform group-hover:translate-x-0.5" />
        </span>
      </button>
    </div>
  )
}
