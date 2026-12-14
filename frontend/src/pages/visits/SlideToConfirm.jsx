import { useRef, useState } from 'react'
import { ChevronRightIcon } from '../../components/icons'
import { Spinner } from '../../components/ui/Spinner'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

const TONES = {
  accent: { track: 'bg-accent-tint text-accent-ink', knob: 'bg-accent text-white', fill: 'bg-accent/20' },
  mint: { track: 'bg-mint text-mint-ink', knob: 'bg-mint-solid text-white', fill: 'bg-mint-solid/20' },
  sun: { track: 'bg-sun text-sun-ink', knob: 'bg-sun-solid text-white', fill: 'bg-sun-solid/20' },
}

const KNOB = 52

/**
 * "Slide to check in": drag the knob to the end to confirm, so a pocket tap can't do it.
 * Keyboard and screen-reader users press it like a button (Enter or Space).
 */
export function SlideToConfirm({ label, onConfirm, busy = false, disabled = false, tone = 'accent', icon: Icon }) {
  const trackRef = useRef(null)
  const start = useRef(null)
  const [drag, setDrag] = useState({ offset: 0, max: 1, active: false })
  const colours = TONES[tone] ?? TONES.accent

  const onPointerDown = (event) => {
    if (busy || disabled) return
    const max = Math.max(1, (trackRef.current?.clientWidth ?? 0) - KNOB - 8)
    start.current = event.clientX - drag.offset
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag((current) => ({ ...current, max, active: true }))
  }
  const onPointerMove = (event) => {
    if (start.current === null) return
    const x = event.clientX - start.current
    setDrag((current) => ({ ...current, offset: Math.min(Math.max(0, x), current.max) }))
  }
  const onPointerUp = () => {
    if (start.current === null) return
    start.current = null
    if (drag.offset >= drag.max * 0.85) {
      setDrag((current) => ({ ...current, offset: current.max, active: false }))
      Promise.resolve(onConfirm()).finally(() => setDrag((current) => ({ ...current, offset: 0 })))
    } else {
      setDrag((current) => ({ ...current, offset: 0, active: false }))
    }
  }

  const progress = drag.offset / drag.max

  return (
    <div
      ref={trackRef}
      className={cn(
        'relative flex h-15 w-full touch-none items-center overflow-hidden rounded-full p-1 select-none',
        colours.track,
        (disabled || busy) && 'opacity-60',
      )}
    >
      <span
        className={cn('absolute inset-y-0 left-0 rounded-full', colours.fill)}
        style={{ width: drag.offset + KNOB + 4 }}
        aria-hidden="true"
      />
      <span
        className="pointer-events-none absolute inset-0 flex items-center justify-center pl-12 text-[0.9375rem] font-bold"
        style={{ opacity: Math.max(0, 1 - progress * 1.4) }}
        aria-hidden="true"
      >
        {label}
      </span>
      <button
        type="button"
        aria-label={label}
        disabled={disabled || busy}
        onClick={(event) => {
          // Clicks from the keyboard (detail 0) confirm straight away; pointer users slide.
          if (event.detail === 0) onConfirm()
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className={cn(
          'relative z-10 flex size-13 flex-none cursor-grab items-center justify-center rounded-full shadow-card active:cursor-grabbing',
          colours.knob,
          !drag.active && 'transition-transform duration-200',
          focusRing,
        )}
        style={{ transform: `translateX(${drag.offset}px)` }}
      >
        {busy ? <Spinner size={20} /> : Icon ? <Icon size={22} /> : <ChevronRightIcon size={22} />}
      </button>
    </div>
  )
}
