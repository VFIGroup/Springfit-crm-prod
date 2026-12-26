import { useState } from 'react'
import { useDecideCampaign, useLaunchCampaign, useResumeCampaign } from '../../../api/campaigns'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Checkbox } from '../../../components/ui/Checkbox'
import { Dialog } from '../../../components/ui/Dialog'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Textarea } from '../../../components/ui/Textarea'
import { fieldA11y } from '../../../lib/forms'
import { formatCount, formatDateTime, formatInr, kolkataLocal, PURPOSE_LABELS } from './campaignFormat'

/** Approve or ask for changes, with an optional note for the builder. */
export function ApprovalDialog({ campaign, decision, onClose }) {
  const toast = useToast()
  const decide = useDecideCampaign()
  const [note, setNote] = useState('')
  const approve = decision === 'approve'
  const submit = async () => {
    try {
      await decide.mutateAsync({ id: campaign.id, decision, note: note.trim() || undefined })
      toast.success(approve ? 'Campaign approved' : 'Sent back for changes')
      onClose()
    } catch {
      // shown below
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      busy={decide.isPending}
      title={approve ? `Approve “${campaign.name}”?` : 'Ask for changes?'}
      description={
        approve
          ? `${formatCount(campaign.audience.recipients)} ${campaign.brandLabel} customers, template ${campaign.template?.name}. Someone with launch rights sends it after this.`
          : 'The campaign goes back to its builder as a draft. Say what to change.'
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={decide.isPending}>Cancel</Button>
          <Button variant={approve ? 'primary' : 'danger'} onClick={submit} loading={decide.isPending} disabled={!approve && !note.trim()}>
            {approve ? 'Approve' : 'Ask for changes'}
          </Button>
        </>
      }
    >
      <FormField id="approval-note" label={approve ? 'Note (optional)' : 'What to change'}>
        <Textarea id="approval-note" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} data-autofocus />
      </FormField>
      {decide.isError && <Alert className="mt-3">{decide.error.message}</Alert>}
    </Dialog>
  )
}

/**
 * The last step: the final count, cost and time, and an explicit "yes". The server checks the
 * count again (expectedRecipients), so nobody launches a list that changed under them.
 */
