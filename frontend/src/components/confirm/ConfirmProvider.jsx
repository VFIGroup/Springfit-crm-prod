import { useCallback, useState } from 'react'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { ConfirmContext } from './ConfirmContext'

/** Hosts the app's confirmation popup (see useConfirm). */
export function ConfirmProvider({ children }) {
  const [request, setRequest] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const confirm = useCallback(
    (options) =>
      new Promise((resolve) => {
        setError('')
        setBusy(false)
        // A second ask replaces the first, which counts as cancelled.
        setRequest((previous) => {
          previous?.resolve(false)
          return { ...options, resolve }
        })
      }),
    [],
  )

  function finish(outcome) {
    request?.resolve(outcome)
    setRequest(null)
    setBusy(false)
    setError('')
  }

  async function accept() {
    if (!request.action) return finish({ result: undefined })
    setBusy(true)
    setError('')
    try {
      const result = await request.action()
      finish({ result })
    } catch (err) {
      setBusy(false)
      setError(err?.message || 'Something went wrong. Try again.')
    }
  }

  return (
    <ConfirmContext value={confirm}>
      {children}
      {request && (
        <ConfirmDialog
          open
          onClose={() => !busy && finish(false)}
          onConfirm={accept}
          busy={busy}
          error={error}
          tone={request.tone ?? 'primary'}
          title={request.title}
          confirmLabel={request.confirmLabel ?? 'Confirm'}
          cancelLabel={request.cancelLabel}
        >
          {request.body}
          {request.details?.length > 0 && (
            <ul className="mt-3 flex flex-col gap-1.5 rounded-xl bg-page px-4 py-3 text-[0.84375rem] text-ink-2">
              {request.details.map((line) => (
                <li key={line} className="flex gap-2">
                  <span className="mt-2 size-1 flex-none rounded-full bg-muted" aria-hidden="true" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          )}
        </ConfirmDialog>
      )}
    </ConfirmContext>
  )
}
