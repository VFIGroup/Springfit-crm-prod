import { Pill } from '../../components/ui/Pill'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { daysBetween, endsLabel, formatDay, termLabel, todayIST, useServiceLookups } from './serviceFormat'

export function WarrantyStatePill({ state, size = 'sm' }) {
  const { warrantyState } = useServiceLookups()
  const info = warrantyState(state)
  return <Pill tone={info.tone} size={size}>{info.label}</Pill>
}

/**
 * The warranty's term as a bar from start to end, with today marked. The free-replacement part
 * (full cover) is the darker stretch at the start; after it, replacements are pro-rata.
 */
export function WarrantyTermBar({ warranty, today = todayIST() }) {
  const total = Math.max(1, daysBetween(warranty.startDay, warranty.endDay) + 1)
  const cover = Math.min(total, Math.max(0, daysBetween(warranty.startDay, warranty.fullCoverEndDay) + 1))
  const position = Math.min(100, Math.max(0, (daysBetween(warranty.startDay, today) / total) * 100))
  const counts = warranty.status === 'active'
  const proRata = warranty.fullCoverEndDay < warranty.endDay
  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative h-2.5 overflow-visible rounded-full bg-line-soft" role="img" aria-label={`Covered from ${formatDay(warranty.startDay)} to ${formatDay(warranty.endDay)}`}>
        <span className={cn('absolute inset-y-0 left-0 rounded-l-full', counts ? 'bg-accent' : 'bg-neutral-solid/50', !proRata && 'rounded-r-full')} style={{ width: `${(cover / total) * 100}%` }} />
        {proRata && <span className={cn('absolute inset-y-0 right-0 rounded-r-full', counts ? 'bg-accent/35' : 'bg-neutral-solid/25')} style={{ left: `calc(${(cover / total) * 100}% + 2px)` }} />}
        {position > 0 && position < 100 && (
          <span className="absolute -top-1 h-4.5 w-0.5 rounded-full bg-night ring-2 ring-surface" style={{ left: `calc(${position}% - 1px)` }} title="Today" />
        )}
      </div>
      <div className="flex justify-between gap-2 text-[0.75rem] text-muted tabular-nums">
        <span>{formatDay(warranty.startDay)}</span>
        {proRata && <span className="hidden sm:inline">Free replacement till {formatDay(warranty.fullCoverEndDay)}</span>}
        <span>{formatDay(warranty.endDay)}</span>
      </div>
    </div>
  )
}

/** One warranty as a compact card (customer page, lookups). */
export function WarrantyCard({ warranty, onOpen, showCustomer = false }) {
  const { brand } = useServiceLookups()
  const today = todayIST()
  return (
    <button type="button" onClick={onOpen} className={cn('flex w-full cursor-pointer flex-col gap-3 rounded-2xl border border-line bg-surface p-4 text-left transition-colors hover:border-focus hover:bg-page/60', focusRing)}>
      <span className="flex items-start justify-between gap-3">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-semibold text-ink">{warranty.productSnapshot.name}{warranty.productSnapshot.size && <span className="font-normal text-muted"> · {warranty.productSnapshot.size}</span>}</span>
          <span className="text-[0.78125rem] text-muted">
            {[brand(warranty.brand), warranty.code, warranty.serialNo && `Serial ${warranty.serialNo}`].filter(Boolean).join(' · ')}
          </span>
          {showCustomer && <span className="text-[0.8125rem] text-ink-2">{warranty.customer.name}{warranty.customer.city && <span className="text-muted"> · {warranty.customer.city}</span>}</span>}
        </span>
        <WarrantyStatePill state={warranty.state} />
      </span>
      <WarrantyTermBar warranty={warranty} today={today} />
      <span className="text-[0.78125rem] text-ink-2">
        {termLabel(warranty.productSnapshot.warrantyMonths)} warranty
        {warranty.status === 'active' && <span className="text-muted"> · {endsLabel(warranty.endDay, today)}</span>}
        {warranty.purchasedFrom && <span className="text-muted"> · from {warranty.purchasedFrom}</span>}
      </span>
    </button>
  )
}
