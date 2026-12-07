import { cn } from '../lib/cn'
import { SearchIcon } from './icons'

/**
 * Search box used in page headers and toolbars. Extra props (including `ref`) go to the <input>.
 * `endAdornment` is shown at the right end, e.g. a keyboard-shortcut hint.
 */
export function SearchField({ label, className, endAdornment, ...props }) {
  return (
    <label
      className={cn(
        'flex h-11.5 max-w-90 grow basis-55 items-center gap-2.5 rounded-control border border-line bg-surface px-4 text-muted shadow-xs transition-colors',
        'focus-within:border-focus focus-within:ring-3 focus-within:ring-focus-ring',
        className,
      )}
    >
      <SearchIcon size={18} />
      <span className="sr-only">{label}</span>
      <input
        type="search"
        className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-muted"
        {...props}
      />
      {endAdornment}
    </label>
  )
}
