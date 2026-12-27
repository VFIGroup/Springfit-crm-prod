import { useState } from 'react'
import { useCampaignSettings, useUpdateCampaignSettings } from '../../../api/campaigns'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Dialog } from '../../../components/ui/Dialog'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Switch } from '../../../components/ui/Switch'
import { formatDateTime, formatRate, RATE_SOURCE_LABELS } from './campaignFormat'

const CATEGORIES = [
  { key: 'MARKETING', label: 'Marketing' },
  { key: 'UTILITY', label: 'Utility' },
  { key: 'AUTHENTICATION', label: 'Authentication' },
]
const LIMITS = [
  { key: 'batchSize', label: 'Messages per batch', min: 1, max: 500, step: 1, hint: 'Pause, cancel and checks act between batches.' },
  { key: 'messagesPerSecond', label: 'Messages per second (per number)', min: 0.1, max: 1000, step: 0.1, hint: 'Start low; WhatsApp raises a number’s limits with good quality.' },
  { key: 'maxAttempts', label: 'Tries for a temporary refusal', min: 1, max: 10, step: 1, hint: 'Only for refusals WhatsApp marks as temporary. A timeout is never resent.' },
  { key: 'failureStreakLimit', label: 'Failures in a row that pause a campaign', min: 5, max: 10000, step: 1 },
  { key: 'maxRecipients', label: 'Largest campaign (recipients)', min: 1, max: 200000, step: 1 },
]

/** Which rate counts now, and that it isn't Meta's when it isn't. */
function rateHint(settings, key) {
  const { source, card, differs } = settings.pricing.rates[key]
  if (source === null) return 'No rate: costs show as unknown'
  if (source === 'meta_rate_card') return `${RATE_SOURCE_LABELS[source]} from ${settings.pricing.cardFrom}`
  const set = source === 'manual' && settings.rates[key].updatedAt ? `Set ${formatDateTime(settings.rates[key].updatedAt)}` : RATE_SOURCE_LABELS[source]
  return differs ? `${set}. Meta’s card says ${formatRate(card)}` : set
}

function SettingsForm({ settings, update, onClose }) {
  const toast = useToast()
  const [rates, setRates] = useState(() =>
    Object.fromEntries(CATEGORIES.map(({ key }) => [key, { inr: settings.rates[key].inr ?? '', note: settings.rates[key].note ?? '' }])),
  )
  const [limits, setLimits] = useState(() => Object.fromEntries(LIMITS.map(({ key }) => [key, settings[key]])))
  const [separateApprover, setSeparateApprover] = useState(settings.separateApprover)

  const save = async (event) => {
    event.preventDefault()
    try {
      await update.mutateAsync({
        rates: Object.fromEntries(
          CATEGORIES.map(({ key }) => [key, { inr: rates[key].inr === '' ? null : Number(rates[key].inr), note: rates[key].note || null }]),
        ),
        ...Object.fromEntries(LIMITS.map(({ key }) => [key, Number(limits[key])])),
        separateApprover,
      })
      toast.success('Campaign settings saved')
      onClose()
    } catch {
      // shown below
    }
  }

  return (
    <form id="campaign-settings" onSubmit={save} className="flex flex-col gap-6">
      <section className="flex flex-col gap-3">
        <div>
          <h3 className="text-[0.9375rem] font-bold">Rates per message (₹, before GST)</h3>
          <p className="text-[0.8125rem] text-muted">
            Leave empty to use Meta’s published rate card. Enter a rate only if yours is different: it is used for
            Indian numbers, from now on. Numbers in other countries always use Meta’s card.
          </p>
        </div>
        {settings.pricing.needsCheck && (
          <Alert tone="warning">Meta may have changed its rates since {settings.pricing.checkedUntil}. Compare them with Meta’s rate card.</Alert>
        )}
        {CATEGORIES.map(({ key, label }) => (
          <div key={key} className="grid gap-3 sm:grid-cols-[10rem_1fr]">
            <FormField id={`rate-${key}`} label={label} hint={rateHint(settings, key)}>
              <Input id={`rate-${key}`} type="number" inputMode="decimal" min={0.0001} max={100} step="0.0001" placeholder={settings.pricing.rates[key].card === null ? 'Not set' : String(settings.pricing.rates[key].card)} value={rates[key].inr} onChange={(e) => setRates((r) => ({ ...r, [key]: { ...r[key], inr: e.target.value } }))} />
            </FormField>
            <FormField id={`rate-note-${key}`} label="Source or note">
              <Input id={`rate-note-${key}`} maxLength={200} placeholder="e.g. Meta rate card, checked 26 Dec" value={rates[key].note} onChange={(e) => setRates((r) => ({ ...r, [key]: { ...r[key], note: e.target.value } }))} />
            </FormField>
          </div>
        ))}
      </section>
      <section className="flex flex-col gap-3">
        <h3 className="text-[0.9375rem] font-bold">Sending limits</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {LIMITS.map((limit) => (
            <FormField key={limit.key} id={`limit-${limit.key}`} label={limit.label} hint={limit.hint}>
              <Input id={`limit-${limit.key}`} type="number" required min={limit.min} max={limit.max} step={limit.step} value={limits[limit.key]} onChange={(e) => setLimits((l) => ({ ...l, [limit.key]: e.target.value }))} />
            </FormField>
          ))}
        </div>
      </section>
      <section className="flex items-start justify-between gap-4 rounded-control border border-line px-4 py-3">
        <div>
          <h3 className="text-[0.9375rem] font-bold">Someone else approves</h3>
          <p className="text-[0.8125rem] text-muted">The person who built or last changed a campaign can’t approve it.</p>
        </div>
        <Switch checked={separateApprover} onChange={setSeparateApprover} label="Someone else approves" />
      </section>
      {update.isError && <Alert>{update.error.message}</Alert>}
    </form>
  )
}

export function CampaignSettingsDialog({ open, onClose }) {
  const settings = useCampaignSettings({ enabled: open })
  const update = useUpdateCampaignSettings()
  const busy = update.isPending
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Campaign rates and limits"
      description="Used for cost estimates, budgets and how fast campaigns send. Changes are recorded in Activity logs."
      size="lg"
      dismissOnBackdrop={false}
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" form="campaign-settings" disabled={!settings.data} loading={busy}>Save</Button>
        </>
      }
    >
      {settings.isError ? (
        <Alert>{settings.error.message}</Alert>
      ) : settings.data ? (
        <SettingsForm settings={settings.data} update={update} onClose={onClose} />
      ) : (
        <Skeleton className="h-64 rounded-control" />
      )}
    </Dialog>
  )
}
