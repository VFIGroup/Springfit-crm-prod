import { useEffect, useRef, useState } from 'react'
import { cn } from '../../lib/cn'
import { STATUS_INFO } from './distributionFormat'

/** A number that counts smoothly to its new value (instantly with reduced motion). */
export function AnimatedNumber({ value, format = (n) => n.toLocaleString('en-IN'), className }) {
  const [shown, setShown] = useState(value)
  const from = useRef(value)
  useEffect(() => {
    if (typeof value !== 'number') return undefined
    const start = from.current
    from.current = value
    if (typeof start !== 'number' || start === value || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(value)
      return undefined
    }
    const began = performance.now()
    let frame
    const tick = (now) => {
      const progress = Math.min(1, (now - began) / 700)
      const eased = 1 - (1 - progress) ** 3
      setShown(Math.round(start + (value - start) * eased))
      if (progress < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value])
  return <span className={cn('tabular-nums', className)}>{typeof value === 'number' ? format(shown) : value}</span>
}

/** Glowing status dot: pulses while live. */
export function StatusOrb({ status, size = 'md' }) {
  const info = STATUS_INFO[status] ?? STATUS_INFO.off
  const box = size === 'lg' ? 'size-3.5' : 'size-2.5'
  return (
    <span className={cn('relative flex flex-none', box)} aria-hidden="true">
      {status === 'live' && (
        <span className={cn('absolute inset-0 rounded-full opacity-60 motion-safe:animate-ping', info.dot)} />
      )}
      <span className={cn('relative rounded-full', box, info.dot)} />
    </span>
  )
}

const KPI_TONES = {
  plain: { box: 'border-line bg-surface', label: 'text-muted', hint: 'text-muted' },
  accent: { box: 'border-transparent bg-accent text-white shadow-accent', label: 'text-white/75', hint: 'text-white/75' },
  peach: { box: 'border-peach-ink/10 bg-peach text-peach-ink', label: 'text-peach-ink/80', hint: 'text-peach-ink/80' },
}

/** KPI tile: label, a big number that counts to new values, and a hint. `compact`: a shorter tile. */
export function Kpi({ label, value, hint, format, tone = 'plain', compact = false }) {
  const look = KPI_TONES[tone] ?? KPI_TONES.plain
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col rounded-card border shadow-card',
        compact ? 'gap-0.5 px-4 py-2.5' : 'gap-1 px-4.5 py-4',
        look.box,
      )}
    >
      <span className={cn('truncate text-[0.75rem] font-semibold', look.label)}>{label}</span>
      <AnimatedNumber
        value={value}
        format={format}
        className={cn('leading-tight font-bold tracking-tight', compact ? 'text-[1.375rem]' : 'text-[1.75rem]')}
      />
      {hint && <span className={cn('truncate text-xs', look.hint)}>{hint}</span>}
    </div>
  )
}
