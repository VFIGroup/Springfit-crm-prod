import { useId, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useAuth } from '../../auth/useAuth'
import { DownloadIcon, LockIcon, ShieldIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Textarea } from '../../components/ui/Textarea'
import { P } from '../../constants/permissions'
import { api, saveFile } from '../../lib/api'
import { fieldA11y } from '../../lib/forms'
import { plural } from '../../lib/format'
import { formatCount } from './leadFormat'

/**
 * Export leads to CSV: either the selected rows or everything matching the current view and
 * filters. Asks why (the reason is stored in the audit log with the filters and row count).
 *
 * @param {object} filters     API filters of the current view (no page/limit)
 * @param {string[]} [leadIds] Export only these (the selection)
 * @param {{count, capped}} total  How many leads match the filters
 */
export function ExportLeadsDialog({ filters, leadIds, total, summary, maxRows, onClose }) {
  const id = useId()
  const toast = useToast()
  const { can } = useAuth()
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')

  const exportLeads = useMutation({
    mutationFn: (body) => api.download('/leads/export', body),
  })

  const selected = Boolean(leadIds?.length)
  const rows = selected ? leadIds.length : Math.min(total?.count ?? 0, maxRows ?? Infinity)
  const truncated = !selected && (total?.capped || (total?.count ?? 0) > maxRows)
  const fullContact = can(P.LEAD_PHONE_VIEW)

  async function submit(event) {
    event.preventDefault()
    if (reason.trim().length < 5) {
      setError('Tell us briefly why you need this export (at least 5 characters).')
      return
    }
    setError('')
    try {
      const body = { reason: reason.trim(), filters: selected ? { ...filters, leadIds } : filters }
      const { blob, filename, headers } = await exportLeads.mutateAsync(body)
      saveFile(blob, filename)
      const exported = Number(headers.get('x-export-rows') ?? rows)
      toast.success('Export ready', `${filename} · ${plural(exported, 'lead')}`)
      onClose()
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Export leads"
      size="md"
      busy={exportLeads.isPending}
      dismissOnBackdrop={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={exportLeads.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={id} loading={exportLeads.isPending} disabled={rows === 0} className="gap-2">
            {!exportLeads.isPending && <DownloadIcon size={17} />}
            Download CSV
          </Button>
        </>
      }
    >
      <form id={id} onSubmit={submit} noValidate className="flex flex-col gap-5">
        <div className="flex flex-col gap-1 rounded-control border border-line bg-page/60 px-4 py-3.5">
          <span className="text-[1.375rem] font-bold tracking-tight tabular-nums">
            {formatCount(rows)} <span className="text-[0.9375rem] font-semibold text-muted">{rows === 1 ? 'lead' : 'leads'}</span>
          </span>
          <span className="text-[0.8125rem] text-muted">{selected ? 'The leads you selected' : summary}</span>
        </div>

        {truncated && (
          <Alert tone="warning">
            Exports are limited to {formatCount(maxRows)} rows, newest first. Narrow the filters to export the rest.
          </Alert>
        )}

        <ul className="flex flex-col gap-2.5 text-[0.84375rem] text-ink-2">
          <li className="flex items-start gap-2.5">
            <LockIcon size={17} className="mt-0.5 flex-none text-muted" />
            {fullContact
              ? 'Includes full phone numbers and emails. Keep the file somewhere safe and delete it when done.'
              : 'Phone numbers and emails will be masked, as they are on screen.'}
          </li>
          <li className="flex items-start gap-2.5">
            <ShieldIcon size={17} className="mt-0.5 flex-none text-muted" />
            This export is recorded with your name, the time, the filters and your reason.
          </li>
        </ul>

        <FormField id={`${id}-reason`} label="Why do you need this export?" error={error}>
          <Textarea
            id={`${id}-reason`}
            data-autofocus
            rows={2}
            maxLength={300}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value)
              setError('')
            }}
            placeholder="e.g. Weekly follow-up list for the Noida store"
            {...fieldA11y(`${id}-reason`, error)}
          />
        </FormField>
      </form>
    </Dialog>
  )
}
