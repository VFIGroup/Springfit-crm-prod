import { useContext } from 'react'
import { AuthContext } from './AuthContext'

/**
 * Signed-in state and actions:
 *   const { status, user, can, login, logout, changePassword } = useAuth()
 *
 * `status`: 'loading' (restoring the session) | 'authenticated' | 'unauthenticated'
 * `can('user.manage')`: whether the user's role has that permission. Use it to hide buttons
 * and menu items; the server enforces permissions regardless.
 */
export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>')
  return context
}
