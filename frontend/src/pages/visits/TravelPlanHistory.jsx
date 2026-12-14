import { useState } from 'react'
import { useTravelPlans, useWithdrawTravelPlan } from '../../api/visits'
import { useToast } from '../../components/toast/useToast'
import { AlertIcon, InboxIcon } from '../../components/icons'
import { Button } from '../../components/ui/Button'
import { ButtonLink } from '../../components/ui/ButtonLink'
import { Card, CardHeader } from '../../components/ui/Card'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { shortDay } from './visitFormat'

const when = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const range = (from, to) => (!from ? '—' : from === to ? shortDay(from) : `${shortDay(from)} – ${shortDay(to)}`)

/** Uploaded travel plans, newest first, with how their visits are going and a way to withdraw one. */
export function TravelPlanHistory() {
  const uploads = useTravelPlans()
  const withdraw = useWithdrawTravelPlan()
  const toast = useToast()
  const [confirming, setConfirming] = useState(null)

  const confirm = async () => {
    try {
      const updated = await withdraw.mutateAsync(confirming.id)
      toast.success('Travel plan withdrawn', `${updated.withdrawnVisits} planned visit${updated.withdrawnVisits === 1 ? '' : 's'} cancelled`)
      setConfirming(null)
    } catch {
      // Shown in the dialog.
    }
  }

  return (
    <Card className="gap-4">
      <CardHeader title="Recent uploads" subtitle="Withdrawing an upload cancels its visits that are still planned. Done and missed visits, and shops it added, stay." />
      {uploads.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load uploads" description={uploads.error.message} />
      ) : !uploads.data ? (
        <Skeleton className="h-32 rounded-xl" />
      ) : uploads.data.length === 0 ? (
        <EmptyState icon={InboxIcon} title="No travel plans uploaded yet" description="Plans you schedule from here are listed with their progress." className="py-8" />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full min-w-[48rem] text-left text-sm">
            <thead className="bg-page/60 text-[0.75rem] font-semibold text-muted">
              <tr>
                <th className="px-4 py-2.5">Executive</th>
                <th className="px-3 py-2.5">Days</th>
                <th className="px-3 py-2.5">Visits</th>
                <th className="px-3 py-2.5">File</th>
                <th className="px-3 py-2.5">Uploaded</th>
                <th className="px-4 py-2.5 text-right">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {uploads.data.map((upload) => {
                const active = upload.status === 'active'
                const { completed, missed, planned, in_progress: atShop } = upload.visits
                return (
                  <tr key={upload.id} className="border-t border-line align-top">
                    <td className="px-4 py-3 font-semibold">{upload.person?.name}</td>
                    <td className="px-3 py-3 whitespace-nowrap">{range(upload.from, upload.to)}</td>
                    <td className="px-3 py-3">
                      <div className="font-semibold tabular-nums">
                        {completed}/{upload.visitCount} done
                      </div>
                      <div className="text-[0.75rem] text-muted">
                        {[planned && `${planned} planned`, atShop && `${atShop} at the shop`, missed && `${missed} missed`, upload.newStoreCount && `${upload.newStoreCount} new store${upload.newStoreCount === 1 ? '' : 's'}`]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </div>
                    </td>
                    <td className="max-w-56 px-3 py-3">
                      <div className="truncate">{upload.fileName || '—'}</div>
                      {upload.sheet && <div className="truncate text-[0.75rem] text-muted">Sheet “{upload.sheet}”</div>}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <div>{when.format(new Date(upload.createdAt))}</div>
                      <div className="text-[0.75rem] text-muted">{upload.createdBy?.name}</div>
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {active ? (
                        <div className="flex justify-end gap-1.5">
                          {upload.from && (
                            <ButtonLink to={`/visits?view=week&day=${upload.from}&person=${upload.person?.id}`} variant="ghost" size="sm">
                              See visits
                            </ButtonLink>
                          )}
                          <Button variant="secondary" size="sm" onClick={() => setConfirming(upload)}>
                            Withdraw
                          </Button>
                        </div>
                      ) : (
                        <Pill tone="neutral" title={upload.withdrawnBy ? `By ${upload.withdrawnBy.name}` : undefined}>
                          Withdrawn · {upload.withdrawnVisits} cancelled
                        </Pill>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {confirming && (
        <ConfirmDialog
          open
          onClose={() => setConfirming(null)}
          onConfirm={confirm}
          busy={withdraw.isPending}
          error={withdraw.error?.message}
          tone="danger"
          title={`Withdraw ${confirming.person?.name}’s travel plan?`}
          confirmLabel="Withdraw plan"
        >
          The {confirming.visits.planned} visit{confirming.visits.planned === 1 ? '' : 's'} still planned from today on are cancelled, and{' '}
          {confirming.person?.name} gets a notification. Done and missed visits, and shops the plan added, stay.
        </ConfirmDialog>
      )}
    </Card>
  )
}
