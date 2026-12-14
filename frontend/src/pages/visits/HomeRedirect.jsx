import { Navigate } from 'react-router'
import { useAuth } from '../../auth/useAuth'
import { P } from '../../constants/permissions'

/** Permissions of people who work leads; only they see the dashboard (same list in constants/navigation.js). */
const LEAD_WORK = [P.LEAD_VIEW, P.REPORT_VIEW, P.IVR_DESK_WORK, P.IVR_DESK_MANAGE]

/**
 * Where someone starts: field executives who don't work leads on My day, managers who only oversee
 * visits on Visits, everyone else on the dashboard.
 */
function useHomePath() {
  const { can, canAny } = useAuth()
  const worksLeads = canAny(LEAD_WORK)
  if (!worksLeads && can(P.VISIT_FIELD)) return '/field'
  if (!worksLeads && canAny([P.VISIT_VIEW, P.VISIT_MANAGE])) return '/visits'
  return '/dashboard'
}

/** "/" and signing in. */
export function HomeRedirect() {
  return <Navigate to={useHomePath()} replace />
}

/** The dashboard is about leads: people who only do field visits are sent to their own start page. */
export function DashboardGate({ children }) {
  const home = useHomePath()
  return home === '/dashboard' ? children : <Navigate to={home} replace />
}
