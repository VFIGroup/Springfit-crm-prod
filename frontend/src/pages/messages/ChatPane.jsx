import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flattenMessages, useChatMessages, useChatPinned, useDeleteMessage, useEditMessage, useMarkChatRead, useSendMessage, useTogglePin, useToggleReaction } from '../../api/chat'
import { staffChatKey } from '../../api/chatLive'
import { ChevronLeftIcon, InfoIcon, SearchIcon, UploadIcon } from '../../components/icons'
import { useConfirm } from '../../components/confirm/useConfirm'
import { useToast } from '../../components/toast/useToast'
import { cn } from '../../lib/cn'
import { useTypingNames } from '../../lib/chatTyping'
import { chatClosed, chatOpened } from '../../lib/openChats'
import { focusRing } from '../../lib/styles'
import { ChatAvatar } from './ChatAvatar'
import { ChatSearch } from './ChatSearch'
import { conversationTitle } from './chatFormat'
import { Composer } from './Composer'
import { ConversationInfo } from './ConversationInfo'
import { ForwardDialog } from './ForwardDialog'
import { MessageInfoDialog } from './MessageInfoDialog'
import { MessageList } from './MessageList'
import { PinnedBar } from './PinnedBar'

const subscribeVisibility = (listener) => {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}
const usePageVisible = () =>
  useSyncExternalStore(subscribeVisibility, () => document.visibilityState === 'visible', () => true)

function subtitle(conversation, typing) {
  if (typing.length > 0) return { text: conversation.type === 'group' ? `${typing.join(', ')} typing…` : 'typing…', tone: 'accent' }
  if (conversation.type === 'group') {
    const names = conversation.members.map((member) => member.name.split(/\s+/)[0])
    return { text: names.length > 4 ? `${names.slice(0, 4).join(', ')} +${names.length - 4}` : names.join(', ') }
  }
  const other = conversation.other
  if (other?.active === false) return { text: 'No longer active' }
  return other?.online ? { text: 'Online', tone: 'online' } : { text: other?.team ?? 'Offline' }
}

/**
 * One open chat: header, messages, and the composer. It keeps itself marked read while it is on
 * screen and the tab is visible, and accepts files dropped anywhere on it.
 */
