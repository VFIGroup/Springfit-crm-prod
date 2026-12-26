import { Alert } from './Alert'
import { Button } from './Button'
import { Dialog } from './Dialog'

/**
 * "Are you sure?" for actions with consequences.
 *
 *   <ConfirmDialog open={…} onClose={…} onConfirm={save} busy={mutation.isPending}
 *     title="Deactivate Ravi?" confirmLabel="Deactivate" tone="danger">
 *     They'll be signed out everywhere right away.
 *   </ConfirmDialog>
 */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
  busy = false,
  error,
  children,
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      busy={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button variant={tone === 'danger' ? 'danger' : 'primary'} onClick={onConfirm} loading={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="text-[0.90625rem] leading-relaxed text-ink-2">{children}</div>
        {error && <Alert>{error}</Alert>}
      </div>
    </Dialog>
  )
}
