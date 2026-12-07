import { CloseIcon, DownloadIcon, UserPlusIcon } from '../../components/icons'
import { Button } from '../../components/ui/Button'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

/**
 * Floating bar for actions on the selected rows. Slides up from the bottom when something is
 * selected and stays clear of the toasts' corner.
 */
export function BulkActionBar({ count, onAssign, onExport, onClear }) {
  if (count === 0) return null
  return (
    <div className="pointer-events-none fixed inset-x-3 bottom-4 z-40 flex justify-center lg:left-64">
      <div
        role="region"
        aria-label="Actions for selected leads"
        className="pointer-events-auto flex items-center gap-2 rounded-full border border-line bg-ink py-1.5 pr-1.5 pl-5 text-white shadow-[0_18px_40px_-12px_rgb(29_27_47/0.55)] transition duration-200 ease-out starting:translate-y-4 starting:opacity-0"
      >
        <span className="pr-2 text-[0.84375rem] font-semibold whitespace-nowrap tabular-nums" aria-live="polite">
          {count} selected
        </span>
        {onAssign && (
          <Button size="sm" onClick={onAssign} className="h-9 gap-2 rounded-full bg-white text-ink shadow-none hover:bg-white/90">
            <UserPlusIcon size={16} />
            Assign
          </Button>
        )}
        {onExport && (
          <Button
            size="sm"
            variant="ghost"
            onClick={onExport}
            className="h-9 gap-2 rounded-full text-white hover:bg-white/10 hover:text-white"
          >
            <DownloadIcon size={16} />
            Export
          </Button>
        )}
        <button
          type="button"
          onClick={onClear}
          aria-label="Clear selection"
          className={cn(
            'flex size-9 cursor-pointer items-center justify-center rounded-full text-white/70 transition-colors hover:bg-white/10 hover:text-white',
            focusRing,
          )}
        >
          <CloseIcon size={17} />
        </button>
      </div>
    </div>
  )
}
