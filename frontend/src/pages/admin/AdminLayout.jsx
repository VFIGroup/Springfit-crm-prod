import { Navigate, Outlet } from 'react-router'
import { useAuth } from '../../auth/useAuth'
import { NoAccess } from '../../components/NoAccess'
import { PageHeader } from '../../components/PageHeader'
import { TabNav } from '../../components/ui/TabNav'
import { ADMIN_TABS } from './adminTabs'

/** "Users and roles": page header + section tabs; the selected section renders below. */
export function AdminLayout() {
  const { canAny } = useAuth()
  const tabs = ADMIN_TABS.filter((tab) => canAny(tab.permissions))

  return (
    <>
      <PageHeader title="Users and roles" eyebrow="Who can sign in, and what each role can see and do" />
      {tabs.length > 1 && <TabNav tabs={tabs} label="Users and roles sections" />}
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
