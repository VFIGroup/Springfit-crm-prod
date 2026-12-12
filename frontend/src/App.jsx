import { Navigate, Route, Routes } from 'react-router'
import { GuestOnly, RequireAuth, RequirePermission } from './auth/guards'
import { NAV_ITEMS } from './constants/navigation'
import { P } from './constants/permissions'
import { AppLayout } from './layouts/AppLayout'
import { AdminIndexRedirect, AdminLayout } from './pages/admin/AdminLayout'
import { IntegrationsPage } from './pages/admin/integrations/IntegrationsPage'
import { MetaCallbackPage } from './pages/admin/integrations/MetaCallbackPage'
import { ADMIN_PERMISSIONS } from './pages/admin/adminTabs'
import { TeamsPage } from './pages/admin/org/TeamsPage'
import { RolesPage } from './pages/admin/roles/RolesPage'
import { UsersPage } from './pages/admin/users/UsersPage'
import { ChangePasswordPage } from './pages/ChangePasswordPage'
import { ComingSoonPage } from './pages/ComingSoonPage'
import { DashboardPage } from './pages/dashboard/DashboardPage'
import { ForgotPasswordPage } from './pages/ForgotPasswordPage'
import { ResetPasswordPage } from './pages/ResetPasswordPage'
import { LeadsPage } from './pages/leads/LeadsPage'
import { DistributionStudioPage } from './pages/distribution/DistributionStudioPage'
import { IvrDeskPage } from './pages/ivr/IvrDeskPage'
import { LoginPage } from './pages/LoginPage'
import { NotificationsPage } from './pages/notifications/NotificationsPage'
import { NotFoundPage } from './pages/NotFoundPage'
import { PersonProfilePage } from './pages/people/PersonProfilePage'

const BUILT_PATHS = new Set(['/dashboard', '/leads', '/ivr', '/distribution', '/notifications', '/admin'])

function App() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/dashboard" replace />} />

      {/* Signed out */}
      <Route path="/login" element={<GuestOnly><LoginPage /></GuestOnly>} />
      <Route path="/forgot-password" element={<GuestOnly><ForgotPasswordPage /></GuestOnly>} />
      {/* From an email (welcome or reset). Not guest-only: the link works whoever is signed in here. */}
      <Route path="/reset-password" element={<ResetPasswordPage />} />

      {/* Signed in */}
      <Route path="/change-password" element={<RequireAuth><ChangePasswordPage /></RequireAuth>} />
      <Route element={<RequireAuth><AppLayout /></RequireAuth>}>
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/leads" element={<RequirePermission anyOf={[P.LEAD_VIEW]}><LeadsPage /></RequirePermission>} />
        <Route
          path="/ivr"
          element={
            <RequirePermission anyOf={[P.IVR_DESK_MANAGE, P.IVR_DESK_WORK]}>
              <IvrDeskPage />
            </RequirePermission>
          }
        />
        <Route
          path="/distribution"
          element={<RequirePermission anyOf={[P.LEAD_DISTRIBUTION_MANAGE]}><DistributionStudioPage /></RequirePermission>}
        />
        <Route path="/leads/distribution" element={<Navigate to="/distribution" replace />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route
          path="/people/:userId"
          element={<RequirePermission anyOf={[P.LEAD_VIEW]}><PersonProfilePage /></RequirePermission>}
        />

        <Route
          path="/admin"
          element={<RequirePermission anyOf={ADMIN_PERMISSIONS}><AdminLayout /></RequirePermission>}
        >
          <Route index element={<AdminIndexRedirect />} />
          <Route path="users" element={<RequirePermission anyOf={[P.USER_VIEW]}><UsersPage /></RequirePermission>} />
          <Route
            path="roles"
            element={
              <RequirePermission anyOf={[P.ROLE_MANAGE, P.USER_MANAGE, P.USER_VIEW]}>
                <RolesPage />
              </RequirePermission>
            }
          />
          <Route
            path="teams"
            element={
              <RequirePermission anyOf={[P.ORG_MANAGE, P.USER_MANAGE, P.USER_VIEW]}>
                <TeamsPage />
              </RequirePermission>
            }
          />
          <Route
            path="integrations"
            element={<RequirePermission anyOf={[P.INTEGRATION_MANAGE]}><IntegrationsPage /></RequirePermission>}
          />
          <Route
            path="integrations/meta/callback"
            element={<RequirePermission anyOf={[P.INTEGRATION_MANAGE]}><MetaCallbackPage /></RequirePermission>}
          />
        </Route>

        {/* Menu pages that aren't built yet show a placeholder inside the app layout */}
        {NAV_ITEMS.filter((item) => !BUILT_PATHS.has(item.path)).map((item) => (
          <Route key={item.path} path={item.path} element={<ComingSoonPage title={item.label} />} />
        ))}
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}

export default App
