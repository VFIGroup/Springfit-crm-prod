import { Navigate, Outlet, useLocation } from 'react-router'
import { useAuth } from '../../auth/useAuth'
import { NoAccess } from '../../components/NoAccess'
import { PageHeader } from '../../components/PageHeader'
import { TabNav } from '../../components/ui/TabNav'
import { ADMIN_TABS } from './adminTabs'

const HEADERS = {
  people: { title: 'Users and roles', eyebrow: 'Who can sign in, and what each role can see and do' },
  integrations: { title: 'Integrations', eyebrow: 'Lead sources connected to the CRM' },
  activity: { title: 'Activity logs', eyebrow: 'Who did what, when and from where' },
}

/** Admin: page header + section tabs; the selected section renders below. */
export function AdminLayout() {
  const { canAny } = useAuth()
  const { pathname } = useLocation()
  const tabs = ADMIN_TABS.filter((tab) => canAny(tab.permissions))
  const header = pathname.startsWith('/admin/integrations')
    ? HEADERS.integrations
    : pathname.startsWith('/admin/activity')
      ? HEADERS.activity
      : HEADERS.people

  return (
    <>
      <PageHeader title={header.title} eyebrow={header.eyebrow} />
      {tabs.length > 1 && <TabNav tabs={tabs} label="Admin sections" />}
      <Outlet />
    </>
  )
}

/** /admin opens the first section this user is allowed to see. */
export function AdminIndexRedirect() {
  const { canAny } = useAuth()
  const firstTab = ADMIN_TABS.find((tab) => canAny(tab.permissions))
  return firstTab ? <Navigate to={firstTab.to} replace /> : <NoAccess />
}
