import { PageHeader } from '../../components/PageHeader'
import { TabNav } from '../../components/ui/TabNav'
import { AnnouncementsPanel } from './AnnouncementsPanel'
import { WelcomeEmailPage } from './WelcomeEmailPage'

const TABS = [
  { to: '/developer/emails', label: 'Announcements', end: true },
  { to: '/developer/emails/welcome', label: 'Welcome email' },
]

/**
 * Developer → Emails: announcements to staff (updates, rollouts) and the welcome email.
 * tab: 'announcements' | 'welcome'
 */
export function EmailsPage({ tab = 'announcements' }) {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Emails" eyebrow="Developer" />
      <TabNav tabs={TABS} label="Email types" />
      {tab === 'welcome' ? <WelcomeEmailPage embedded /> : <AnnouncementsPanel />}
    </div>
  )
}
