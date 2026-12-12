import { useContext } from 'react'
import { ConfirmContext } from './ConfirmContext'

/**
 * Ask before doing something with consequences. One look for every confirmation in the app.
 *
 *   const confirm = useConfirm()
 *   const done = await confirm({
 *     title: 'Remove Ravi from Springfit Sales?',
 *     body: 'He stops getting this team’s leads.',
 *     confirmLabel: 'Remove',
 *     tone: 'danger',                                   // red button for destructive actions
 *     action: () => updateUser.mutateAsync({ ... }),   // optional: runs inside the popup
 *   })
 *   if (!done) return                                   // cancelled
 *   toast.success('Removed')                            // done.result = what `action` returned
 *
 * With `action`, the popup shows a spinner while it runs and keeps the error inside the popup
 * (the person can retry or cancel), so callers only handle success.
 */
export function useConfirm() {
  const confirm = useContext(ConfirmContext)
  if (!confirm) throw new Error('useConfirm must be used inside <ConfirmProvider>')
  return confirm
}
