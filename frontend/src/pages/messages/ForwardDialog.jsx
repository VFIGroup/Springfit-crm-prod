import { useMemo, useState } from 'react'
import { useChatConversations, useForwardMessage } from '../../api/chat'
import { CheckIcon, SearchIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { ChatAvatar } from './ChatAvatar'
import { conversationTitle, previewFor } from './chatFormat'

const MAX_TARGETS = 5

/** Pick up to five of your chats and send a copy of a message to them. */
export function ForwardDialog({ message, onClose }) {
  const toast = useToast()
  const chats = useChatConversations()
  const forward = useForwardMessage()
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState([])

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return (chats.data ?? []).filter((chat) => !needle || conversationTitle(chat).toLowerCase().includes(needle))
  }, [chats.data, search])

  const toggle = (id) =>
    setPicked((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id)
      if (current.length >= MAX_TARGETS) {
        toast.info(`Up to ${MAX_TARGETS} chats at a time`)
        return current
      }
      return [...current, id]
    })

  async function send() {
    try {
      await forward.mutateAsync({ id: message.id, conversationIds: picked })
      toast.success(picked.length === 1 ? 'Message forwarded' : `Forwarded to ${picked.length} chats`)
      onClose()
    } catch (error) {
      toast.error('Could not forward the message', error.message)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="Forward message"
      busy={forward.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={send} disabled={picked.length === 0} loading={forward.isPending}>
            {picked.length > 1 ? `Forward to ${picked.length} chats` : 'Forward'}
          </Button>
        </>
      }
    >
      <div className="flex h-[min(28rem,62dvh)] flex-col gap-3">
        <p className="line-clamp-2 flex-none rounded-xl border-l-[3px] border-accent-ink bg-page px-3 py-2 text-[0.8125rem] break-words text-ink-3">
          {previewFor(message) || 'Message'}
        </p>
        <label className="flex h-11 flex-none items-center gap-2.5 rounded-control border border-field-line bg-field px-3.5 text-muted focus-within:border-focus focus-within:bg-surface focus-within:ring-3 focus-within:ring-focus-ring">
          <SearchIcon size={17} />
          <span className="sr-only">Search your chats</span>
          <input
            type="search"
            data-autofocus=""
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search your chats"
            className="min-w-0 flex-1 bg-transparent text-[0.875rem] text-ink outline-none placeholder:text-muted"
          />
        </label>
        <ul className="-mx-2 flex min-h-0 flex-1 flex-col overflow-y-auto" aria-label="Your chats">
          {shown.length === 0 && (
            <li className="px-2 py-6 text-center text-[0.84375rem] text-muted">{chats.isLoading ? 'Loading…' : 'No chats found. Start one from Messages first.'}</li>
          )}
          {shown.map((chat) => {
            const selected = picked.includes(chat.id)
            return (
              <li key={chat.id}>
                <button
                  type="button"
                  onClick={() => toggle(chat.id)}
                  aria-pressed={selected}
                  className={cn('flex w-full cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors hover:bg-page', focusRing)}
                >
                  <ChatAvatar chat={chat} size="lg" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[0.90625rem] font-semibold">{conversationTitle(chat)}</span>
                    <span className="truncate text-[0.75rem] text-muted">{chat.type === 'group' ? `${chat.members.length} people` : (chat.other?.team ?? 'Direct chat')}</span>
                  </span>
                  <span
                    className={cn(
                      'flex size-6 flex-none items-center justify-center rounded-full border-2 transition-colors',
                      selected ? 'border-accent bg-accent text-white' : 'border-field-line',
                    )}
                  >
                    {selected && <CheckIcon size={14} />}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </Dialog>
  )
}
