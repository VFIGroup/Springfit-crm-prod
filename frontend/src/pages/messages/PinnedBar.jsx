import { useState } from 'react'
import { PinIcon } from '../../components/icons'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { previewFor } from './chatFormat'

/**
 * A slim bar under the chat header showing a pinned message. Clicking it scrolls to that
 * message and moves on to the next pin, so every pin is a click away.
 */
export function PinnedBar({ pinned, me, onJump }) {
  const [index, setIndex] = useState(0)
  const count = pinned.length
  if (count === 0) return null
  // Pins come and go, so the position wraps instead of being kept valid by hand.
  const position = index % count
  const current = pinned[position]
  const who = current.sender?.id === me ? 'You' : (current.sender?.name ?? 'Someone')

  return (
    <button
      type="button"
      onClick={() => {
        onJump(current)
        setIndex((position + 1) % count)
      }}
      aria-label={`Pinned message ${position + 1} of ${count}: ${who}, ${previewFor(current)}. Go to message`}
      className={cn(
        'flex w-full flex-none cursor-pointer items-center gap-3 border-b border-line bg-surface px-3 py-2 text-left transition-colors hover:bg-page sm:px-5',
        focusRing,
      )}
    >
      <span className="flex size-8 flex-none items-center justify-center rounded-full bg-accent-tint text-accent-ink">
        <PinIcon size={16} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-[0.71875rem] font-semibold text-accent-ink">{count > 1 ? `Pinned message ${position + 1} of ${count}` : 'Pinned message'}</span>
        <span className="truncate text-[0.8125rem] text-ink-2">
          <span className="font-semibold">{who}:</span> {previewFor(current)}
        </span>
      </span>
    </button>
  )
}
