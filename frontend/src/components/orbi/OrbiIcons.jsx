import { useId } from 'react'
import { cn } from '../../lib/cn'

/** Icons that only Orbi uses: its mark, the mic and the speaker. Same 24px grid as components/icons.jsx. */

function Stroke({ size = 20, children, className }) {
  const length = `${size / 16}rem`
  return (
    <svg
      width={length}
      height={length}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {children}
    </svg>
  )
}

export function MicIcon(props) {
  return (
    <Stroke {...props}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
      <path d="M12 17.5V21" />
    </Stroke>
  )
}

export function SpeakerIcon({ muted, ...props }) {
  return (
    <Stroke {...props}>
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
      {muted ? (
        <path d="m16 9.5 5 5m0-5-5 5" />
      ) : (
        <>
          <path d="M15.5 9a4 4 0 0 1 0 6" />
          <path d="M18 6.5a7.5 7.5 0 0 1 0 11" />
        </>
      )}
    </Stroke>
  )
}

/** A four-point sparkle with softly curved sides, centred on (x, y), `r` from centre to tip. */
function sparkle(x, y, r) {
  const c = r * 0.13 // how far the sides bow out: small = sharp, thin tips
  return [
    `M${x} ${y - r}`,
    `Q${x + c} ${y - c} ${x + r} ${y}`,
    `Q${x + c} ${y + c} ${x} ${y + r}`,
    `Q${x - c} ${y + c} ${x - r} ${y}`,
    `Q${x - c} ${y - c} ${x} ${y - r}Z`,
  ].join('')
}

/**
 * Orbi's logo: three sparkles (one large, one medium, one tiny) in one coral → pink → violet
 * gradient. `animated` makes the small ones twinkle gently (never with reduced motion).
 */
export function OrbiSparkles({ size = 24, animated = false, className }) {
  const id = useId()
  const twinkle = animated ? 'motion-safe:animate-orbi-twinkle' : ''
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} fill="none" aria-hidden="true" className={className}>
      <defs>
        {/* Each star gets the whole blend, top-left coral to bottom-right violet. */}
        <linearGradient id={`${id}-fill`} x1="0.25" y1="0" x2="0.75" y2="1">
          <stop offset="0.2" style={{ stopColor: 'var(--color-orbi-1)' }} />
          <stop offset="0.5" style={{ stopColor: 'var(--color-orbi-2)' }} />
          <stop offset="0.8" style={{ stopColor: 'var(--color-orbi-3)' }} />
        </linearGradient>
      </defs>
      <path d={sparkle(19.5, 12.5, 11.5)} fill={`url(#${id}-fill)`} />
      <g className={twinkle} style={{ transformOrigin: '8.5px 22.5px', transformBox: 'view-box' }}>
        <path d={sparkle(8.5, 22.5, 5.6)} fill={`url(#${id}-fill)`} />
      </g>
      <g className={twinkle} style={{ transformOrigin: '4.2px 14.6px', transformBox: 'view-box', animationDelay: '1.1s' }}>
        <path d={sparkle(4.2, 14.6, 1.9)} fill={`url(#${id}-fill)`} />
      </g>
    </svg>
  )
}

/**
 * Orbi's mark: the sparkles on a frosted-glass disc (white glass on light themes, dark glass on
 * dark ones, since it is the theme's surface colour). Decorative: the name is always written next to it
 * or in the button's label.
 */
export function OrbiMark({ size = 32, animated = false, className }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative grid flex-none place-items-center overflow-hidden rounded-full border border-line/70 bg-surface/75 shadow-[0_4px_14px_-6px_rgb(124_92_255/0.45)] backdrop-blur-xl',
        className,
      )}
      style={{ width: size, height: size }}
    >
      {/* A soft colour glow inside the glass. */}
      <span className="absolute -inset-1/4 bg-[radial-gradient(circle_at_30%_25%,var(--color-orbi-1),transparent_55%),radial-gradient(circle_at_75%_80%,var(--color-orbi-3),transparent_55%)] opacity-15" />
      <OrbiSparkles size={size * 0.68} animated={animated} className="relative" />
    </span>
  )
}
