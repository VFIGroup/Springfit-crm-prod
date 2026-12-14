import { useEffect } from 'react'
import { AlertIcon, FlagIcon, MapPinIcon } from '../../components/icons'
import { Pill } from '../../components/ui/Pill'
import { cn } from '../../lib/cn'
import { STATUS_DOT, formatDistance, useVisitLookups } from './visitFormat'

/** Visit status as a soft pill. */
export function VisitStatusPill({ status, size = 'sm', className }) {
  const { status: lookup } = useVisitLookups()
  const info = lookup(status)
  return (
    <Pill tone={info.tone} size={size} className={className}>
      {info.label}
    </Pill>
  )
}

/** Marks a visit to a store that isn't one of our dealers yet (from a travel plan). */
export function NewStoreTag({ dealer, className }) {
  if (!dealer?.newStore) return null
  return (
    <Pill tone="sky" size="sm" className={cn('inline-flex flex-none items-center gap-1', className)} title="Not one of our dealers yet: a visit to pitch them">
      <FlagIcon size={11} /> New store
    </Pill>
  )
}

/** Numbered bubble in the visit's status colour (matches the map pins). */
export function StopBubble({ number, status = 'planned', size = 'md', className }) {
  return (
    <span
      className={cn(
        'flex flex-none items-center justify-center rounded-full font-bold text-white tabular-nums',
        size === 'sm' ? 'size-6 text-[0.6875rem]' : 'size-8 text-[0.8125rem]',
        STATUS_DOT[status] ?? STATUS_DOT.planned,
        status === 'in_progress' && 'ring-4 ring-sun',
        className,
      )}
    >
      {number}
    </span>
  )
}

/** Ring showing done / total, with the big number in the middle. */
export function ProgressRing({ done, total, size = 96, stroke = 9, className, tone = 'light' }) {
  const radius = (size - stroke) / 2
  const circumference = 2 * Math.PI * radius
  const share = total > 0 ? Math.min(1, done / total) : 0
  return (
    <div className={cn('relative flex flex-none items-center justify-center', className)} style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={stroke}
          className={tone === 'light' ? 'stroke-white/25' : 'stroke-line'}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - share)}
          className={cn('transition-[stroke-dashoffset] duration-700 ease-out', tone === 'light' ? 'stroke-white' : 'stroke-mint-solid')}
        />
      </svg>
      <span className="absolute flex flex-col items-center leading-none">
        <span className="text-2xl font-bold tabular-nums">
          {done}
          <span className="text-base font-semibold opacity-70">/{total}</span>
        </span>
        <span className="mt-1 text-[0.6875rem] font-semibold tracking-wide uppercase opacity-80">done</span>
      </span>
    </div>
  )
}

/** "38 m from the shop" in green, or "1.2 km from the shop" in amber when it was too far. */
export function CheckInDistance({ checkIn, className }) {
  if (!checkIn) return null
  if (checkIn.setShopLocation) {
    return (
      <span className={cn('inline-flex items-center gap-1 text-[0.8125rem] font-medium text-sky-ink', className)}>
        <MapPinIcon size={14} /> Shop location saved at this check-in
      </span>
    )
  }
  if (checkIn.distanceM === null || checkIn.distanceM === undefined) return null
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 text-[0.8125rem] font-medium',
        checkIn.far ? 'text-sun-ink' : 'text-mint-ink',
        className,
      )}
    >
      {checkIn.far ? <AlertIcon size={14} /> : <MapPinIcon size={14} />}
      {formatDistance(checkIn.distanceM)} from the shop{checkIn.far ? ' (too far)' : ''}
    </span>
  )
}

/** A big number with a small label underneath (hero stats, tiles). */
export function Stat({ label, value, hint, className }) {
  return (
    <div className={cn('flex min-w-0 flex-col', className)}>
      <span className="text-xl font-bold tabular-nums">{value}</span>
      <span className="truncate text-[0.75rem] font-medium opacity-80">{label}</span>
      {hint && <span className="truncate text-[0.6875rem] opacity-70">{hint}</span>}
    </div>
  )
}

/** Full-screen photo; click or Escape closes it. */
export function PhotoZoom({ url, onClose }) {
  useEffect(() => {
    const onKey = (event) => event.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <button
      type="button"
      onClick={onClose}
      aria-label="Close photo"
      className="fixed inset-0 z-[60] flex cursor-zoom-out items-center justify-center bg-scrim/80 p-4 backdrop-blur-sm"
    >
      <img src={url} alt="Check-in photo, full size" className="max-h-full max-w-full rounded-2xl shadow-card" />
    </button>
  )
}