export function LaunchDialog({ campaign, meta, onClose }) {
  const toast = useToast()
  const launch = useLaunchCampaign()
  const cost = campaign.cost
  const recipients = campaign.audience.recipients
  // Times are worked out once, when the dialog opens.
  const [opened] = useState(() => {
    const now = Date.now()
    const keep = campaign.schedule?.mode === 'later' && campaign.schedule.at && new Date(campaign.schedule.at).getTime() > now + 60_000
    return {
      later: Boolean(keep),
      at: kolkataLocal(new Date(keep ? campaign.schedule.at : now + 60 * 60_000)),
      min: kolkataLocal(new Date(now + 2 * 60_000)),
    }
  })
  const [later, setLater] = useState(opened.later)
  const [at, setAt] = useState(opened.at)
  const [budget, setBudget] = useState(cost?.budgetCap ?? '')
  const [sure, setSure] = useState(false)
  const [unknownOk, setUnknownOk] = useState(false)
  const dry = meta.mode === 'dry_run'
  const budgetNumber = budget === '' ? null : Number(budget)
  const budgetInvalid = budgetNumber !== null && (!Number.isFinite(budgetNumber) || budgetNumber <= 0)
  const overBudget = cost?.available && budgetNumber && cost.estimate > budgetNumber
  const ready = sure && (cost?.available || unknownOk) && !budgetInvalid && (!later || at)

  const submit = async () => {
    try {
      await launch.mutateAsync({
        id: campaign.id,
        confirm: true,
        expectedRecipients: recipients,
        schedule: later ? { mode: 'later', at, timezone: 'Asia/Kolkata' } : { mode: 'now', timezone: 'Asia/Kolkata' },
        budgetCap: cost?.available ? budgetNumber : null,
        ...(!cost?.available && { acknowledgeUnknownCost: true }),
      })
      toast.success(later ? 'Campaign scheduled' : dry ? 'Dry run started' : 'Campaign started')
      onClose()
    } catch {
      // shown below
    }
  }

  const verb = later ? 'Schedule' : dry ? 'Start dry run' : 'Send now'
  return (
    <Dialog
      open
      onClose={onClose}
      busy={launch.isPending}
      size="lg"
      dismissOnBackdrop={false}
      title={`Launch “${campaign.name}”`}
      description={`${PURPOSE_LABELS[campaign.purpose]} campaign from ${campaign.brandLabel}’s own WhatsApp number${campaign.sending?.phoneNumberId ? ` (${campaign.sending.phoneNumberId})` : ''}.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={launch.isPending}>Cancel</Button>
          <Button onClick={submit} loading={launch.isPending} disabled={!ready}>
            {verb} · {formatCount(recipients)} {recipients === 1 ? 'person' : 'people'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {dry && <Alert tone="warning">Dry-run mode: every step runs, but nothing reaches WhatsApp and nothing is charged.</Alert>}
        <dl className="grid gap-3 rounded-control bg-page p-4 sm:grid-cols-3">
          <div>
            <dt className="text-[0.75rem] font-semibold text-muted">Recipients</dt>
            <dd className="text-[1.375rem] font-bold text-ink tabular-nums">{formatCount(recipients)}</dd>
          </div>
          <div>
            <dt className="text-[0.75rem] font-semibold text-muted">Estimated cost</dt>
            <dd className="text-[1.375rem] font-bold text-ink tabular-nums">{cost?.available ? formatInr(cost.estimate) : 'Unknown'}</dd>
          </div>
          <div>
            <dt className="text-[0.75rem] font-semibold text-muted">Rate</dt>
            <dd className="text-[0.875rem] text-ink-2">{cost?.available ? `${formatInr(cost.rate)} / ${cost.category.toLowerCase()} message` : 'No rate set'}</dd>
          </div>
        </dl>
        <fieldset className="flex flex-col gap-2.5">
          <legend className="mb-2 text-[0.875rem] font-bold">When</legend>
          {[{ key: false, label: 'Now' }, { key: true, label: 'At a set time (IST)' }].map((option) => (
            <label key={String(option.key)} className="flex items-center gap-2.5 text-[0.875rem]">
              <input type="radio" name="launch-when" checked={later === option.key} onChange={() => setLater(option.key)} className="size-4 accent-accent" />
              {option.label}
            </label>
          ))}
          {later && (
            <FormField id="launch-at" label="Date and time (Asia/Kolkata)">
              <Input id="launch-at" type="datetime-local" min={opened.min} value={at} onChange={(e) => setAt(e.target.value)} />
            </FormField>
          )}
        </fieldset>
        <FormField id="launch-budget" label="Budget cap (₹, optional)" error={budgetInvalid ? 'Enter an amount above 0' : undefined} hint={cost?.available ? 'Sending pauses before it would cost more.' : 'A budget needs a rate for this category.'}>
          <Input id="launch-budget" type="number" inputMode="decimal" min={1} disabled={!cost?.available} placeholder="No limit" value={budget} onChange={(e) => setBudget(e.target.value)} {...fieldA11y('launch-budget', budgetInvalid, { hasHint: true })} />
        </FormField>
        {overBudget && <Alert tone="warning">The estimate ({formatInr(cost.estimate)}) is above the budget: sending pauses after about {formatCount(Math.floor(budgetNumber / cost.rate))} messages.</Alert>}
        {!cost?.available && (
          <label className="flex items-start gap-2.5 text-[0.84375rem] text-ink-2">
            <Checkbox checked={unknownOk} onChange={(e) => setUnknownOk(e.target.checked)} className="mt-0.5" />
            <span>I understand the cost can’t be estimated because no rate is set, and Meta will bill delivered messages at its current rates.</span>
          </label>
        )}
        <label className="flex items-start gap-2.5 text-[0.84375rem] font-semibold text-ink">
          <Checkbox checked={sure} onChange={(e) => setSure(e.target.checked)} className="mt-0.5" />
          <span>
            {dry
              ? `Run this campaign for ${formatCount(recipients)} people without sending anything.`
              : `Send this WhatsApp message to ${formatCount(recipients)} ${campaign.brandLabel} customers${later ? ` at ${at.replace('T', ' ')} IST` : ' now'}. Sent messages can’t be taken back.`}
          </span>
        </label>
        <p className="text-[0.78125rem] text-muted">Approved by {campaign.approval.decidedBy?.name ?? 'an approver'} {formatDateTime(campaign.approval.decidedAt)}. Consent, opt-outs, the template and the number are checked again before every message.</p>
        {launch.isError && <Alert>{launch.error.message}</Alert>}
      </div>
    </Dialog>
  )
}

/** Resume, optionally with a higher budget (needed after "Budget used up"). */
export function ResumeDialog({ campaign, onClose }) {
  const toast = useToast()
  const resume = useResumeCampaign()
  const cost = campaign.cost
  const [budget, setBudget] = useState(cost?.budgetCap ?? '')
  const budgetNumber = budget === '' ? null : Number(budget)
  const invalid = budgetNumber !== null && (!Number.isFinite(budgetNumber) || budgetNumber <= 0)
  const submit = async () => {
    try {
      await resume.mutateAsync({ id: campaign.id, ...(cost?.rate !== null && { budgetCap: budgetNumber }) })
      toast.success('Campaign resumed')
      onClose()
    } catch {
      // shown below
    }
  }
  return (
    <Dialog
      open
      onClose={onClose}
      busy={resume.isPending}
      title="Resume sending?"
      description={`${formatCount(campaign.stats.pending)} people are still waiting. Every check runs again first.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={resume.isPending}>Cancel</Button>
          <Button onClick={submit} loading={resume.isPending} disabled={invalid}>Resume</Button>
        </>
      }
    >
      {cost?.rate !== null && cost?.rate !== undefined && (
        <FormField id="resume-budget" label="Budget cap (₹)" error={invalid ? 'Enter an amount above 0' : undefined} hint={`Spent so far: ${formatInr(cost.spent) ?? '–'}. Empty = no limit.`}>
          <Input id="resume-budget" type="number" inputMode="decimal" min={1} placeholder="No limit" value={budget} onChange={(e) => setBudget(e.target.value)} {...fieldA11y('resume-budget', invalid, { hasHint: true })} />
        </FormField>
      )}
      {resume.isError && <Alert className="mt-3">{resume.error.message}</Alert>}
    </Dialog>
  )
}
