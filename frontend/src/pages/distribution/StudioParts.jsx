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

/** Compact KPI: label over a big number. */
export function Stat({ label, value, hint, format, className }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-0.5', className)}>
      <span className="truncate text-[0.71875rem] font-semibold tracking-wide text-muted uppercase">{label}</span>
      <AnimatedNumber value={value} format={format} className="text-[1.625rem] leading-tight font-bold tracking-tight" />
      {hint && <span className="truncate text-xs text-muted">{hint}</span>}
    </div>
  )
}
