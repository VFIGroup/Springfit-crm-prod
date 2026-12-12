import { useState } from 'react'
import { useDistributionPreview, useUpdateDistributionSettings } from '../../api/distribution'
import { AlertIcon, CheckCircleIcon, ClockIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { Input } from '../../components/ui/Input'
import { Skeleton } from '../../components/ui/Skeleton'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { plural } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { brandColor, formatShift, formatStart, istMoment, istParts, methodLabel, shiftDays } from './distributionFormat'

const FUTURE_SLACK_MS = 60_000

/**
 * Picks the moment distribution starts from (India time), with a preview of what that means.
 * Leads received before it are never routed.
 *
 * @param {'enable'|'change'} mode  enable: switches distribution on; change: only saves the date
 */
export function StartDateDialog({ mode, settings, onClose }) {
  const now = istParts()
  const [moment, setMoment] = useState(() =>
    settings.startFrom ? istParts(new Date(settings.startFrom)) : now,
  )
  const startFrom = moment.date && moment.time ? istMoment(moment.date, moment.time) : null
  const preview = useDistributionPreview(useDebouncedValue(startFrom, 350))
  const update = useUpdateDistributionSettings()
  const toast = useToast()
  const [error, setError] = useState('')
  const enabling = mode === 'enable'
  const routesNow = enabling || settings.enabled

  const quick = [
    { label: 'Now', value: now },
    { label: 'Start of today', value: { date: now.date, time: '00:00' } },
    { label: 'Yesterday', value: { date: shiftDays(now.date, -1), time: '00:00' } },
    { label: 'Last 7 days', value: { date: shiftDays(now.date, -6), time: '00:00' } },
  ]

  async function save() {
    setError('')
    if (!startFrom) return setError('Pick a date and time.')
    if (new Date(startFrom).getTime() > Date.now() + FUTURE_SLACK_MS) {
      return setError('The start can’t be in the future. Pick now or an earlier time.')
    }
    try {
      await update.mutateAsync(enabling ? { enabled: true, startFrom } : { startFrom })
      toast.success(
        enabling ? 'Auto-distribution is on' : 'Start date saved',
        `Leads received from ${formatStart(startFrom)} are routed${routesNow ? '' : ' once you switch on'}.`,
      )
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
      dismissOnBackdrop={false}
      size="lg"
      title={enabling ? 'Switch on auto-distribution' : 'Change start date'}
      description="Only leads received from this moment on are routed. Older leads stay in Unassigned for manual assignment."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={update.isPending}>
            Cancel
          </Button>
          <Button onClick={save} loading={update.isPending} disabled={!startFrom}>
            {enabling ? 'Switch on' : 'Save start date'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {error && <Alert>{error}</Alert>}

        <fieldset className="flex flex-col gap-2.5">
          <legend className="mb-2 text-[0.8125rem] font-semibold text-ink-2">Route leads received from</legend>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="date"
              aria-label="Start date"
              value={moment.date}
              max={now.date}
              onChange={(event) => setMoment((current) => ({ ...current, date: event.target.value }))}
              className="h-11 w-44"
              data-autofocus
            />
            <Input
              type="time"
              aria-label="Start time"
              value={moment.time}
              onChange={(event) => setMoment((current) => ({ ...current, time: event.target.value }))}
              className="h-11 w-36"
            />
            <span className="text-xs font-semibold text-muted">India time (IST)</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {quick.map((item) => {
              const selected = moment.date === item.value.date && moment.time === item.value.time
              return (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => setMoment(item.value)}
                  className={cn(
                    'h-8 cursor-pointer rounded-full border px-3 text-[0.78125rem] font-semibold transition-colors',
                    selected ? 'border-accent bg-accent-tint text-accent-ink' : 'border-line bg-surface text-ink-3 hover:text-ink',
                    focusRing,
                  )}
                >
                  {item.label}
                </button>
              )
            })}
          </div>
        </fieldset>

        <div className="flex flex-col gap-3 rounded-control border border-line bg-page/60 p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-[0.8125rem] font-semibold text-ink-2">
              {routesNow ? 'What happens when you save' : 'What happens when you switch on'}
            </span>
            {data && (
              <span className="text-xs text-muted">
                {plural(data.olderUntouched, 'older lead')} stay in Unassigned
              </span>
            )}
          </div>

          {preview.isError && !data ? (
            <Alert>{preview.error.message}</Alert>
          ) : !data ? (
            <div className="flex flex-col gap-2">
              {Array.from({ length: 5 }, (_, index) => (
                <Skeleton key={index} className="h-11 w-full rounded-xl" />
              ))}
            </div>
          ) : (
            <>
              <p className="text-2xl font-bold tracking-tight">
                {data.total.toLocaleString('en-IN')}{' '}
                <span className="text-base font-semibold text-muted">
                  waiting {data.total === 1 ? 'lead' : 'leads'} {routesNow ? 'will be' : 'would be'} routed
                </span>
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
                      <span className="flex items-center gap-1.5 text-[0.84375rem] font-semibold">
                        <span className="size-2 rounded-full" style={{ background: brandColor(brand.key.split(':')[0]) }} />
                        {brand.label}
                        <span className="font-normal text-muted">
                          → {brand.team ? `${brand.team.name} · ${methodLabel(brand.team.method)}` : 'no team'}
                        </span>
                      </span>
                      <span className={cn('text-xs', brand.warning ? 'text-sun-ink' : 'text-muted')}>
                        {brand.warning ??
                          `${brand.online} of ${plural(brand.people, 'person', 'people')} online · ${brand.available} can take leads`}
                      </span>
                    </div>
                    <span className="text-[0.9375rem] font-bold tabular-nums">{brand.waiting}</span>
                  </li>
                ))}
              </ul>
              {!data.withinOfficeHours && data.nextShiftAt && (
                <p className="flex items-center gap-2 text-[0.8125rem] text-sun-ink">
                  <ClockIcon size={15} />
                  It’s outside office hours: leads are routed now, and people are notified {formatShift(data.nextShiftAt)}.
                </p>
              )}
              {warnings.length > 0 && (
                <p className="text-xs text-muted">
                  Leads that can’t be placed wait in Unassigned and are retried automatically, for example once
                  you add people to the team or someone comes online.
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </Dialog>
  )
}
