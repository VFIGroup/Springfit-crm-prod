import { useState } from 'react'
import {
  exportContacts,
  useAudienceSegments,
  useSegmentMembers,
  useSetConsent,
  useSuppress,
  useTagContacts,
} from '../../../api/audience'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { Checkbox } from '../../../components/ui/Checkbox'
import { Dialog } from '../../../components/ui/Dialog'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Select } from '../../../components/ui/Select'
import { Textarea } from '../../../components/ui/Textarea'
import { saveFile } from '../../../lib/api'
import { plural } from '../../../lib/format'
import { TagPill } from './audienceBits'
import { CONSENT_LABEL, number } from './audienceFormat'

/**
 * Actions on picked contacts or on everyone matching the list's filters.
 * `target` is { contactIds } or { filter, count } (count is only for the wording).
 */
const targetLabel = (target) =>
  target.contactIds ? plural(target.contactIds.length, 'contact') : `all ${number(target.count)} matching contacts`

function DialogFooter({ onClose, busy, onConfirm, label, disabled, tone }) {
  return (
    <>
      <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
      <Button variant={tone === 'danger' ? 'danger' : 'primary'} onClick={onConfirm} loading={busy} disabled={disabled}>
        {label}
      </Button>
    </>
  )
}

/** Add and/or remove tags (one brand only: tags belong to a brand). */
export function TagDialog({ open, onClose, brand, target, tags }) {
  const toast = useToast()
  const mutation = useTagContacts()
  const [add, setAdd] = useState([])
  const [remove, setRemove] = useState([])
  const active = tags.filter((tag) => tag.brand === brand)
  const toggle = (list, setList, id, other, setOther) => {
    setList(list.includes(id) ? list.filter((item) => item !== id) : [...list, id])
    if (other.includes(id)) setOther(other.filter((item) => item !== id))
  }

  async function save() {
    try {
      const result = await mutation.mutateAsync({ brand, ...target.request, add, remove })
      toast.success('Tags updated', `${number(result.added)} added, ${number(result.removed)} removed`)
      onClose()
    } catch (error) {
      toast.error('Couldn’t update tags', error.message)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={mutation.isPending}
      dismissOnBackdrop={false}
      title="Tags"
      description={`For ${targetLabel(target)}.`}
      footer={<DialogFooter onClose={onClose} busy={mutation.isPending} onConfirm={save} label="Save tags" disabled={add.length + remove.length === 0} />}
    >
      {active.length === 0 ? (
        <p className="text-[0.84375rem] text-muted">This brand has no tags yet. Make them on the Tags tab.</p>
      ) : (
        <table className="w-full text-left text-[0.84375rem]">
          <thead>
            <tr className="text-[0.71875rem] font-bold tracking-[0.08em] text-muted uppercase">
              <th scope="col" className="pb-2">Tag</th>
              <th scope="col" className="w-16 pb-2 text-center">Add</th>
              <th scope="col" className="w-16 pb-2 text-center">Remove</th>
            </tr>
          </thead>
          <tbody>
            {active.map((tag) => (
              <tr key={tag.id} className="border-t border-line-soft">
                <td className="py-2"><TagPill tag={tag} /></td>
                <td className="py-2 text-center">
                  <Checkbox
                    aria-label={`Add ${tag.name}`}
                    checked={add.includes(tag.id)}
                    disabled={tag.archived}
                    onChange={() => toggle(add, setAdd, tag.id, remove, setRemove)}
                  />
                </td>
                <td className="py-2 text-center">
                  <Checkbox aria-label={`Remove ${tag.name}`} checked={remove.includes(tag.id)} onChange={() => toggle(remove, setRemove, tag.id, add, setAdd)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Dialog>
  )
}

/** Puts picked contacts into (or takes them out of) a static segment of the brand. */
export function SegmentMembersDialog({ open, onClose, brand, target, action = 'add' }) {
  const toast = useToast()
  const segments = useAudienceSegments({ brand, type: 'static', limit: 100, sort: 'name' })
  const mutation = useSegmentMembers()
  const [segmentId, setSegmentId] = useState('')
  const list = segments.data?.segments ?? []

  async function save() {
    try {
      const result = await mutation.mutateAsync({ id: segmentId, action, ...target.request })
      toast.success(action === 'add' ? 'Added to the segment' : 'Removed from the segment', `${number(result.changed)} changed`)
      onClose()
    } catch (error) {
      toast.error('Couldn’t change the segment', error.message)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={mutation.isPending}
      title={action === 'add' ? 'Add to a static segment' : 'Remove from a static segment'}
      description={`${targetLabel(target)}. Dynamic segments pick their contacts from their conditions.`}
      footer={<DialogFooter onClose={onClose} busy={mutation.isPending} onConfirm={save} label={action === 'add' ? 'Add' : 'Remove'} disabled={!segmentId} />}
    >
      {segments.isPending ? (
        <p className="text-[0.84375rem] text-muted">Loading segments…</p>
      ) : list.length === 0 ? (
        <p className="text-[0.84375rem] text-muted">This brand has no static segments. Make one on the Segments tab.</p>
      ) : (
        <FormField id="members-segment" label="Segment">
          <Select id="members-segment" value={segmentId} onChange={(event) => setSegmentId(event.target.value)} data-autofocus>
            <option value="">Pick a segment</option>
            {list.map((segment) => (
              <option key={segment.id} value={segment.id}>
                {segment.name} ({number(segment.counts.contacts)})
              </option>
            ))}
          </Select>
        </FormField>
      )}
    </Dialog>
  )
}

/**
 * Records WhatsApp consent. Opting in needs a purpose and evidence; opting someone back in after
 * they opted out needs their fresh request written down and an explicit confirmation.
 */
export function ConsentDialog({ open, onClose, contactIds, config, current }) {
  const toast = useToast()
  const mutation = useSetConsent()
  const [status, setStatus] = useState('opted_in')
  const [source, setSource] = useState('customer_request')
  const [purpose, setPurpose] = useState('')
  const [evidence, setEvidence] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [needsConfirm, setNeedsConfirm] = useState(current === 'opted_out')
  const optIn = status === 'opted_in'
  const minEvidence = config?.limits?.resubscribeEvidence ?? 15

  async function save() {
    try {
      const result = await mutation.mutateAsync({
        contactIds,
        status,
        source,
        purpose: purpose.trim() || undefined,
        evidence: evidence.trim() || undefined,
        confirmResubscribe: confirm,
      })
      toast.success(
        'Consent saved',
        `${number(result.changed)} changed${result.unchanged ? `, ${number(result.unchanged)} already ${CONSENT_LABEL[status].toLowerCase()}` : ''}${result.stillSuppressed ? `. ${number(result.stillSuppressed)} still on the do-not-contact list` : ''}`,
      )
      onClose()
    } catch (error) {
      if (error.code === 'RESUBSCRIBE_CONFIRM_NEEDED') setNeedsConfirm(true)
      else toast.error('Couldn’t save consent', error.message)
    }
  }

  const missing = optIn && (!purpose.trim() || !evidence.trim() || (needsConfirm && (!confirm || evidence.trim().length < minEvidence)))

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={mutation.isPending}
      dismissOnBackdrop={false}
      title="WhatsApp consent"
      description={`For ${plural(contactIds.length, 'contact')}. Every change is kept in their consent history.`}
      footer={<DialogFooter onClose={onClose} busy={mutation.isPending} onConfirm={save} label="Save consent" disabled={missing} tone={status === 'opted_out' ? 'danger' : undefined} />}
    >
      <div className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField id="consent-status" label="Consent">
            <Select id="consent-status" value={status} onChange={(event) => setStatus(event.target.value)} data-autofocus>
              <option value="opted_in">Opted in</option>
              <option value="opted_out">Opted out</option>
              <option value="unknown">Unknown</option>
            </Select>
          </FormField>
          <FormField id="consent-source" label="How we know">
            <Select id="consent-source" value={source} onChange={(event) => setSource(event.target.value)}>
              {(config?.consentSources ?? []).map((item) => (
                <option key={item.key} value={item.key}>{item.label}</option>
              ))}
            </Select>
          </FormField>
        </div>
        {status === 'unknown' && (
          <Alert tone="info">Someone who opted out can’t be set back to Unknown; record an opt-in if they asked for messages again.</Alert>
        )}
        <FormField id="consent-purpose" label={optIn ? 'What they agreed to' : 'Purpose (optional)'} hint={optIn ? 'For example: offers and new arrivals on WhatsApp' : undefined}>
          <Input id="consent-purpose" value={purpose} maxLength={120} onChange={(event) => setPurpose(event.target.value)} />
        </FormField>
        <FormField
          id="consent-evidence"
          label={optIn ? 'Evidence' : 'Note (optional)'}
          hint={optIn ? 'Where and when they said yes: the form, the chat, the call, the store visit' : undefined}
        >
          <Textarea id="consent-evidence" rows={3} maxLength={500} value={evidence} onChange={(event) => setEvidence(event.target.value)} />
        </FormField>
        {optIn && needsConfirm && (
          <Alert tone="warning">
            <span className="flex flex-col gap-2">
              <span>
                {contactIds.length === 1 ? 'This person opted out.' : 'Some of these contacts opted out.'} Only opt them back in if they
                asked for WhatsApp messages again. Write down their request (at least {minEvidence} characters) and confirm.
              </span>
              <label className="flex items-center gap-2 font-semibold">
                <Checkbox checked={confirm} onChange={(event) => setConfirm(event.target.checked)} />
                They asked to receive messages again
              </label>
            </span>
          </Alert>
        )}
      </div>
    </Dialog>
  )
}

/** Puts picked contacts on the do-not-contact list. */
export function SuppressDialog({ open, onClose, contactIds, config }) {
  const toast = useToast()
  const mutation = useSuppress()
  const [reason, setReason] = useState('customer_request')
  const [note, setNote] = useState('')

  async function save() {
    try {
      const result = await mutation.mutateAsync({ contactIds, reason, note: note.trim() || undefined })
      toast.success('Added to the do-not-contact list', `${number(result.suppressed)} added${result.already ? `, ${number(result.already)} were already on it` : ''}`)
      onClose()
    } catch (error) {
      toast.error('Couldn’t update the list', error.message)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={mutation.isPending}
      dismissOnBackdrop={false}
      title="Do not contact"
      description={`${plural(contactIds.length, 'contact')} will be left out of every campaign, whatever their consent, until someone lifts it.`}
      footer={<DialogFooter onClose={onClose} busy={mutation.isPending} onConfirm={save} label="Add to the list" tone="danger" />}
    >
      <div className="flex flex-col gap-4">
        <FormField id="suppress-reason" label="Reason">
          <Select id="suppress-reason" value={reason} onChange={(event) => setReason(event.target.value)} data-autofocus>
            {(config?.suppressionReasons ?? []).map((item) => (
              <option key={item.key} value={item.key}>{item.label}</option>
            ))}
          </Select>
        </FormField>
        <FormField id="suppress-note" label="Note (optional)">
          <Textarea id="suppress-note" rows={3} maxLength={300} value={note} onChange={(event) => setNote(event.target.value)} />
        </FormField>
      </div>
    </Dialog>
  )
}

/** CSV of the filtered list (masked numbers). Asks why, for the audit log. */
export function ExportDialog({ open, onClose, filters, count, limit }) {
  const toast = useToast()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  async function run() {
    setBusy(true)
    try {
      const { blob, filename } = await exportContacts(filters, reason.trim())
      saveFile(blob, filename)
      toast.success('Export ready', 'Numbers in the file are masked.')
      onClose()
    } catch (error) {
      toast.error('Couldn’t export', error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={busy}
      dismissOnBackdrop={false}
      title="Export contacts"
      description={`${number(Math.min(count, limit ?? count))} contacts as a CSV file${limit && count > limit ? ` (the first ${number(limit)})` : ''}. Phone numbers stay masked. The export is logged.`}
      footer={<DialogFooter onClose={onClose} busy={busy} onConfirm={run} label="Export" disabled={!reason.trim()} />}
    >
      <FormField id="export-reason" label="Why do you need this file?">
        <Textarea id="export-reason" rows={3} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} data-autofocus />
      </FormField>
    </Dialog>
  )
}