export function ChatPane({ conversation, me, onBack, onLeft }) {
  const toast = useToast()
  const confirm = useConfirm()
  const composer = useRef(null)
  const dragDepth = useRef(0)
  const [dragging, setDragging] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)
  const [searching, setSearching] = useState(false)
  const [forwarding, setForwarding] = useState(null)
  const [inspecting, setInspecting] = useState(null)
  const list = useRef(null)
  const [replyTo, setReplyTo] = useState(null)
  // Where "New messages" goes: what was read when this chat was opened.
  const [unreadSince] = useState(() => (conversation.unread > 0 ? conversation.members.find((member) => member.id === me)?.lastReadAt : null))
  const visible = usePageVisible()
  const typing = useTypingNames(conversation.id)

  const history = useChatMessages(conversation.id)
  const messages = useMemo(() => flattenMessages(history.data), [history.data])
  const { mutate: sendMessage } = useSendMessage(conversation.id)
  const { mutateAsync: editMessage } = useEditMessage(conversation.id)
  const { mutateAsync: deleteMessage } = useDeleteMessage(conversation.id)
  const { mutate: reactTo } = useToggleReaction(conversation.id)
  const { mutate: markRead } = useMarkChatRead()
  const { mutate: togglePin } = useTogglePin(conversation.id)
  const pinned = useChatPinned(conversation.id)
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = history

  // Tell the live stream this chat is on screen (no pop-up for it).
  useEffect(() => {
    chatOpened(staffChatKey(conversation.id))
    return () => chatClosed(staffChatKey(conversation.id))
  }, [conversation.id])

  useEffect(() => {
    if (conversation.unread > 0 && visible && !history.isLoading) markRead(conversation.id)
  }, [conversation.unread, conversation.id, visible, history.isLoading, markRead])

  const actions = useMemo(
    () => ({
      react: (id, emoji) => reactTo({ id, emoji }, { onError: (error) => toast.error('Could not react', error.message) }),
      reply: (message) => setReplyTo(message),
      edit: async (id, text) => {
        try {
          await editMessage({ id, text })
        } catch (error) {
          toast.error('Could not edit the message', error.message)
        }
      },
      remove: (message) =>
        confirm({
          title: 'Delete this message?',
          body: 'It disappears for everyone in the chat.',
          confirmLabel: 'Delete',
          tone: 'danger',
          action: () => deleteMessage(message.id),
        }),
      retry: (message) =>
        sendMessage({ clientId: message.clientId, text: message.text, replyTo: message.replyTo, files: message.attachments, mentions: message.mentions }),
      pin: (message) =>
        togglePin(
          { id: message.id, pinned: !message.pinned },
          { onError: (error) => toast.error(message.pinned ? 'Could not unpin' : 'Could not pin', error.message) },
        ),
      forward: (message) => setForwarding(message),
      info: (message) => setInspecting(message),
    }),
    [reactTo, editMessage, deleteMessage, sendMessage, togglePin, confirm, toast],
  )

  const status = subtitle(conversation, typing)
  const inactiveOther = conversation.type === 'direct' && conversation.other?.active === false

  const dragHandlers = {
    onDragEnter: (event) => {
      if (!event.dataTransfer.types.includes('Files')) return
      dragDepth.current += 1
      setDragging(true)
    },
    onDragOver: (event) => event.dataTransfer.types.includes('Files') && event.preventDefault(),
    onDragLeave: () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setDragging(false)
    },
    onDrop: (event) => {
      event.preventDefault()
      dragDepth.current = 0
      setDragging(false)
      composer.current?.addFiles(event.dataTransfer.files)
    },
  }

  return (
    <section aria-label={conversationTitle(conversation)} className="relative flex min-h-0 min-w-0 flex-1 flex-col" {...dragHandlers}>
      {searching ? (
        <ChatSearch conversation={conversation} me={me} onClose={() => setSearching(false)} onPick={(message) => list.current?.jumpTo(message.id)} />
      ) : (
      <header className="flex flex-none items-center gap-3 border-b border-line bg-surface px-3 py-3 sm:px-5">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to chats"
          className={cn('flex size-9 flex-none cursor-pointer items-center justify-center rounded-full text-ink-2 hover:bg-page lg:hidden', focusRing)}
        >
          <ChevronLeftIcon size={20} />
        </button>
        <button type="button" onClick={() => setInfoOpen(true)} className={cn('flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl text-left', focusRing)}>
          <ChatAvatar chat={conversation} size="xl" />
          <span className="flex min-w-0 flex-col">
            <h2 className="truncate text-base font-bold">{conversationTitle(conversation)}</h2>
            <span
              className={cn(
                'truncate text-[0.78125rem]',
                status.tone === 'accent' ? 'font-medium text-accent-ink' : status.tone === 'online' ? 'font-medium text-mint-ink' : 'text-muted',
              )}
            >
              {status.text}
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => setSearching(true)}
          aria-label="Search in chat"
          title="Search in chat"
          className={cn('flex size-9 flex-none cursor-pointer items-center justify-center rounded-full text-ink-3 hover:bg-page hover:text-ink', focusRing)}
        >
          <SearchIcon size={19} />
        </button>
        <button
          type="button"
          onClick={() => setInfoOpen(true)}
          aria-label="Chat info"
          title="Chat info"
          className={cn('flex size-9 flex-none cursor-pointer items-center justify-center rounded-full text-ink-3 hover:bg-page hover:text-ink', focusRing)}
        >
          <InfoIcon size={19} />
        </button>
      </header>
      )}

      {!searching && (pinned.data?.length ?? 0) > 0 && <PinnedBar pinned={pinned.data} me={me} onJump={(message) => list.current?.jumpTo(message.id)} />}

      <MessageList
        ref={list}
        conversation={conversation}
        me={me}
        messages={messages}
        loading={history.isLoading}
        hasMore={Boolean(hasNextPage)}
        loadingMore={isFetchingNextPage}
        onLoadMore={fetchNextPage}
        unreadSince={unreadSince}
        actions={actions}
      />

      {history.isError && (
        <p role="alert" className="bg-rose px-5 py-2 text-center text-[0.8125rem] text-rose-ink">
          Could not load this chat.{' '}
          <button type="button" onClick={() => history.refetch()} className="cursor-pointer font-semibold underline">
            Try again
          </button>
        </p>
      )}

      <Composer
        ref={composer}
        conversation={conversation}
        me={me}
        replyTo={replyTo}
        onCancelReply={() => setReplyTo(null)}
        onSend={sendMessage}
        disabledReason={inactiveOther ? `${conversation.other.name} is no longer active, so you cannot message them.` : null}
      />

      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-section border-2 border-dashed border-accent-ink bg-surface text-accent-ink">
          <UploadIcon size={30} />
          <p className="text-base font-bold">Drop photos or PDFs to send</p>
        </div>
      )}

      {forwarding && <ForwardDialog message={forwarding} onClose={() => setForwarding(null)} />}
      {inspecting && <MessageInfoDialog message={inspecting} onClose={() => setInspecting(null)} />}
      {infoOpen && <ConversationInfo open onClose={() => setInfoOpen(false)} conversation={conversation} me={me} onLeft={onLeft} />}
    </section>
  )
}
