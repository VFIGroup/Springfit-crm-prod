import { useRef, useState } from 'react'
import { useAddGroupMembers, useChatPreferences, useRemoveGroupMember, useRenameGroup, useSetGroupAdmin } from '../../api/chat'
import { BellOffIcon, LogoutIcon, MoreIcon, PencilIcon, PinIcon, UserPlusIcon } from '../../components/icons'
import { useConfirm } from '../../components/confirm/useConfirm'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { Input } from '../../components/ui/Input'
import { Menu } from '../../components/ui/Menu'
import { Pill } from '../../components/ui/Pill'
import { Switch } from '../../components/ui/Switch'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { ChatAvatar } from './ChatAvatar'
import { conversationTitle } from './chatFormat'
import { PeoplePicker } from './PeoplePicker'

function MemberRow({ member, me, canManage, onToggleAdmin, onRemove }) {
  const [open, setOpen] = useState(false)
  const button = useRef(null)
  const isMe = member.id === me
  return (
    <li className="flex items-center gap-3 py-2">
      <ChatAvatar person={member} size="lg" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[0.90625rem] font-semibold">
          {member.name}
          {isMe && <span className="font-normal text-muted"> (you)</span>}
        </span>
        {member.team && <span className="truncate text-[0.75rem] text-muted">{member.team}</span>}
      </span>
      {member.role === 'admin' && <Pill tone="lavender" size="sm">Admin</Pill>}
      {canManage && !isMe && (
        <>
          <button
            ref={button}
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-label={`Options for ${member.name}`}
            className={cn('flex size-8 cursor-pointer items-center justify-center rounded-full text-muted hover:bg-page hover:text-ink', focusRing)}
          >
            <MoreIcon size={17} />
          </button>
          <Menu
            anchorRef={button}
            open={open}
            onClose={() => setOpen(false)}
            items={[
              { key: 'admin', label: member.role === 'admin' ? 'Remove as admin' : 'Make admin', onSelect: onToggleAdmin },
              { key: 'remove', label: 'Remove from group', tone: 'danger', onSelect: onRemove },
            ]}
          />
        </>
      )}
    </li>
  )
}

