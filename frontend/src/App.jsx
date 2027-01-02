import { Suspense, lazy } from 'react'
import { Navigate, Route, Routes } from 'react-router'
import { Skeleton } from './components/ui/Skeleton'
import { GuestOnly, RequireAuth, RequirePermission } from './auth/guards'
import { NAV_ITEMS } from './constants/navigation'
import { P } from './constants/permissions'
import { AppLayout } from './layouts/AppLayout'
import { AdminIndexRedirect, AdminLayout } from './pages/admin/AdminLayout'
import { ActivityPage } from './pages/admin/activity/ActivityPage'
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
import { EmailPreferencesPage } from './pages/EmailPreferencesPage'
import { ResetPasswordPage } from './pages/ResetPasswordPage'
import { LeadsPage } from './pages/leads/LeadsPage'
import { MyCustomersPage } from './pages/leads/MyCustomersPage'
import { DistributionStudioPage } from './pages/distribution/DistributionStudioPage'
import { IvrDeskPage } from './pages/ivr/IvrDeskPage'
import { WhatsAppAiPage } from './pages/whatsapp/WhatsAppAiPage'
import { FreshStartPage } from './pages/developer/FreshStartPage'
import { BackupsPage } from './pages/developer/BackupsPage'
import { FeedbackInboxPage } from './pages/developer/FeedbackInboxPage'
import { HelpContentPage } from './pages/developer/HelpContentPage'
import { EmailsPage } from './pages/developer/EmailsPage'
import { HelpPage } from './pages/help/HelpPage'
import { WhatsAppInboxPage } from './pages/whatsapp/WhatsAppInboxPage'
import { TemplateEditorPage } from './pages/whatsapp/TemplateEditorPage'
import { WhatsAppTemplatesPage } from './pages/whatsapp/WhatsAppTemplatesPage'
import { LoginPage } from './pages/LoginPage'
import { NotificationsPage } from './pages/notifications/NotificationsPage'
import { NotFoundPage } from './pages/NotFoundPage'
import { PersonProfilePage } from './pages/people/PersonProfilePage'
import { DashboardGate, HomeRedirect } from './pages/visits/HomeRedirect'

// Field-visit pages (and the map library) load only when someone opens them.
const visitPage = (name) => lazy(() => import('./pages/visits/routes').then((module) => ({ default: module[name] })))
const BeatPlanEditorPage = visitPage('BeatPlanEditorPage')
const BeatPlansPage = visitPage('BeatPlansPage')
const DealersPage = visitPage('DealersPage')
const FieldVisitPage = visitPage('FieldVisitPage')
const MyDayPage = visitPage('MyDayPage')
const TicketVisitsPage = visitPage('TicketVisitsPage')
const TicketVisitPage = visitPage('TicketVisitPage')
const TeamMapPage = visitPage('TeamMapPage')
const TravelPlansPage = visitPage('TravelPlansPage')
const VisitsPage = visitPage('VisitsPage')

// Account management pages, also loaded only when opened.
const servicePage = (name) => lazy(() => import('./pages/service/routes').then((module) => ({ default: module[name] })))
const campaignPage = (name) =>
  lazy(() => import('./pages/whatsapp/campaigns/routes').then((module) => ({ default: module[name] })))
const CampaignsPage = campaignPage('CampaignsPage')
const CampaignWizardPage = campaignPage('CampaignWizardPage')
const CampaignDetailPage = campaignPage('CampaignDetailPage')
const automationPage = (name) =>
  lazy(() => import('./pages/whatsapp/automations/routes').then((module) => ({ default: module[name] })))
const AutomationsPage = automationPage('AutomationsPage')
const AutomationBuilderPage = automationPage('AutomationBuilderPage')
const AutomationDetailPage = automationPage('AutomationDetailPage')
const MessagesPage = lazy(() => import('./pages/messages/routes').then((module) => ({ default: module.MessagesPage })))
const CustomerImportPage = servicePage('CustomerImportPage')
const CustomerPage = servicePage('CustomerPage')
const CustomersPage = servicePage('CustomersPage')
const ProductsPage = servicePage('ProductsPage')
const WarrantiesPage = servicePage('WarrantiesPage')
const TicketsPage = servicePage('TicketsPage')
const TicketPage = servicePage('TicketPage')
const NewTicketPage = servicePage('NewTicketPage')
const audiencePage = (name) => lazy(() => import('./pages/whatsapp/audience/routes').then((module) => ({ default: module[name] })))
const AudiencePage = audiencePage('AudiencePage')
const SegmentBuilderPage = audiencePage('SegmentBuilderPage')
const WhatsAppSettingsPage = lazy(() =>
  import('./pages/whatsapp/settings/routes').then((module) => ({ default: module.WhatsAppSettingsPage })),
)

