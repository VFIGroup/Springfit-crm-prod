import { useState } from 'react'
import { useRequestTransfer, useTransferTargets } from '../../api/notifications'
import { AlertIcon, TransferIcon, UsersIcon } from '../../components/icons'
import { SearchField } from '../../components/SearchField'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'
import { Textarea } from '../../components/ui/Textarea'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { toneFor } from './leadFormat'

const NOTE_MAX = 300

/**
 * Ask a teammate to take over one of your leads. The lead only moves once they accept
 * (from their Notifications); until then it stays with you.
 */
export function TransferLeadDialog({ lead, onClose }) {
  const targets = useTransferTargets()
  const request = useRequestTransfer(lead.id)
  const toast = useToast()
  const [toUserId, setToUserId] = useState(null)
  const [note, setNote] = useState('')
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')

  const people = (targets.data ?? []).filter((person) =>
    person.name.toLowerCase().includes(search.trim().toLowerCase()),
  )
  const chosen = targets.data?.find((person) => person.id === toUserId)

  async function submit(event) {
    event.preventDefault()
    if (!toUserId) return
    setError('')
    try {
      await request.mutateAsync({ toUserId, ...(note.trim() && { note: note.trim() }) })
      toast.success('Transfer request sent', `${lead.name} moves to ${chosen?.name} once they accept.`)
      onClose()
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      busy={request.isPending}
      dismissOnBackdrop={false}
      title="Transfer lead"
      description={`Ask a teammate to take over ${lead.name}. It stays with you until they accept.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={request.isPending}>
            Cancel
          </Button>
          <Button type="submit" form="transfer-lead-form" disabled={!toUserId} loading={request.isPending}>
            <TransferIcon size={16} />
            Send request
          </Button>
        </>
      }
    >
      <form id="transfer-lead-form" onSubmit={submit} className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}

        {(targets.data?.length ?? 0) > 6 && (
          <SearchField
            label="Search teammates"
            placeholder="Search by name"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="max-w-none flex-none basis-auto"
            data-autofocus
          />
        )}

        <div
          role="radiogroup"
          aria-label="Teammate"
          className="-mx-1 flex max-h-[min(18rem,45dvh)] flex-col gap-1 overflow-y-auto px-1 scrollbar-thin"
        >
          {targets.isPending ? (
            Array.from({ length: 3 }, (_, index) => <Skeleton key={index} className="h-13 w-full rounded-xl" />)
          ) : targets.isError ? (
            <EmptyState icon={AlertIcon} tone="rose" title="Couldn't load your team" description={targets.error.message} />
          ) : targets.data.length === 0 ? (
            <EmptyState
              icon={UsersIcon}
              title="Nobody to transfer to"
              description="You can only transfer to active teammates who work leads. Ask an admin to add people to your team."
            />
          ) : people.length === 0 ? (
            <p className="px-2 py-6 text-center text-[0.84375rem] text-muted">Nobody matches that search.</p>
          ) : (
            people.map((person) => {
              const selected = person.id === toUserId
              return (
                <button
                  key={person.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setToUserId(person.id)}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-all duration-150',
                    focusRing,
                    selected
                      ? 'border-focus bg-lavender/60 shadow-[0_0_0_3px_var(--color-focus-ring)]'
                      : 'border-transparent hover:bg-page',
                  )}
                >
                  <Avatar name={person.name} userId={person.id} tone={toneFor(person.id)} />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-semibold">{person.name}</span>
                    {person.title && <span className="truncate text-xs text-muted">{person.title}</span>}
                  </span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      'ml-auto flex size-5 flex-none items-center justify-center rounded-full border transition-colors',
                      selected ? 'border-accent bg-accent' : 'border-field-line',
                    )}
                  >
                    {selected && <span className="size-2 rounded-full bg-white" />} {/* theme-ok: on the accent fill */}
                  </span>
                </button>
              )
            })
          )}
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="flex justify-between text-[0.8125rem] font-semibold text-ink-2">
            Note <span className="font-normal text-muted">optional</span>
          </span>
          <Textarea
            rows={2}
            maxLength={NOTE_MAX}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Why should they take it? e.g. Customer prefers Hindi, near your store"
          />
        </label>
      </form>
    </Dialog>
  )
}
