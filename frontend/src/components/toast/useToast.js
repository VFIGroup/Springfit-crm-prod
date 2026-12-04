import { useContext } from 'react'
import { ToastContext } from './ToastContext'

/**
 * Show a short notification in the corner:
 *   const toast = useToast()
 *   toast.success('User created')
 *   toast.error('Could not save', 'The server is unreachable.')
 */
export function useToast() {
  const context = useContext(ToastContext)
  if (!context) throw new Error('useToast must be used inside <ToastProvider>')
  return context
}
