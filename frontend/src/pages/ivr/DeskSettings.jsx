import { useEffect, useState } from 'react'
import {
  useAddIvrMember,
  useIvrCandidates,
  useRemoveIvrMember,
  useUpdateIvrMember,
  useUpdateIvrSettings,
} from '../../api/ivr'
import { AlertIcon, ShuffleIcon, TrashIcon, UserPlusIcon, UsersIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { Dialog } from '../../components/ui/Dialog'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Switch } from '../../components/ui/Switch'
import { cn } from '../../lib/cn'
import { formatRelativeTime } from '../../lib/format'
import { toneFor } from '../leads/leadFormat'
import { PersonPicker } from './PersonPicker'

function SettingCard({ title, text, checked, onChange, busy, icon: Icon }) {
  return (
    <label
      className={cn(
        'flex flex-1 items-start gap-4 rounded-card border bg-surface px-5 py-4 shadow-card',
        checked ? 'border-mint' : 'border-line',
      )}
    >
      <span
        className={cn(
          'flex size-10 flex-none items-center justify-center rounded-xl',
          checked ? 'bg-mint text-mint-ink' : 'bg-page text-ink-3',
        )}
      >
        <Icon size={18} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[0.9375rem] font-bold">{title}</span>
        <span className="text-[0.8125rem] leading-snug text-muted">{text}</span>
      </span>
      <Switch checked={checked} disabled={busy} onChange={onChange} label={title} />
    </label>
  )
}

function AddMemberDialog({ onClose }) {
  const candidates = useIvrCandidates()
  const add = useAddIvrMember()
  const toast = useToast()
  const [userId, setUserId] = useState(null)
  const [error, setError] = useState('')
  const chosen = candidates.data?.find((person) => person.id === userId)

  async function submit(event) {
    event.preventDefault()
    if (!userId) return
    setError('')
    try {
      const member = await add.mutateAsync(userId)
      toast.success(`${member.name} is on the IVR desk`, 'They get IVR calls from now on.')
      onClose()
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      busy={add.isPending}
      dismissOnBackdrop={false}
      title="Add someone to the IVR desk"
      description="They get the IVR desk tab and take turns on new calls."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={add.isPending}>
            Cancel
          </Button>
          <Button type="submit" form="ivr-add-member" disabled={!userId} loading={add.isPending}>
            <UserPlusIcon size={16} />
            Add to desk
          </Button>
        </>
      }
    >
      <form id="ivr-add-member" onSubmit={submit} className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <PersonPicker
          query={candidates}
          value={userId}
          onChange={setUserId}
          label="Person"
          emptyTitle="Nobody to add"
          emptyText="Only active people whose role can work leads can join the desk."
        />
        {chosen?.team && (
          <Alert tone="warning">
            {chosen.name} leaves <strong>{chosen.team.name}</strong> while on the desk, so they stop getting that
            team’s leads. Leads they already have stay with them.
          </Alert>
        )}
      </form>
    </Dialog>
  )
}

