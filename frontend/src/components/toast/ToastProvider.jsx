import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { AlertIcon, CheckIcon, CloseIcon } from '../icons'
import { ToastContext } from './ToastContext'

const DURATION_MS = 4500

const TONES = {
  success: { icon: CheckIcon, tile: 'bg-mint text-mint-ink' },
  error: { icon: AlertIcon, tile: 'bg-rose text-rose-ink' },
}

function Toast({ toast, onDismiss }) {
  const { icon: Icon, tile } = TONES[toast.tone]
  return (
    <div
      role={toast.tone === 'error' ? 'alert' : 'status'}
      className="pointer-events-auto flex w-full items-start gap-3 rounded-control border border-line bg-surface p-3.5 shadow-card transition duration-200 ease-out starting:translate-y-2 starting:opacity-0"
    >
      <span className={cn('flex size-8 flex-none items-center justify-center rounded-xl', tile)}>
        <Icon size={17} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-1">
        <span className="text-sm font-semibold">{toast.title}</span>
        {toast.description && <span className="text-[0.8125rem] text-muted">{toast.description}</span>}
      </div>
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
        className={cn(
          'flex size-8 flex-none cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-page hover:text-ink',
          focusRing,
        )}
      >
        <CloseIcon size={16} />
      </button>
    </div>
  )
}

/** Renders notifications in the bottom-right corner (bottom on phones). Wrap the app once. */
export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([])
  const timers = useRef(new Map())
  const nextId = useRef(0)

  const dismiss = useCallback((id) => {
    clearTimeout(timers.current.get(id))
    timers.current.delete(id)
    setToasts((current) => current.filter((toast) => toast.id !== id))
  }, [])

  const show = useCallback(
    (tone, title, description) => {
      const id = ++nextId.current
      setToasts((current) => [...current.slice(-3), { id, tone, title, description }])
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), DURATION_MS),
      )
    },
    [dismiss],
  )

  // Clear pending timers if the provider ever unmounts.
  useEffect(() => {
    const pending = timers.current
    return () => pending.forEach((timer) => clearTimeout(timer))
  }, [])

  const value = useMemo(
    () => ({
      success: (title, description) => show('success', title, description),
      error: (title, description) => show('error', title, description),
    }),
    [show],
  )

  return (
    <ToastContext value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-3 bottom-3 z-60 flex flex-col items-end gap-2.5 sm:inset-x-auto sm:right-5 sm:bottom-5 sm:w-95"
      >
        {toasts.map((toast) => (
          <Toast key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext>
  )
}
