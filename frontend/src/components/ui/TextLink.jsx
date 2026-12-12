import { Link } from 'react-router'
import { cn } from '../../lib/cn'

/** In-app link in the accent colour. */
export function TextLink({ className, ...props }) {
  return (
    <Link
      className={cn('font-semibold text-accent-ink transition-colors hover:text-accent-hover', className)}
      {...props}
    />
  )
}
