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

/**
 * Orbi's mark: a small planet with a ring and a spark, in the theme's accent colour. Decorative:
 * the name is always written next to it or in the button's label.
 */
export function OrbiMark({ size = 32, className }) {
  const gradient = useId()
  return (
    <span
      aria-hidden="true"
      className={cn('grid flex-none place-items-center rounded-full bg-accent text-white shadow-accent', className)} // theme-ok: on the accent fill
      style={{ width: size, height: size }}
    >
      <svg viewBox="0 0 32 32" width={size * 0.72} height={size * 0.72} fill="none">
        <defs>
          <radialGradient id={gradient} cx="38%" cy="32%" r="70%">
            <stop offset="0%" stopColor="currentColor" stopOpacity="1" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0.55" />
          </radialGradient>
        </defs>
        <circle cx="15" cy="17" r="7.2" fill={`url(#${gradient})`} />
        <ellipse cx="15" cy="17" rx="13" ry="4.2" transform="rotate(-18 15 17)" stroke="currentColor" strokeWidth="1.6" strokeOpacity="0.85" />
        <path d="M25.5 3.5l.9 2.4 2.4.9-2.4.9-.9 2.4-.9-2.4-2.4-.9 2.4-.9z" fill="currentColor" />
      </svg>
    </span>
  )
}
