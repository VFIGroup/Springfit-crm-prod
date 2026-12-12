import { cn } from '../lib/cn'

/** VFI Group navy (#2B3A8C, from the company logo); a pale periwinkle in dark themes (--color-logo). */
export const VFI_NAVY = 'var(--color-logo)'

// Eight chevrons around the centre, each pointing inwards. Each arm leaves the tip at 22.5° to the
// chevron's axis, so it runs parallel to the facing arm of the next chevron, as in the logo.
const APEX = 18 // distance of each chevron's tip from the centre
const ARM = 25 // length of each arm

// Unit vector for a compass bearing (0° = up, clockwise).
function direction(degrees) {
  const radians = ((degrees - 90) * Math.PI) / 180
  return [Math.cos(radians), Math.sin(radians)]
}

const fmt = (x, y) => `${x.toFixed(2)} ${y.toFixed(2)}`

const CHEVRONS = Array.from({ length: 8 }, (_, index) => {
  const axis = index * 45 + 22.5
  const [ax, ay] = direction(axis)
  const tip = [50 + APEX * ax, 50 + APEX * ay]
  const [lx, ly] = direction(axis - 22.5)
  const [rx, ry] = direction(axis + 22.5)
  return `M${fmt(tip[0] + ARM * lx, tip[1] + ARM * ly)} L${fmt(...tip)} L${fmt(tip[0] + ARM * rx, tip[1] + ARM * ry)}`
})

/** The VFI Group starburst on its own. */
export function VfiMark({ className }) {
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" className={className}>
      <g fill="none" stroke="currentColor" strokeWidth="7.5" strokeLinecap="round" strokeLinejoin="round">
        {CHEVRONS.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
    </svg>
  )
}

/** Full VFI Group logo: starburst, "VFI" and "GROUP". */
export function VfiLogo({ className }) {
  return (
    <div
      role="img"
      aria-label="VFI Group"
      className={cn('flex items-center gap-2.5', className)}
      style={{ color: VFI_NAVY }}
    >
      <VfiMark className="h-full w-auto flex-none" />
      <div aria-hidden="true" className="flex h-full flex-col justify-center leading-none">
        <span className="text-[1.9em] font-extrabold tracking-[-0.02em]">VFI</span>
        <span className="mt-[0.15em] pl-[0.1em] text-[0.62em] font-semibold tracking-[0.42em]">GROUP</span>
      </div>
    </div>
  )
}
