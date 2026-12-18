import { useImperativeHandle, useRef, useState } from 'react'
import { useRewrite, useRewriteStatus } from '../../api/chat'
import { CheckIcon, RefreshIcon, SparkleIcon } from '../../components/icons'
import { Button } from '../../components/ui/Button'
import { Popover } from '../../components/ui/Popover'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

/**
 * ✨ in the composer: sends the draft to the AI and shows a corrected or improved version to
 * accept or ignore. Pressing it runs "Improve" at once; the chips try other styles on the same
 * draft. The draft is only sent when this is pressed, and nothing changes until "Use this".
 *
 * `ref.toggle()` opens or closes it (for the keyboard shortcut). `onApply(text)` gets the result.
 */
export function AiAssist({ ref, text, onApply }) {
  const status = useRewriteStatus()
  const rewrite = useRewrite()
  const button = useRef(null)
  const latest = useRef(0) // a slow answer must not replace a newer one
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState('improve')
  const [source, setSource] = useState('')
  const [result, setResult] = useState(null)
  const [failure, setFailure] = useState(null)

  const draft = text.trim()

  function run(nextMode, sourceText) {
    const ticket = (latest.current += 1)
    setMode(nextMode)
    setSource(sourceText)
    setResult(null)
    setFailure(null)
    rewrite.mutate(
      { text: sourceText, mode: nextMode },
      {
        onSuccess: (data) => ticket === latest.current && setResult(data),
        onError: (error) => ticket === latest.current && setFailure(error.message || 'Something went wrong. Try again.'),
      },
    )
  }

  function toggle() {
    if (open) return setOpen(false)
    setOpen(true)
    if (draft) run('improve', draft)
    else {
      setResult(null)
      setFailure(null)
    }
  }
  useImperativeHandle(ref, () => ({ toggle }))

  if (!status.data?.available) return null
  const loading = rewrite.isPending
  const stale = Boolean(result) && source !== draft

  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={toggle}
        aria-label="Improve my message with AI"
        aria-expanded={open}
        title="Fix or improve your message with AI (Ctrl+Shift+E)"
        className={cn(
          'mb-1 flex size-9 flex-none cursor-pointer items-center justify-center rounded-full text-accent-ink transition-colors hover:bg-accent-tint',
          open && 'bg-accent-tint',
          focusRing,
        )}
      >
        <SparkleIcon size={19} />
      </button>
      <Popover anchorRef={button} open={open} onClose={() => setOpen(false)} placement="top-end" className="w-[23rem] max-w-[calc(100vw-1.5rem)]">
        <div className="flex flex-col gap-3 p-4">
          <div className="flex items-center gap-2 text-[0.875rem] font-bold">
            <span className="flex size-7 items-center justify-center rounded-lg bg-lavender text-lavender-ink">
              <SparkleIcon size={15} />
            </span>
            Improve your message
          </div>

          {!draft ? (
            <p className="rounded-xl bg-page px-3.5 py-3 text-[0.84375rem] text-ink-3">Write your message first. Then ✨ can fix spelling and grammar, or change the tone.</p>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Style">
                {status.data.modes.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="radio"
                    aria-checked={mode === item.key}
                    disabled={loading}
                    onClick={() => run(item.key, draft)}
                    className={cn(
                      'h-8 cursor-pointer rounded-full px-3 text-[0.78125rem] font-semibold transition-colors disabled:cursor-wait',
                      mode === item.key ? 'bg-accent text-white' : 'bg-page text-ink-2 hover:bg-line-soft',
                      focusRing,
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="min-h-20 rounded-xl border border-line bg-field p-3.5 text-[0.875rem] leading-relaxed" aria-live="polite" aria-busy={loading}>
                {loading ? (
                  <div className="flex flex-col gap-2" aria-label="Writing">
                    <Skeleton className="h-3.5 w-full" />
                    <Skeleton className="h-3.5 w-11/12" />
                    <Skeleton className="h-3.5 w-2/3" />
                  </div>
                ) : failure ? (
                  <p className="text-rose-ink">{failure}</p>
                ) : result ? (
                  result.unchanged ? (
                    <p className="flex items-center gap-2 text-mint-ink">
                      <CheckIcon size={16} /> Looks good already. Nothing to change.
                    </p>
                  ) : (
                    <p className="max-h-48 overflow-y-auto break-words whitespace-pre-wrap">{result.text}</p>
                  )
                ) : null}
              </div>

              {stale && !loading && <p className="text-[0.75rem] text-sun-ink">You changed your message after this. Try again to update it.</p>}

              <div className="flex items-center justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
                  Close
                </Button>
                <Button variant="secondary" size="sm" disabled={loading} onClick={() => run(mode, draft)}>
                  <RefreshIcon size={15} />
                  {failure || stale ? 'Try again' : 'Another version'}
                </Button>
                <Button
                  size="sm"
                  disabled={loading || !result || result.unchanged || stale}
                  onClick={() => {
                    onApply(result.text)
                    setOpen(false)
                  }}
                >
                  Use this
                </Button>
              </div>
            </>
          )}
          <p className="text-[0.6875rem] leading-snug text-muted">Your message is sent to an AI service only when you use ✨. Check the result before you send it.</p>
        </div>
      </Popover>
    </>
  )
}
