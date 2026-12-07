import { cn } from '../lib/cn'

const SIZES = {
  // Login / request-access side panel
  lg: {
    tile: 'size-11 rounded-control text-xl',
    name: 'text-[1.0625rem]',
    tagline: 'text-[0.78125rem] text-ink-3',
  },
  // Dashboard sidebar
  md: {
    tile: 'size-10 rounded-[13px] text-lg',
    name: 'text-base',
    tagline: 'text-xs text-muted',
  },
}

/**
 * The "V" logo tile with the product name.
 *
 * @param {boolean} compact  Show only the tile (collapsed sidebar); the name stays for screen readers
 */
export function BrandMark({ size = 'md', compact = false, className }) {
  const styles = SIZES[size]
  return (
    <div className={cn('flex items-center gap-3', className)}>
      <div
        className={cn(
          'flex flex-none items-center justify-center bg-accent font-extrabold text-white',
          styles.tile,
        )}
      >
        V
      </div>
      <div className={compact ? 'sr-only' : 'flex min-w-0 flex-col gap-0.5 whitespace-nowrap'}>
        <span className={cn('font-bold', styles.name)}>VFI CRM</span>
        <span className={styles.tagline}>Lead desk</span>
      </div>
    </div>
  )
}
