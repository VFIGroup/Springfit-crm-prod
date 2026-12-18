import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useToast } from '../../components/toast/useToast'
import { ArrowDownIcon } from '../../components/icons'
import { Skeleton } from '../../components/ui/Skeleton'
import { Spinner } from '../../components/ui/Spinner'
import { cn } from '../../lib/cn'
import { useTypingNames } from '../../lib/chatTyping'
import { focusRing } from '../../lib/styles'
import { ChatAvatar } from './ChatAvatar'
import { buildRows, conversationTitle } from './chatFormat'
import { MessageBubble } from './MessageBubble'

const NEAR_BOTTOM_PX = 120

function TypingBubble({ names }) {
  return (
    <div className="flex items-center gap-2 px-3 pt-3 sm:px-5" role="status" aria-label={`${names.join(', ')} typing`}>
      <div className="flex items-center gap-1 rounded-2xl border border-line bg-surface px-3.5 py-3">
        {[0, 1, 2].map((dot) => (
          <span
            key={dot}
            className="size-1.5 rounded-full bg-muted motion-safe:animate-bounce"
            style={{ animationDelay: `${dot * 140}ms` }}
          />
        ))}
      </div>
    </div>
  )
}

function EmptyChat({ conversation }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <ChatAvatar chat={conversation} size="2xl" showOnline={false} />
      <div className="flex flex-col gap-1">
        <p className="text-base font-bold">{conversationTitle(conversation)}</p>
        <p className="max-w-xs text-[0.84375rem] text-muted">
          {conversation.type === 'group' ? 'This is the start of the group. Say hello 👋' : 'No messages yet. Say hello 👋'}
        </p>
      </div>
    </div>
  )
}

function LoadingChat() {
  return (
    <div className="flex flex-1 flex-col gap-4 px-5 py-6" aria-busy="true">
      {[['w-56', false], ['w-72', true], ['w-40', false], ['w-64', true]].map(([width, mine], index) => (
        <div key={index} className={cn('flex', mine ? 'justify-end' : 'justify-start')}>
          <Skeleton className={cn('h-11 rounded-2xl', width)} />
        </div>
      ))}
    </div>
  )
}

/**
 * The messages of one chat: grouped by sender and day, an "unread" line, older history loading as
 * you scroll up, and smart scrolling: new messages follow you only if you are at the bottom; if
 * you are reading older ones, a "new messages" button appears instead.
 * `ref.jumpTo(messageId)` scrolls to a message (loading older history until it is found) and flashes it.
 */
const MAX_JUMP_PAGES = 40