function MemberRow({ member, onRemove }) {
  const update = useUpdateIvrMember()
  const toast = useToast()

  async function setRotation(inRotation) {
    try {
      await update.mutateAsync({ userId: member.id, inRotation })
      toast.success(inRotation ? `${member.name} is taking calls again` : `${member.name} is paused`)
    } catch (error) {
      toast.error('Couldn’t change that', error.message)
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line-soft py-3 first:border-t-0">
      <span className="relative flex-none">
        <Avatar name={member.name} tone={toneFor(member.id)} />
        <span
          className={cn(
            'absolute -right-0.5 -bottom-0.5 size-3 rounded-full ring-2 ring-surface',
            member.online ? 'bg-mint-ink' : 'bg-line',
          )}
          title={member.online ? 'Online' : 'Offline'}
        />
      </span>
      <span className="flex min-w-40 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2">
          <span className="font-semibold">{member.name}</span>
          {member.isNext && member.inRotation && (
            <Pill tone="lavender" size="sm">
              Next
            </Pill>
          )}
          {!member.inRotation && (
            <Pill tone="neutral" size="sm">
              Paused
            </Pill>
          )}
        </span>
        <span className="text-xs text-muted">
          {[member.title ?? member.role?.name, member.online ? 'Online' : 'Offline'].filter(Boolean).join(' · ')}
          {member.lastAssignedAt && ` · last call ${formatRelativeTime(member.lastAssignedAt)}`}
        </span>
        {!member.canTakeLeads && (
          <span className="flex items-center gap-1 text-xs font-semibold text-rose-ink">
            <AlertIcon size={13} /> Their role can’t work leads, so they get no calls
          </span>
        )}
      </span>
      <span className="flex gap-5 text-center">
        <span className="flex flex-col">
          <span className="text-[1.0625rem] font-bold tabular-nums">{member.open}</span>
          <span className="text-[0.6875rem] font-semibold text-muted uppercase">Open</span>
        </span>
        <span className="flex flex-col">
          <span className="text-[1.0625rem] font-bold tabular-nums">{member.today}</span>
          <span className="text-[0.6875rem] font-semibold text-muted uppercase">Today</span>
        </span>
      </span>
      <span className="flex items-center gap-3">
        <span className="flex items-center gap-2 text-[0.8125rem] font-semibold text-ink-2">
          Takes calls
          <Switch checked={member.inRotation} disabled={update.isPending} onChange={setRotation} label={`${member.name} takes calls`} />
        </span>
        <Button variant="ghost" size="sm" className="size-9 px-0" onClick={() => onRemove(member)} aria-label={`Remove ${member.name} from the desk`}>
          <TrashIcon size={16} />
        </Button>
      </span>
    </li>
  )
}

/** The manager's tab: how calls are shared out, and who is on the desk. */
export function DeskSettings({ overview, startAdding = false, onAddingClosed }) {
  const settings = useUpdateIvrSettings()
  const remove = useRemoveIvrMember()
  const toast = useToast()
  const [adding, setAdding] = useState(startAdding)
  // "Add people" in the page header, pressed while already on this tab.
  useEffect(() => {
    if (startAdding) setAdding(true)
  }, [startAdding])
  const [removing, setRemoving] = useState(null)
  const { desk } = overview

  async function change(changes, message) {
    try {
      await settings.mutateAsync(changes)
      toast.success(message)
    } catch (error) {
      toast.error('Couldn’t save', error.message)
    }
  }

  async function confirmRemove() {
    try {
      await remove.mutateAsync(removing.id)
      toast.success(`${removing.name} is off the IVR desk`, 'Their open calls went back to the desk.')
      setRemoving(null)
    } catch (error) {
      toast.error('Couldn’t remove', error.message)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 lg:flex-row">
        <SettingCard
          icon={ShuffleIcon}
          title="Share calls automatically"
          text="New calls go to the people below in turn (round robin). Off: calls wait in Unassigned until someone takes them."
          checked={desk.autoAssign}
          busy={settings.isPending}
          onChange={(autoAssign) =>
            change({ autoAssign }, autoAssign ? 'Calls are shared automatically' : 'Calls now wait to be taken')
          }
        />
        <SettingCard
          icon={UsersIcon}
          title="Only people who are online"
          text="Calls go only to people with the CRM open. If nobody is, calls wait and go out when someone comes online."
          checked={desk.onlineOnly}
          busy={settings.isPending}
          onChange={(onlineOnly) =>
            change({ onlineOnly }, onlineOnly ? 'Calls go to people who are online' : 'Calls go to everyone in turn')
          }
        />
      </div>

      <Card className="gap-4">
        <CardHeader
          title={`People on the desk · ${desk.members.length}`}
          subtitle={`${desk.online} online and taking calls`}
          action={
            <Button className="gap-2" onClick={() => setAdding(true)}>
              <UserPlusIcon size={17} />
              Add person
            </Button>
          }
        />
        {desk.members.length === 0 ? (
          <EmptyState
            icon={UsersIcon}
            title="Nobody on the desk yet"
            description="Add the people who handle IVR calls. Until then, calls wait here and only you can see them."
          />
        ) : (
          <ul className="flex flex-col">
            {desk.members.map((member) => (
              <MemberRow key={member.id} member={member} onRemove={setRemoving} />
            ))}
          </ul>
        )}
      </Card>

      {adding && (
        <AddMemberDialog
          onClose={() => {
            setAdding(false)
            onAddingClosed?.()
          }}
        />
      )}
      <ConfirmDialog
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={confirmRemove}
        busy={remove.isPending}
        title={removing ? `Take ${removing.name} off the IVR desk?` : ''}
        confirmLabel="Remove"
        tone="danger"
      >
        They lose the IVR desk tab and are left without a team (add them back to a brand team in Users). Their
        open calls go to the others on the desk.
      </ConfirmDialog>
    </div>
  )
}