const AiCallsPage = lazy(() => import('./pages/ai-calls/AiCallsPage').then((module) => ({ default: module.AiCallsPage })))

function VisitRoute({ anyOf, children }) {
  return (
    <RequirePermission anyOf={anyOf}>
      <Suspense
        fallback={
          <div className="flex flex-col gap-4" aria-busy="true">
            <Skeleton className="h-10 w-56" />
            <Skeleton className="h-72 rounded-2xl" />
          </div>
        }
      >
        {children}
      </Suspense>
    </RequirePermission>
  )
}

/** A lazy page open to everyone signed in (no permission needed). */
function OpenRoute({ children }) {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col gap-4" aria-busy="true">
          <Skeleton className="h-10 w-56" />
          <Skeleton className="h-72 rounded-2xl" />
        </div>
      }
    >
      {children}
    </Suspense>
  )
}

const BUILT_PATHS = new Set([
  '/developer/integrations',
  '/dashboard',
  '/leads',
  '/ivr',
  '/ai-calls',
  '/distribution',
  '/notifications',
  '/messages',
  '/admin',
  '/admin/activity',
  '/field',
  '/field/tickets',
  '/visits',
  '/visits/map',
  '/visits/travel-plans',
  '/dealers',
  '/beat-plans',
  '/customers',
  '/warranties',
  '/products',
  '/tickets',
])

const VISIT_ANY = [P.VISIT_FIELD, P.VISIT_VIEW, P.VISIT_MANAGE]
const VISIT_VIEWERS = [P.VISIT_VIEW, P.VISIT_MANAGE]
const CUSTOMER_READERS = [P.CUSTOMER_VIEW, P.CUSTOMER_MANAGE, P.SERVICE_WORK, P.SERVICE_MANAGE, P.CLAIM_APPROVE, P.CLAIM_APPROVE_GOODWILL]
const TICKET_WORKERS = [P.SERVICE_WORK, P.SERVICE_MANAGE]

