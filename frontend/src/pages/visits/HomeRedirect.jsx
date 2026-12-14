import { Navigate } from 'react-router'
import { useAuth } from '../../auth/useAuth'
import { P } from '../../constants/permissions'

/**
 * Where "/" (and signing in) goes: field executives who don't work leads start on My day;
 * managers who only oversee visits start on Visits; everyone else on the dashboard.
 */
export function HomeRedirect() {
  const { can, canAny } = useAuth()
  const worksLeads = canAny([P.LEAD_VIEW, P.REPORT_VIEW, P.IVR_DESK_WORK, P.IVR_DESK_MANAGE])
  if (!worksLeads && can(P.VISIT_FIELD)) return <Navigate to="/field" replace />
  if (!worksLeads && canAny([P.VISIT_VIEW, P.VISIT_MANAGE])) return <Navigate to="/visits" replace />
  return <Navigate to="/dashboard" replace />
}
