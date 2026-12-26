import { useId, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import {
  useDeleteTemplate,
  useDeleteTemplateDraft,
  useDuplicateTemplate,
  useEditTemplate,
  useSaveTemplateMapping,
  useTemplateDrafts,
  useTemplateFields,
  useTemplateHistory,
} from '../../api/whatsapp'
import { AlertIcon, NoteIcon, TrashIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { CATEGORY_LABELS, CATEGORY_TONES } from '../../components/whatsapp/template-labels'
import { cn } from '../../lib/cn'
import { formatDateTime, formatRelativeTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'

// WhatsApp → Templates for people with whatsapp.templates: a template's actions (edit, duplicate,
// fill blanks from CRM fields, history, delete) and the brand's drafts.

const EVENT_LABELS = {
  draft_created: 'Draft started',
  draft_updated: 'Draft saved',
  draft_deleted: 'Draft deleted',
  duplicated: 'Copied',
  submitted: 'Submitted to Meta',
  submit_failed: 'Meta refused the submission',
  edited: 'Changes sent to Meta',
  edit_failed: 'Meta refused the changes',
  deleted: 'Deleted at Meta',
  delete_failed: 'Meta refused to delete it',
  status_changed: 'Status changed',
  mapping_changed: 'Blanks mapped to CRM fields',
}
const EDITABLE = ['approved', 'rejected', 'paused']

function MappingDialog({ template, onClose }) {
  const fields = useTemplateFields()
  const save = useSaveTemplateMapping()
  const toast = useToast()
  const id = useId()
  const slots = (template.slots ?? []).filter((slot) => slot.kind === 'text')
  const [mapping, setMapping] = useState(() => ({ ...(template.variableMap ?? {}) }))

  async function submit(event) {
    event.preventDefault()
    try {
      await save.mutateAsync({ templateId: template.id, mapping })
      toast.success('Blanks saved', 'Chats fill them from these CRM fields.')
      onClose()
    } catch (error) {
      toast.error('Couldn’t save', error.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      busy={save.isPending}
      title="Fill blanks from the CRM"
      description="Pick the CRM field for each blank. Whoever sends can still change the value. Phone numbers and emails are never used."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" form={id} loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form id={id} onSubmit={submit} className="flex flex-col gap-3">
        {slots.map((slot) => (
          <FormField key={slot.slot} id={`${id}-${slot.slot}`} label={slot.label} hint={slot.example ? `Meta’s sample: ${slot.example}` : undefined}>
            <Select id={`${id}-${slot.slot}`} value={mapping[slot.slot] ?? ''} onChange={(event) => setMapping((current) => ({ ...current, [slot.slot]: event.target.value }))}>
              <option value="">Automatic (or typed by the sender)</option>
              {(fields.data ?? []).map((field) => (
                <option key={field.key} value={field.key}>
                  {field.label}
                </option>
              ))}
            </Select>
          </FormField>
        ))}
      </form>
    </Dialog>
  )
}

export function HistoryDialog({ templateId, draftId, title, onClose }) {
  const history = useTemplateHistory({ templateId, draftId })
  return (
    <Dialog open onClose={onClose} title={`History · ${title}`} description="Everything done to this template in the CRM, and the status changes seen at Meta.">
      {history.isPending && <Skeleton className="h-24 w-full" />}
      {history.isError && <Alert tone="error">{history.error.message}</Alert>}
      {history.data?.length === 0 && <p className="text-[0.875rem] text-muted">Nothing yet.</p>}
      {history.data?.length > 0 && (
        <ol className="flex flex-col gap-3">
          {history.data.map((item) => (
            <li key={item.id} className="flex flex-col gap-0.5 border-l-2 border-line pl-3">
              <span className="text-[0.875rem] font-semibold">
                {EVENT_LABELS[item.action] ?? item.action}
                {item.to && (
                  <span className="font-normal text-muted">
                    {' '}
                    · {item.from ? `${item.from.toLowerCase()} → ` : ''}
                    {item.to.toLowerCase()}
                  </span>
                )}
              </span>
              {item.detail && <span className="text-[0.8125rem] break-words text-ink-2">{item.detail}</span>}
              <span className="text-[0.75rem] text-muted">
                {formatDateTime(item.at)}
                {item.by ? ` · ${item.by.name}` : ' · CRM'}
              </span>
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  )
}

function DeleteDialog({ template, onClose }) {
  const remove = useDeleteTemplate()
  const toast = useToast()
  const id = useId()
  const [typed, setTyped] = useState('')
  const [error, setError] = useState(null)

  async function submit(event) {
    event.preventDefault()
    setError(null)
    try {
      await remove.mutateAsync({ templateId: template.id, confirmName: typed })
      toast.success('Template deleted at Meta')
      onClose(true)
    } catch (failure) {
      setError(failure.message)
    }
  }

  return (
    <Dialog
      open
      onClose={() => onClose(false)}
      busy={remove.isPending}
      dismissOnBackdrop={false}
      title={`Delete ${template.name}?`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onClose(false)} disabled={remove.isPending}>
            Cancel
          </Button>
          <Button variant="danger" type="submit" form={id} disabled={typed !== template.name} loading={remove.isPending}>
            Delete at Meta
          </Button>
        </>
      }
    >
      <form id={id} onSubmit={submit} className="flex flex-col gap-3">
        <Alert tone="warning">
          This deletes the {template.language} template from the brand’s WhatsApp account. It can’t be undone, it can’t be sent any more, and
          Meta keeps the name blocked for 30 days.
        </Alert>
        <FormField id={`${id}-name`} label={`Type ${template.name} to confirm`}>
          <Input id={`${id}-name`} value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} data-autofocus />
        </FormField>
        {error && <Alert tone="error">{error}</Alert>}
      </form>
    </Dialog>
  )
}

/** The actions on a library template (whatsapp.templates). */
export function TemplateActions({ template, onDeleted }) {
  const navigate = useNavigate()
  const toast = useToast()
  const edit = useEditTemplate()
  const duplicate = useDuplicateTemplate()
  const [open, setOpen] = useState(null)
  const textSlots = (template.slots ?? []).filter((slot) => slot.kind === 'text')

  async function startEdit() {
    try {
      const draft = await edit.mutateAsync(template.id)
      navigate(`/whatsapp/templates/drafts/${draft.id}`)
    } catch (error) {
      toast.error('Couldn’t open the template', error.message)
    }
  }
  async function copy() {
    try {
      const draft = await duplicate.mutateAsync({ templateId: template.id })
      navigate(`/whatsapp/templates/drafts/${draft.id}`)
    } catch (error) {
      toast.error('Couldn’t copy the template', error.message)
    }
  }

  return (
    <div className="flex flex-wrap gap-2">
      {EDITABLE.includes(template.statusGroup) && (
        <Button size="sm" variant="secondary" onClick={startEdit} loading={edit.isPending}>
          Edit
        </Button>
      )}
      <Button size="sm" variant="secondary" onClick={copy} loading={duplicate.isPending}>
        Duplicate
      </Button>
      {textSlots.length > 0 && (
        <Button size="sm" variant="secondary" onClick={() => setOpen('mapping')}>
          Fill blanks from CRM
        </Button>
      )}
      <Button size="sm" variant="ghost" onClick={() => setOpen('history')}>
        History
      </Button>
      <Button size="sm" variant="ghost" className="text-rose-ink" onClick={() => setOpen('delete')}>
        <TrashIcon className="size-4" aria-hidden="true" />
        Delete
      </Button>
      {open === 'mapping' && <MappingDialog template={template} onClose={() => setOpen(null)} />}
      {open === 'history' && <HistoryDialog templateId={template.id} title={template.name} onClose={() => setOpen(null)} />}
      {open === 'delete' && (
        <DeleteDialog
          template={template}
          onClose={(deleted) => {
            setOpen(null)
            if (deleted) onDeleted?.()
          }}
        />
      )}
    </div>
  )
}

const DRAFT_STATUS = {
  draft: { label: 'Draft', tone: 'neutral' },
  submitting: { label: 'Sending…', tone: 'sun' },
  failed: { label: 'Meta refused it', tone: 'rose' },
  submitted: { label: 'Sent to Meta', tone: 'sky' },
}
const LIBRARY_TONES = { APPROVED: 'mint', PENDING: 'sun', REJECTED: 'rose', PAUSED: 'peach' }

/** The brand's drafts, and the templates sent from the CRM with their status at Meta. */
export function TemplateDrafts({ brand, brandLabel }) {
  const [status, setStatus] = useState('open')
  const drafts = useTemplateDrafts(brand, status === 'all' ? undefined : status)
  const remove = useDeleteTemplateDraft()
  const toast = useToast()
  const [history, setHistory] = useState(null)

  async function onDelete(draft) {
    try {
      await remove.mutateAsync(draft.id)
      toast.success('Draft deleted')
    } catch (error) {
      toast.error('Couldn’t delete the draft', error.message)
    }
  }

  return (
    <section aria-label={`${brandLabel} drafts`} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <Select aria-label="Show" value={status} onChange={(event) => setStatus(event.target.value)} wrapperClassName="w-full sm:w-auto">
          <option value="open">Drafts and refused</option>
          <option value="submitted">Sent to Meta</option>
          <option value="all">All</option>
        </Select>
      </div>
      {drafts.isPending && <Skeleton className="h-20 w-full" />}
      {drafts.isError && <Alert tone="error">{drafts.error.message}</Alert>}
      {drafts.data?.length === 0 && (
        <EmptyState
          icon={NoteIcon}
          title={status === 'submitted' ? 'Nothing sent from the CRM yet' : 'No drafts'}
          description={`Templates written for ${brandLabel} in the CRM show here until Meta has them.`}
        />
      )}
      {drafts.data?.length > 0 && (
        <ul className="flex flex-col gap-2">
          {drafts.data.map((draft) => {
            const state = DRAFT_STATUS[draft.status] ?? DRAFT_STATUS.draft
            return (
              <li key={draft.id} className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-3.5 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <Link to={`/whatsapp/templates/drafts/${draft.id}`} className={cn('w-fit font-semibold break-all text-ink hover:underline', focusRing)}>
                    {draft.name || 'Untitled draft'}
                  </Link>
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Pill size="sm" tone={state.tone}>{state.label}</Pill>
                    {draft.library && (
                      <Pill size="sm" tone={LIBRARY_TONES[draft.library.status] ?? 'neutral'}>
                        Meta: {draft.library.status.toLowerCase()}
                      </Pill>
                    )}
                    <Pill size="sm" tone={CATEGORY_TONES[draft.category] ?? 'neutral'}>{CATEGORY_LABELS[draft.category]}</Pill>
                    {draft.editOf && <Pill size="sm" tone="plain">Edit</Pill>}
                    <span className="text-[0.75rem] text-muted">
                      {draft.language} · {formatRelativeTime(draft.updatedAt)}
                      {draft.updatedBy ? ` by ${draft.updatedBy.name}` : ''}
                    </span>
                  </span>
                  {draft.status !== 'submitted' && draft.problems.length > 0 && (
                    <span className="flex items-center gap-1 text-[0.78125rem] text-sun-ink">
                      <AlertIcon className="size-3.5" aria-hidden="true" />
                      {draft.problems.length} thing{draft.problems.length === 1 ? '' : 's'} to fix
                    </span>
                  )}
                  {draft.status === 'failed' && draft.lastError && <span className="text-[0.78125rem] text-rose-ink">{draft.lastError.message}</span>}
                  {draft.library?.rejectedReason && (
                    <span className="text-[0.78125rem] text-rose-ink">Rejected: {draft.library.rejectedReason.replace(/_/g, ' ').toLowerCase()}</span>
                  )}
                </div>
                <div className="flex flex-none gap-1.5">
                  <Button size="sm" variant="ghost" onClick={() => setHistory(draft)}>
                    History
                  </Button>
                  {['draft', 'failed'].includes(draft.status) && (
                    <Button size="sm" variant="ghost" className="text-rose-ink" onClick={() => onDelete(draft)} aria-label={`Delete draft ${draft.name || 'untitled'}`}>
                      <TrashIcon className="size-4" aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {history && <HistoryDialog draftId={history.id} title={history.name || 'Untitled draft'} onClose={() => setHistory(null)} />}
    </section>
  )
}