/** Details of a chat: mute and pin, and for groups the members, rename, add people and leave. */
export function ConversationInfo({ open, onClose, conversation, me, onLeft }) {
  const toast = useToast()
  const confirm = useConfirm()
  const preferences = useChatPreferences()
  const rename = useRenameGroup()
  const addMembers = useAddGroupMembers()
  const removeMember = useRemoveGroupMember()
  const setAdmin = useSetGroupAdmin()
  const [editingName, setEditingName] = useState(false)
  const [name, setName] = useState(conversation.name)
  const [adding, setAdding] = useState(false)
  const [picked, setPicked] = useState([])

  const group = conversation.type === 'group'
  const iAmAdmin = conversation.members.find((member) => member.id === me)?.role === 'admin'
  const fail = (title) => (error) => toast.error(title, error.message)

  async function saveName() {
    const next = name.trim()
    setEditingName(false)
    if (!next || next === conversation.name) return
    rename.mutate({ id: conversation.id, name: next }, { onError: fail('Could not rename the group') })
  }

  async function leave() {
    const done = await confirm({
      title: `Leave “${conversation.name}”?`,
      body: 'You will stop getting its messages. An admin has to add you again if you want to come back.',
      confirmLabel: 'Leave group',
      tone: 'danger',
      action: () => removeMember.mutateAsync({ id: conversation.id, userId: me }),
    })
    if (done) {
      onClose()
      onLeft()
    }
  }

  async function removePerson(member) {
    await confirm({
      title: `Remove ${member.name}?`,
      body: 'They lose access to this group and its history.',
      confirmLabel: 'Remove',
      tone: 'danger',
      action: () => removeMember.mutateAsync({ id: conversation.id, userId: member.id }),
    })
  }

  function addPicked() {
    addMembers.mutate(
      { id: conversation.id, userIds: picked },
      {
        onSuccess: () => {
          setAdding(false)
          setPicked([])
        },
        onError: fail('Could not add them'),
      },
    )
  }

  return (
    <Dialog open={open} onClose={onClose} placement="right" size="sm" title={group ? 'Group info' : 'Chat info'}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <ChatAvatar chat={conversation} size="2xl" />
          {editingName ? (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                saveName()
              }}
              className="flex w-full items-center gap-2"
            >
              <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} aria-label="Group name" data-autofocus className="h-11" />
              <Button type="submit" size="sm" loading={rename.isPending}>
                Save
              </Button>
            </form>
          ) : (
            <div className="flex items-center gap-2">
              <h3 className="text-lg font-bold">{conversationTitle(conversation)}</h3>
              {group && iAmAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setName(conversation.name)
                    setEditingName(true)
                  }}
                  aria-label="Rename group"
                  className={cn('flex size-7 cursor-pointer items-center justify-center rounded-full text-muted hover:bg-page hover:text-ink', focusRing)}
                >
                  <PencilIcon size={15} />
                </button>
              )}
            </div>
          )}
          <p className="text-[0.84375rem] text-muted">
            {group ? `${conversation.members.length} people` : (conversation.other?.team ?? (conversation.other?.online ? 'Online' : 'Offline'))}
          </p>
        </div>

        <ul className="flex flex-col divide-y divide-line rounded-control border border-line px-4">
          <li className="flex items-center justify-between gap-3 py-3">
            <span className="flex items-center gap-2.5 text-[0.875rem] font-medium"><PinIcon size={17} /> Pin to top</span>
            <Switch checked={conversation.pinned} label="Pin to top" onChange={(pinned) => preferences.mutate({ id: conversation.id, pinned })} />
          </li>
          <li className="flex items-center justify-between gap-3 py-3">
            <span className="flex items-center gap-2.5 text-[0.875rem] font-medium"><BellOffIcon size={17} /> Mute</span>
            <Switch checked={conversation.muted} label="Mute" onChange={(muted) => preferences.mutate({ id: conversation.id, muted })} />
          </li>
        </ul>

        {group && (
          <section aria-label="Members" className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <h4 className="text-[0.8125rem] font-bold tracking-wide text-muted uppercase">Members</h4>
              {iAmAdmin && !adding && (
                <Button variant="soft" size="sm" onClick={() => setAdding(true)}>
                  <UserPlusIcon size={15} />
                  Add people
                </Button>
              )}
            </div>
            {adding && (
              <div className="flex h-72 flex-col gap-3 rounded-control border border-line p-3">
                <PeoplePicker
                  multi
                  autoFocus
                  excludeIds={conversation.members.map((member) => member.id)}
                  selectedIds={picked}
                  onPick={(person) => setPicked((current) => (current.includes(person.id) ? current.filter((id) => id !== person.id) : [...current, person.id]))}
                />
                <div className="flex flex-none justify-end gap-2">
                  <Button variant="secondary" size="sm" onClick={() => { setAdding(false); setPicked([]) }}>
                    Cancel
                  </Button>
                  <Button size="sm" disabled={picked.length === 0} loading={addMembers.isPending} onClick={addPicked}>
                    Add {picked.length > 0 ? picked.length : ''}
                  </Button>
                </div>
              </div>
            )}
            <ul className="flex flex-col divide-y divide-line-soft">
              {[...conversation.members]
                .sort((a, b) => Number(b.role === 'admin') - Number(a.role === 'admin') || a.name.localeCompare(b.name))
                .map((member) => (
                  <MemberRow
                    key={member.id}
                    member={member}
                    me={me}
                    canManage={iAmAdmin}
                    onToggleAdmin={() =>
                      setAdmin.mutate({ id: conversation.id, userId: member.id, admin: member.role !== 'admin' }, { onError: fail('Could not change that') })
                    }
                    onRemove={() => removePerson(member)}
                  />
                ))}
            </ul>
            <Button variant="danger" onClick={leave} className="mt-2">
              <LogoutIcon size={17} />
              Leave group
            </Button>
          </section>
        )}
      </div>
    </Dialog>
  )
}
