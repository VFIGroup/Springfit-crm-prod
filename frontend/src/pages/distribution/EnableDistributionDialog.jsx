import { useState } from 'react'
import { useDistributionPreview, useUpdateDistributionSettings } from '../../api/distribution'
import { AlertIcon, CheckCircleIcon, ClockIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { Input } from '../../components/ui/Input'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { plural } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { formatDay, formatShift, istDateValue, istMidnight, methodLabel, shiftDays } from './distributionFormat'

/**
 * Switching distribution on: pick the start date, see exactly what will happen, confirm.
 * Leads that enquired before the start date are never touched.
 */
export function EnableDistributionDialog({ currentStartFrom, onClose }) {
  const today = istDateValue()
  const [date, setDate] = useState(currentStartFrom ? istDateValue(new Date(currentStartFrom)) : today)
  const startFrom = date ? istMidnight(date) : null
  const preview = useDistributionPreview(startFrom)
  const update = useUpdateDistributionSettings()
  const toast = useToast()
  const [error, setError] = useState('')

  const quick = [
    { label: 'Today', value: today },
    { label: 'Yesterday', value: shiftDays(today, -1) },
    { label: 'Last 7 days', value: shiftDays(today, -6) },
  ]

  async function start() {
    setError('')
    try {
      await update.mutateAsync({ enabled: true, startFrom })
      toast.success('Lead distribution is on', `Sharing leads from ${formatDay(startFrom)} onward.`)
      onClose()
    } catch (err) {
      setError(err.message)
    }
  }

  const data = preview.data
  const warnings = data?.brands.filter((brand) => brand.warning && brand.waiting > 0) ?? []

  return (
    <Dialog
      open
      onClose={onClose}
      busy={update.isPending}
      size="lg"
      title="Start lead distribution"
      description="Choose where to start. Leads that enquired before this date are never touched."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={update.isPending}>
            Cancel
          </Button>
          <Button onClick={start} loading={update.isPending} disabled={!startFrom || preview.isPending}>
            Start distribution
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {error && <Alert>{error}</Alert>}

        <div className="flex flex-col gap-2">
          <label htmlFor="distribution-start" className="text-[0.8125rem] font-semibold text-ink-2">
            Distribute leads received from
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="distribution-start"
              type="date"
              value={date}
              max={today}
              onChange={(event) => setDate(event.target.value)}
              className="h-11 w-48"
              data-autofocus
            />
            {quick.map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => setDate(item.value)}
                className={cn(
                  'h-9 cursor-pointer rounded-full border px-3.5 text-[0.8125rem] font-semibold transition-colors',
                  date === item.value
                    ? 'border-accent bg-accent-tint text-accent'
                    : 'border-line bg-surface text-ink-3 hover:text-ink',
                  focusRing,
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-3 rounded-control border border-line bg-page/60 p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-[0.8125rem] font-semibold text-ink-2">What happens when you start</span>
            {data && (
              <span className="text-xs text-muted">
                {plural(data.olderUntouched, 'older lead')} before this date stay as they are
              </span>
            )}
          </div>

          {preview.isPending ? (
            <div className="flex flex-col gap-2">
              {Array.from({ length: 5 }, (_, index) => (
                <Skeleton key={index} className="h-11 w-full rounded-xl" />
              ))}
            </div>
          ) : preview.isError ? (
            <Alert>{preview.error.message}</Alert>
          ) : (
            <>
              <p className="text-2xl font-bold tracking-tight">
                {data.total} <span className="text-base font-semibold text-muted">waiting {data.total === 1 ? 'lead' : 'leads'} will be shared out</span>
              </p>
              <ul className="flex flex-col divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-surface">
                {data.brands.map((brand) => (
                  <li key={brand.key} className="flex items-center gap-3 px-3.5 py-2.5">
                    <span
                      className={cn(
                        'flex size-7 flex-none items-center justify-center rounded-lg',
                        brand.warning ? 'bg-sun text-sun-ink' : 'bg-mint text-mint-ink',
                      )}
                    >
                      {brand.warning ? <AlertIcon size={15} /> : <CheckCircleIcon size={15} />}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="text-[0.84375rem] font-semibold">
                        {brand.label}
                        <span className="font-normal text-muted">
                          {' '}
                          → {brand.team ? `${brand.team.name} · ${methodLabel(brand.team.method)}` : 'no team'}
                        </span>
                      </span>
                      <span className={cn('text-xs', brand.warning ? 'text-sun-ink' : 'text-muted')}>
                        {brand.warning ?? `${plural(brand.available, 'person', 'people')} available`}
                      </span>
                    </div>
                    <span className="text-[0.9375rem] font-bold tabular-nums">{brand.waiting}</span>
                  </li>
                ))}
              </ul>
              {!data.withinOfficeHours && data.nextShiftAt && (
                <p className="flex items-center gap-2 text-[0.8125rem] text-sun-ink">
                  <ClockIcon size={15} />
                  It’s outside office hours: sharing starts {formatShift(data.nextShiftAt)}.
                </p>
              )}
              {warnings.length > 0 && (
                <p className="text-xs text-muted">
                  Leads that can’t be placed wait in the queue and are retried automatically, for example once
                  you add people to the team.
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </Dialog>
  )
}
