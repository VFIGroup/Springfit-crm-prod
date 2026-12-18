import { useEffect, useState } from 'react'
import { useChatSearch } from '../../api/chat'
import { ChevronLeftIcon, SearchIcon } from '../../components/icons'
import { Skeleton } from '../../components/ui/Skeleton'
import { useDebouncedValue } from '../../hooks/useDebouncedValue'
import { cn } from '../../lib/cn'
import { formatDateTime } from '../../lib/format'
import { focusRing } from '../../lib/styles'
import { previewFor } from './chatFormat'

/** The matching part of a line in bold, so people see why it was found. */
function Snippet({ text, query }) {
  const clean = text.replace(/\s+/g, ' ')
  const at = clean.toLowerCase().indexOf(query.toLowerCase())
  if (at < 0) return clean.slice(0, 140)
  const start = Math.max(0, at - 40)
  return (
    <>
      {start > 0 && '…'}
      {clean.slice(start, at)}
      <mark className="rounded bg-accent-tint px-0.5 font-semibold text-accent-ink">{clean.slice(at, at + query.length)}</mark>
      {clean.slice(at + query.length, at + query.length + 100)}
    </>
  )
}

/**
 * Search inside one chat. It takes the place of the chat header; choosing a result calls
 * `onPick(message)` (the chat scrolls to it) and keeps the results open for the next one.
 */
export function ChatSearch({ conversation, me, onPick, onClose }) {
  const [text, setText] = useState('')
  const query = useDebouncedValue(text.trim(), 250)
  const results = useChatSearch(conversation.id, query)
  const searching = query.length >= 2
  const found = searching ? (results.data ?? []) : []

  useEffect(() => {
    const onKey = (event) => event.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="relative z-30 flex-none border-b border-line bg-surface">
      <div className="flex items-center gap-2 px-3 py-3 sm:px-5">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close search"
          className={cn('flex size-9 flex-none cursor-pointer items-center justify-center rounded-full text-ink-2 hover:bg-page', focusRing)}
        >
          <ChevronLeftIcon size={20} />
        </button>
        <label className="flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-control border border-field-line bg-field px-3.5 text-muted focus-within:border-focus focus-within:bg-surface focus-within:ring-3 focus-within:ring-focus-ring">
          <SearchIcon size={17} />
          <span className="sr-only">Search in this chat</span>
          <input
            autoFocus
            type="search"
            value={text}
            maxLength={80}
            onChange={(event) => setText(event.target.value)}
            placeholder="Search in this chat"
            className="min-w-0 flex-1 bg-transparent text-[0.875rem] text-ink outline-none placeholder:text-muted"
          />
        </label>
      </div>

      {text.trim() !== '' && (
        <div className="max-h-[min(22rem,50dvh)] overflow-y-auto border-t border-line-soft" aria-live="polite">
          {!searching ? (
            <p className="px-5 py-5 text-center text-[0.84375rem] text-muted">Type at least two letters.</p>
          ) : results.isLoading ? (
            <div className="flex flex-col gap-3 px-5 py-4" aria-busy="true">
              {[0, 1, 2].map((index) => (
                <Skeleton key={index} className="h-10 w-full" />
              ))}
            </div>
          ) : results.isError ? (
            <p role="alert" className="px-5 py-5 text-center text-[0.84375rem] text-rose-ink">
              Search did not work. Try again.
            </p>
          ) : found.length === 0 ? (
            <p className="px-5 py-5 text-center text-[0.84375rem] text-muted">No messages with “{query}”.</p>
          ) : (
            <ul>
              <li className="px-5 pt-2.5 pb-1 text-[0.71875rem] font-semibold tracking-wide text-muted uppercase">
                {found.length} {found.length === 1 ? 'message' : 'messages'}, newest first
              </li>
              {found.map((message) => (
                <li key={message.id}>
                  <button
                    type="button"
                    onClick={() => onPick(message)}
                    className={cn('flex w-full cursor-pointer flex-col gap-0.5 px-5 py-2.5 text-left transition-colors hover:bg-page', focusRing)}
                  >
                    <span className="flex items-baseline justify-between gap-3 text-[0.75rem]">
                      <span className="truncate font-semibold text-ink-2">{message.sender?.id === me ? 'You' : (message.sender?.name ?? 'Someone')}</span>
                      <time dateTime={message.createdAt} className="flex-none text-muted">
                        {formatDateTime(message.createdAt)}
                      </time>
                    </span>
                    <span className="line-clamp-2 text-[0.84375rem] break-words text-ink">
                      <Snippet text={message.text || previewFor(message)} query={query} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
