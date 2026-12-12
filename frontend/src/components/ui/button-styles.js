import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

const VARIANTS = {
  primary: 'bg-accent text-white shadow-accent hover:bg-accent-hover',
  secondary: 'border border-field-line bg-surface text-ink hover:bg-page',
  soft: 'bg-accent-tint text-accent-ink',
  danger: 'bg-rose-solid text-white hover:bg-rose-solid/90',
  ghost: 'text-ink-2 hover:bg-page hover:text-ink',
}

const SIZES = {
  sm: 'h-9 px-3.5 text-[0.8125rem] rounded-xl',
  md: 'h-11 px-5 text-sm',
  lg: 'h-13 px-6 text-[0.9375rem]',
}

/** Classes for anything that should look like a button (<button>, <Link>…). */
export function buttonStyles({ variant = 'primary', size = 'md', className } = {}) {
  return cn(
    'inline-flex cursor-pointer items-center justify-center gap-2.5 rounded-control font-semibold transition-colors',
    focusRing,
    'disabled:cursor-not-allowed disabled:opacity-60',
    VARIANTS[variant],
    SIZES[size],
    className,
  )
}
