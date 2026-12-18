import { useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { useChatConversations, useOpenDirectChat } from '../../api/chat'
import { useAuth } from '../../auth/useAuth'
import { ChatIcon, PlusIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { EmptyState } from '../../components/ui/EmptyState'
import { cn } from '../../lib/cn'
import { ChatPane } from './ChatPane'
import { ConversationList } from './ConversationList'
import { NewChatDialog } from './NewChatDialog'

/** Messages: chat with colleagues. The chat on screen is in the address (/messages/<chat id>). */
export function MessagesPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const toast = useToast()
  const { user } = useAuth()
  const conversations = useChatConversations()
  const openDirect = useOpenDirectChat()
  const [newOpen, setNewOpen] = useState(false)

  const chat = conversations.data?.find((item) => item.id === id)
  const goTo = (chatId) => navigate(chatId ? `/messages/${chatId}` : '/messages')

  async function startWith(person) {
    try {
      goTo((await openDirect.mutateAsync(person.id)).id)
    } catch (error) {
      toast.error('Could not start the chat', error.message)
    }
  }

  return (
    // data-layout="fill": exactly the screen height on desktop (AppLayout), so the chat reaches the bottom.
    <div data-layout="fill" className="flex flex-col gap-4 lg:min-h-0 lg:flex-1">
      <title>VFI CRM · Messages</title>
      <div className="grid h-[calc(100dvh-7.5rem)] min-h-[28rem] overflow-hidden rounded-section border border-line bg-surface shadow-card lg:h-auto lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(20rem,24rem)_1fr] lg:grid-rows-1">
        <div className={cn('flex min-h-0 flex-col border-r border-line', id && 'hidden lg:flex')}>
          <ConversationList
            conversations={conversations.data}
            loading={conversations.isLoading}
            error={conversations.isError}
            activeId={id}
            me={user.id}
            onSelect={goTo}
            onNewChat={() => setNewOpen(true)}
            onStartWith={startWith}
          />
        </div>

        <div className={cn('flex min-h-0 min-w-0 flex-col', !id && 'hidden lg:flex')}>
          {chat ? (
            <ChatPane key={chat.id} conversation={chat} me={user.id} onBack={() => goTo()} onLeft={() => goTo()} />
          ) : id && !conversations.isLoading ? (
            <EmptyState
              icon={ChatIcon}
              title="This chat is not available"
              description="It may have been removed, or you are no longer in it."
              action={<Button variant="secondary" onClick={() => goTo()}>Back to messages</Button>}
              className="m-auto"
            />
          ) : (
            <EmptyState
              icon={ChatIcon}
              title="Your messages"
              description="Choose a chat on the left, or start a new one with a colleague."
              action={
                <Button onClick={() => setNewOpen(true)}>
                  <PlusIcon size={16} />
                  New message
                </Button>
              }
              className="m-auto"
            />
          )}
        </div>
      </div>

      {newOpen && (
        <NewChatDialog
          open
          onClose={() => setNewOpen(false)}
          onOpened={(chatId) => {
            setNewOpen(false)
            goTo(chatId)
          }}
        />
      )}
    </div>
  )
}
