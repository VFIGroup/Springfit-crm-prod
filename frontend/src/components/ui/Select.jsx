import { cn } from '../../lib/cn'
import { ChevronDownIcon } from '../icons'

const VARIANTS = {
  // Matches <Input>: for forms
  field:
    'h-12.5 rounded-control border-field-line bg-field text-[0.90625rem] focus:bg-surface focus:border-focus focus:ring-3 focus:ring-focus-ring',
  // Matches the search box: for toolbars and filters
  filter:
    'h-11.5 rounded-control border-line bg-surface text-sm shadow-xs focus:border-focus focus:ring-3 focus:ring-focus-ring',
}

/** Native <select> styled like the design. Pass <option>s as children. */
export function Select({ variant = 'field', className, wrapperClassName, children, ...props }) {
  return (
    <div className={cn('relative', wrapperClassName)}>
      <select
        className={cn(
          'w-full cursor-pointer appearance-none border pr-10 pl-4 text-ink outline-none transition-colors',
          'disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-rose-ink',
          VARIANTS[variant],
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDownIcon
        size={18}
        className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-muted"
      />
    </div>
  )
}