export function MessageList({ ref, conversation, me, messages, loading, hasMore, loadingMore, onLoadMore, unreadSince, actions }) {
  const toast = useToast()
  const scroller = useRef(null)
  const topSentinel = useRef(null)
  const tracked = useRef({ count: 0, firstKey: null, lastKey: null, height: 0, nearBottom: true })
  const [farFromBottom, setFarFromBottom] = useState(false)
  const [newBelow, setNewBelow] = useState(0)
  const [highlighted, setHighlighted] = useState(null)
  const [jumpTarget, setJumpTarget] = useState(null)
  const jumpPages = useRef(0)
  const typing = useTypingNames(conversation.id)

  const rows = useMemo(() => buildRows(messages, { unreadSince, me }), [messages, unreadSince, me])

  // Keep the view where the person expects it as messages change.
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element || messages.length === 0) return
    const state = tracked.current
    const first = messages[0]
    const last = messages[messages.length - 1]
    const firstKey = first.clientId ?? first.id
    const lastKey = last.clientId ?? last.id

    if (state.count === 0) {
      // Opening the chat: the first unread message, or the newest.
      const divider = element.querySelector('[data-unread-divider]')
      element.scrollTop = divider ? Math.max(0, divider.offsetTop - 72) : element.scrollHeight
    } else if (firstKey !== state.firstKey && lastKey === state.lastKey) {
      // Older messages were added above: stay on the same message.
      element.scrollTop += element.scrollHeight - state.height
    } else if (lastKey !== state.lastKey) {
      if (state.nearBottom || last.sender?.id === me) element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
      else setNewBelow((count) => count + 1)
    }
    tracked.current = { ...state, count: messages.length, firstKey, lastKey, height: element.scrollHeight }
  }, [messages, me])

  // Someone starts typing while you are at the bottom: keep them in view.
  useEffect(() => {
    const element = scroller.current
    if (typing.length > 0 && element && tracked.current.nearBottom) element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
  }, [typing.length])

  // Reaching the top loads older messages.
  useEffect(() => {
    const target = topSentinel.current
    if (!target || !hasMore || loadingMore) return undefined
    const observer = new IntersectionObserver((entries) => entries[0].isIntersecting && onLoadMore(), {
      root: scroller.current,
      rootMargin: '240px 0px 0px 0px',
    })
    observer.observe(target)
    return () => observer.disconnect()
  }, [hasMore, loadingMore, onLoadMore, rows.length])

  function onScroll() {
    const element = scroller.current
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight
    tracked.current.nearBottom = distance < NEAR_BOTTOM_PX
    setFarFromBottom(distance > 320)
    if (distance < NEAR_BOTTOM_PX) setNewBelow(0)
  }

  const jumpToBottom = () => scroller.current.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' })

  const jump = useCallback((messageId) => {
    jumpPages.current = 0
    setJumpTarget(messageId)
  }, [])
  useImperativeHandle(ref, () => ({ jumpTo: jump }), [jump])

  // Going to a message: scroll to it if it is loaded, else load older history until it is.
  useEffect(() => {
    if (!jumpTarget || loading) return
    const target = scroller.current?.querySelector(`[data-message-id="${jumpTarget}"]`)
    if (target) {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' })
      setHighlighted(jumpTarget)
      setTimeout(() => setHighlighted((current) => (current === jumpTarget ? null : current)), 1800)
      setJumpTarget(null)
    } else if (hasMore && jumpPages.current < MAX_JUMP_PAGES) {
      if (!loadingMore) {
        jumpPages.current += 1
        onLoadMore()
      }
    } else {
      toast.info('Could not find that message', 'It may have been deleted.')
      setJumpTarget(null)
    }
  }, [jumpTarget, loading, hasMore, loadingMore, onLoadMore, rows.length, toast])

  const bubbleActions = useMemo(() => ({ ...actions, jump }), [actions, jump])

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scroller}
        onScroll={onScroll}
        role="log"
        aria-label="Messages"
        aria-live="polite"
        className="relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-page pt-4 pb-3"
      >
        {loading ? (
          <LoadingChat />
        ) : messages.length === 0 ? (
          <EmptyChat conversation={conversation} />
        ) : (
          <>
            <div ref={topSentinel} aria-hidden="true" className="h-px flex-none" />
            {loadingMore && (
              <div className="flex justify-center py-3">
                <Spinner size={18} />
              </div>
            )}
            {!hasMore && (
              <p className="px-6 pb-2 text-center text-[0.75rem] text-muted">
                {conversation.type === 'group' ? `Start of ${conversation.name}` : `Start of your chat with ${conversationTitle(conversation)}`}
              </p>
            )}
            {rows.map((row) =>
              row.type === 'day' ? (
                <div key={row.key} className="sticky top-0 z-10 flex justify-center py-2">
                  <span className="rounded-full border border-line bg-surface px-3 py-1 text-[0.71875rem] font-semibold text-ink-3 shadow-xs">
                    {row.label}
                  </span>
                </div>
              ) : row.type === 'unread' ? (
                <div key={row.key} data-unread-divider className="flex items-center gap-3 px-5 py-3">
                  <span className="h-px flex-1 bg-accent-ink" />
                  <span className="text-[0.71875rem] font-bold text-accent-ink">New messages</span>
                  <span className="h-px flex-1 bg-accent-ink" />
                </div>
              ) : (
                <MessageBubble
                  key={row.key}
                  row={row}
                  conversation={conversation}
                  me={me}
                  highlighted={highlighted === row.message.id}
                  actions={bubbleActions}
                />
              ),
            )}
            {typing.length > 0 && <TypingBubble names={typing} />}
          </>
        )}
      </div>

      {farFromBottom && (
        <button
          type="button"
          onClick={jumpToBottom}
          aria-label={newBelow > 0 ? `${newBelow} new messages, jump to latest` : 'Jump to latest message'}
          className={cn(
            'absolute right-5 bottom-4 z-20 flex h-10 cursor-pointer items-center gap-2 rounded-full border border-line bg-surface px-3.5 text-[0.8125rem] font-semibold text-ink shadow-card transition-colors hover:bg-page',
            focusRing,
          )}
        >
          {newBelow > 0 && <span className="rounded-full bg-accent px-2 py-0.5 text-[0.71875rem] text-white">{newBelow}</span>}
          <ArrowDownIcon size={16} />
          {newBelow > 0 ? 'New messages' : 'Latest'}
        </button>
      )}
    </div>
  )
}
