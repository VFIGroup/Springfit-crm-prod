import { Navigate, useLocation } from 'react-router'
import { FullPageLoader } from '../components/FullPageLoader'
import { NoAccess } from '../components/NoAccess'
import { useAuth } from './useAuth'

const CHANGE_PASSWORD_PATH = '/change-password'

/**
 * Only for signed-in users. Others go to /login (and come back here after signing in).
 * Users still on a temporary password are sent to set their own first.
 */
export function RequireAuth({ children }) {
  const { status, user } = useAuth()
  const location = useLocation()

  if (status === 'loading') return <FullPageLoader />
  if (status === 'unauthenticated') return <Navigate to="/login" replace state={{ from: location }} />
  if (user.mustChangePassword && location.pathname !== CHANGE_PASSWORD_PATH) {
    return <Navigate to={CHANGE_PASSWORD_PATH} replace />
  }
  return children
}

/** Only for signed-out users (the login screen). Signed-in users go to where they were heading. */
export function GuestOnly({ children }) {
  const { status } = useAuth()
  const location = useLocation()

  if (status === 'loading') return <FullPageLoader />
  if (status === 'authenticated') {
    return <Navigate to={location.state?.from?.pathname ?? '/dashboard'} replace />
  }
  return children
}

/** Shows the page only if the user has at least one of `anyOf`; otherwise a "no access" message. */
export function RequirePermission({ anyOf, children }) {
  const { canAny } = useAuth()
  return canAny(anyOf) ? children : <NoAccess />
}
