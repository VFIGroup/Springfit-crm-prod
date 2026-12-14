import { useState } from 'react'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { Textarea } from '../../components/ui/Textarea'

/**
 * Asks for a short reason or comment, then runs `onSubmit(text)` (async). Errors stay in the
 * dialog so the person can fix and retry. Used to cancel visits and to send plans back.
 */
export function ReasonDialog({
  open,
  title,
  description,
  label = 'Reason',
  placeholder,
  confirmLabel = 'Save',
  tone = 'danger',
  required = true,
  suggestions = [],
  onSubmit,
  onClose,
}) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState(null)

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setProblem(null)
    try {
      await onSubmit(text.trim())
      onClose()
    } catch (error) {
      setProblem(error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title={title}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Back
          </Button>
          <Button type="submit" form="reason-form" variant={tone === 'danger' ? 'danger' : 'primary'} loading={busy} disabled={required && text.trim().length < 2}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form id="reason-form" onSubmit={submit} className="flex flex-col gap-3">
        {description && <p className="text-[0.875rem] text-ink-2">{description}</p>}
        {suggestions.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {suggestions.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                onClick={() => setText(suggestion)}
                className="cursor-pointer rounded-full border border-line px-3 py-1 text-[0.78125rem] font-medium text-ink-2 hover:bg-page"
              >
                {suggestion}
              </button>
            ))}
          </div>
        )}
        <label className="flex flex-col gap-1.5">
          <span className="text-[0.84375rem] font-semibold">{label}</span>
          <Textarea data-autofocus rows={3} value={text} maxLength={300} placeholder={placeholder} onChange={(event) => setText(event.target.value)} />
        </label>
        {problem && <Alert>{problem}</Alert>}
      </form>
    </Dialog>
  )
}
