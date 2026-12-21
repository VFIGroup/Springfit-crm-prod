import { useLocation } from 'react-router'
import { useMetaIntegration } from '../api/integrations'
import { useAuth } from '../auth/useAuth'
import { P } from '../constants/permissions'
import { problemLine, statusInfo } from '../pages/admin/integrations/metaStatus'
import { AlertIcon } from './icons'
import { Alert } from './ui/Alert'
import { TextLink } from './ui/TextLink'

/**
 * Banner for integration admins when a connected Facebook page stops delivering leads
 * (sign-in expired, or the page owner blocked our leads access). Shown on every screen except
 * Integrations itself, which shows the details.
 */
export function IntegrationAlerts() {
  const { can } = useAuth()
  const { pathname } = useLocation()
  const allowed = can(P.INTEGRATION_MANAGE)
  const { data } = useMetaIntegration({ enabled: allowed })
  if (!allowed || pathname.startsWith('/developer/integrations')) return null

  const problems = (data?.pages ?? []).filter((page) => page.status !== 'active')
  if (problems.length === 0) return null

  return (
    <div className="flex flex-col gap-2">
      {problems.map((page) => (
        <Alert
          key={page.pageId}
          tone={page.status === 'needs_reconnect' ? 'error' : 'warning'}
          className="flex flex-wrap items-start gap-x-3 gap-y-1"
        >
          <AlertIcon size={18} className="mt-0.5 flex-none" />
          <span className="min-w-0 flex-1">
            <b>
              {page.pageName ?? `Page ${page.pageId}`}: {statusInfo(page.status).label.toLowerCase()}.
            </b>{' '}
            {page.heldLeads > 0 && <>{page.heldLeads} lead{page.heldLeads === 1 ? '' : 's'} waiting. </>}
            <span className="font-mono text-xs break-all opacity-90">{problemLine(page.problem)}</span>
          </span>
          <TextLink to="/developer/integrations" className="text-current underline">
            Fix it
          </TextLink>
        </Alert>
      ))}
    </div>
  )
}