function App() {
  return (
    <Routes>
      <Route path="/" element={<RequireAuth><HomeRedirect /></RequireAuth>} />

      {/* Signed out */}
      <Route path="/login" element={<GuestOnly><LoginPage /></GuestOnly>} />
      <Route path="/forgot-password" element={<GuestOnly><ForgotPasswordPage /></GuestOnly>} />
      {/* From an email (welcome or reset). Not guest-only: the link works whoever is signed in here. */}
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      {/* From a customer email ("Stop these emails"). Public: customers have no account. */}
      <Route path="/email-preferences" element={<EmailPreferencesPage />} />

      {/* Signed in */}
      <Route path="/change-password" element={<RequireAuth><ChangePasswordPage /></RequireAuth>} />
      <Route element={<RequireAuth><AppLayout /></RequireAuth>}>
        <Route path="/dashboard" element={<DashboardGate><DashboardPage /></DashboardGate>} />
        <Route path="/leads" element={<RequirePermission anyOf={[P.LEAD_VIEW]}><LeadsPage /></RequirePermission>} />
        <Route path="/my-customers" element={<RequirePermission anyOf={[P.LEAD_VIEW]}><MyCustomersPage /></RequirePermission>} />
        <Route
          path="/ivr"
          element={
            <RequirePermission anyOf={[P.IVR_DESK_MANAGE, P.IVR_DESK_WORK]}>
              <IvrDeskPage />
            </RequirePermission>
          }
        />
        <Route path="/messages" element={<OpenRoute><MessagesPage /></OpenRoute>} />
        <Route path="/messages/:id" element={<OpenRoute><MessagesPage /></OpenRoute>} />
        <Route path="/ai-calls" element={<VisitRoute anyOf={[P.AI_CALL_MANAGE]}><AiCallsPage /></VisitRoute>} />
        <Route path="/whatsapp" element={<RequirePermission anyOf={[P.LEAD_VIEW]}><WhatsAppInboxPage /></RequirePermission>} />
        <Route path="/whatsapp/templates" element={<RequirePermission anyOf={[P.WHATSAPP_MANAGE, P.WHATSAPP_TEMPLATES]}><WhatsAppTemplatesPage /></RequirePermission>} />
        <Route path="/whatsapp/templates/new" element={<RequirePermission anyOf={[P.WHATSAPP_TEMPLATES]}><TemplateEditorPage /></RequirePermission>} />
        <Route path="/whatsapp/templates/drafts/:draftId" element={<RequirePermission anyOf={[P.WHATSAPP_TEMPLATES]}><TemplateEditorPage /></RequirePermission>} />
        <Route path="/whatsapp/ai" element={<RequirePermission anyOf={[P.AI_MANAGE]}><WhatsAppAiPage /></RequirePermission>} />
        <Route path="/whatsapp/settings" element={<VisitRoute anyOf={[P.WHATSAPP_HISTORY_IMPORT]}><WhatsAppSettingsPage /></VisitRoute>} />
        <Route path="/whatsapp/audience" element={<VisitRoute anyOf={[P.AUDIENCE_VIEW]}><AudiencePage /></VisitRoute>} />
        <Route path="/whatsapp/audience/segments/new" element={<VisitRoute anyOf={[P.AUDIENCE_SEGMENT_CREATE]}><SegmentBuilderPage /></VisitRoute>} />
        <Route path="/whatsapp/audience/segments/:id" element={<VisitRoute anyOf={[P.AUDIENCE_VIEW]}><SegmentBuilderPage /></VisitRoute>} />
        <Route path="/whatsapp/campaigns" element={<VisitRoute anyOf={[P.CAMPAIGN_VIEW]}><CampaignsPage /></VisitRoute>} />
        <Route path="/whatsapp/campaigns/new" element={<VisitRoute anyOf={[P.CAMPAIGN_CREATE]}><CampaignWizardPage /></VisitRoute>} />
        <Route path="/whatsapp/campaigns/:id" element={<VisitRoute anyOf={[P.CAMPAIGN_VIEW]}><CampaignDetailPage /></VisitRoute>} />
        <Route path="/whatsapp/campaigns/:id/edit" element={<VisitRoute anyOf={[P.CAMPAIGN_CREATE]}><CampaignWizardPage /></VisitRoute>} />
        <Route path="/whatsapp/automations" element={<VisitRoute anyOf={[P.AUTOMATION_VIEW]}><AutomationsPage /></VisitRoute>} />
        <Route path="/whatsapp/automations/new" element={<VisitRoute anyOf={[P.AUTOMATION_CREATE]}><AutomationBuilderPage /></VisitRoute>} />
        <Route path="/whatsapp/automations/:id" element={<VisitRoute anyOf={[P.AUTOMATION_VIEW]}><AutomationDetailPage /></VisitRoute>} />
        <Route path="/whatsapp/automations/:id/edit" element={<VisitRoute anyOf={[P.AUTOMATION_CREATE]}><AutomationBuilderPage /></VisitRoute>} />
        <Route path="/developer/fresh-start" element={<RequirePermission anyOf={[P.LEAD_FRESH_START]}><FreshStartPage /></RequirePermission>} />
        <Route path="/developer/emails" element={<RequirePermission anyOf={[P.WELCOME_SEND]}><EmailsPage /></RequirePermission>} />
        <Route path="/developer/emails/welcome" element={<RequirePermission anyOf={[P.WELCOME_SEND]}><EmailsPage tab="welcome" /></RequirePermission>} />
        <Route path="/developer/welcome-email" element={<Navigate to="/developer/emails/welcome" replace />} />
        <Route path="/developer/feedback" element={<RequirePermission anyOf={[P.FEEDBACK_MANAGE]}><FeedbackInboxPage /></RequirePermission>} />
        <Route path="/developer/backups" element={<RequirePermission anyOf={[P.INTEGRATION_MANAGE]}><BackupsPage /></RequirePermission>} />
        <Route path="/developer/integrations" element={<RequirePermission anyOf={[P.INTEGRATION_MANAGE]}><IntegrationsPage /></RequirePermission>} />
        {/* The old address (bookmarks, Shopify installs) goes to the new one, query kept. */}
        <Route path="/admin/integrations" element={<Navigate to={{ pathname: '/developer/integrations', search: window.location.search }} replace />} />
        {/* Facebook Login sends people back here: the address is registered in the Meta app, so it stays. */}
        <Route path="/admin/integrations/meta/callback" element={<RequirePermission anyOf={[P.INTEGRATION_MANAGE]}><MetaCallbackPage /></RequirePermission>} />
        <Route path="/developer/help-content" element={<RequirePermission anyOf={[P.FEEDBACK_MANAGE]}><HelpContentPage /></RequirePermission>} />
        <Route path="/help" element={<HelpPage />} />
        <Route
          path="/distribution"
          element={<RequirePermission anyOf={[P.LEAD_DISTRIBUTION_MANAGE]}><DistributionStudioPage /></RequirePermission>}
        />
        <Route path="/leads/distribution" element={<Navigate to="/distribution" replace />} />
        <Route path="/field" element={<VisitRoute anyOf={[P.VISIT_FIELD]}><MyDayPage /></VisitRoute>} />
        <Route
          path="/field/visits/:visitId"
          element={<VisitRoute anyOf={[P.VISIT_FIELD]}><FieldVisitPage /></VisitRoute>}
        />
        <Route path="/field/tickets" element={<VisitRoute anyOf={[P.VISIT_FIELD]}><TicketVisitsPage /></VisitRoute>} />
        <Route
          path="/field/tickets/:visitId"
          element={<VisitRoute anyOf={[P.VISIT_FIELD]}><TicketVisitPage /></VisitRoute>}
        />
        <Route path="/visits" element={<VisitRoute anyOf={VISIT_VIEWERS}><VisitsPage /></VisitRoute>} />
        <Route path="/visits/map" element={<VisitRoute anyOf={VISIT_VIEWERS}><TeamMapPage /></VisitRoute>} />
        <Route path="/visits/travel-plans" element={<VisitRoute anyOf={[P.VISIT_MANAGE]}><TravelPlansPage /></VisitRoute>} />
        <Route path="/dealers" element={<VisitRoute anyOf={VISIT_ANY}><DealersPage /></VisitRoute>} />
        <Route path="/beat-plans" element={<VisitRoute anyOf={VISIT_ANY}><BeatPlansPage /></VisitRoute>} />
        <Route
          path="/beat-plans/:planId"
          element={<VisitRoute anyOf={VISIT_ANY}><BeatPlanEditorPage /></VisitRoute>}
        />
        <Route path="/tickets" element={<VisitRoute anyOf={TICKET_WORKERS}><TicketsPage /></VisitRoute>} />
        <Route path="/tickets/new" element={<VisitRoute anyOf={TICKET_WORKERS}><NewTicketPage /></VisitRoute>} />
        <Route path="/tickets/:ticketId" element={<VisitRoute anyOf={TICKET_WORKERS}><TicketPage /></VisitRoute>} />
        <Route path="/customers" element={<VisitRoute anyOf={CUSTOMER_READERS}><CustomersPage /></VisitRoute>} />
        <Route path="/customers/import" element={<VisitRoute anyOf={[P.CUSTOMER_MANAGE]}><CustomerImportPage /></VisitRoute>} />
        <Route path="/customers/:customerId" element={<VisitRoute anyOf={CUSTOMER_READERS}><CustomerPage /></VisitRoute>} />
        <Route path="/warranties" element={<VisitRoute anyOf={CUSTOMER_READERS}><WarrantiesPage /></VisitRoute>} />
        <Route path="/products" element={<VisitRoute anyOf={CUSTOMER_READERS}><ProductsPage /></VisitRoute>} />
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
            path="activity"
            element={<RequirePermission anyOf={[P.AUDIT_VIEW]}><ActivityPage /></RequirePermission>}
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
