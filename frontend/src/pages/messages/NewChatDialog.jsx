import { useState } from 'react'
import { useCreateGroup, useOpenDirectChat } from '../../api/chat'
import { CloseIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { Input } from '../../components/ui/Input'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { MIN_GROUP_OTHERS } from './chatFormat'
import { PeoplePicker } from './PeoplePicker'

const MODES = [
  { key: 'direct', label: 'One person' },
  { key: 'group', label: 'New group' },
]

/** Start a chat with one colleague, or make a group. Calls `onOpened(chatId)` when it is ready. */
export function NewChatDialog({ open, onClose, onOpened, initialMode = 'direct' }) {
  const toast = useToast()
  const [mode, setMode] = useState(initialMode)
  const [picked, setPicked] = useState([]) // [{ id, name }]
  const [name, setName] = useState('')
  const openDirect = useOpenDirectChat()
  const createGroup = useCreateGroup()

  async function startDirect(person) {
    try {
      const chat = await openDirect.mutateAsync(person.id)
      onOpened(chat.id)
    } catch (error) {
      toast.error('Could not start the chat', error.message)
    }
  }

  const toggle = (person) =>
    setPicked((current) => (current.some((item) => item.id === person.id) ? current.filter((item) => item.id !== person.id) : [...current, { id: person.id, name: person.name }]))

  async function makeGroup() {
    try {
      const chat = await createGroup.mutateAsync({ name: name.trim(), memberIds: picked.map((person) => person.id) })
      onOpened(chat.id)
    } catch (error) {
      toast.error('Could not create the group', error.message)
    }
  }

  const canCreate = name.trim().length > 0 && picked.length >= MIN_GROUP_OTHERS

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New message"
      busy={openDirect.isPending || createGroup.isPending}
      footer={
        mode === 'group' ? (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={makeGroup} disabled={!canCreate} loading={createGroup.isPending}>
              Create group
            </Button>
          </>
        ) : null
      }
    >
      <div className="flex h-[min(30rem,65dvh)] flex-col gap-4">
        <div role="tablist" aria-label="Kind of chat" className="flex flex-none gap-1 rounded-control bg-page p-1">
          {MODES.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={mode === item.key}
              onClick={() => setMode(item.key)}
              className={cn(
                'h-9 flex-1 cursor-pointer rounded-[0.625rem] text-[0.84375rem] font-semibold transition-colors',
                mode === item.key ? 'bg-surface text-ink shadow-xs' : 'text-muted hover:text-ink',
                focusRing,
              )}
            >
              {item.label}
            </button>
          ))}
        </div>

        {mode === 'group' && (
          <div className="flex flex-none flex-col gap-3">
            <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} placeholder="Group name" aria-label="Group name" className="h-11" />
            {picked.length > 0 && (
              <ul className="flex flex-wrap gap-1.5" aria-label="Added people">
                {picked.map((person) => (
                  <li key={person.id}>
                    <button
                      type="button"
                      onClick={() => toggle(person)}
                      aria-label={`Remove ${person.name}`}
                      className={cn('flex cursor-pointer items-center gap-1.5 rounded-full bg-lavender py-1 pr-2 pl-3 text-[0.78125rem] font-semibold text-lavender-ink', focusRing)}
                    >
                      {person.name}
                      <CloseIcon size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-[0.75rem] text-muted">
              {picked.length < MIN_GROUP_OTHERS ? `Choose at least ${MIN_GROUP_OTHERS} people.` : `${picked.length + 1} people including you.`}
            </p>
          </div>
        )}

        <PeoplePicker
          key={mode}
          multi={mode === 'group'}
          autoFocus={mode === 'direct'}
          selectedIds={picked.map((person) => person.id)}
          onPick={mode === 'group' ? toggle : startDirect}
          className="flex-1"
        />
      </div>
    </Dialog>
  )
}
