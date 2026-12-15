import { Navigate } from 'react-router'
import { homePathFor } from '../../auth/home'
import { useAuth } from '../../auth/useAuth'

/**
 * Where someone starts (auth/home.js): lead workers on the dashboard, field executives on My day,
 * managers who only oversee visits on Visits, customer service staff on their own pages.
 */
function useHomePath() {
  const { canAny } = useAuth()
  return homePathFor(canAny)
}

/** "/" and signing in. */
export function HomeRedirect() {
  return <Navigate to={useHomePath()} replace />
}

/** The dashboard is about leads: everyone else is sent to their own start page. */
export function DashboardGate({ children }) {
  const home = useHomePath()
  return home === '/dashboard' ? children : <Navigate to={home} replace />
}
