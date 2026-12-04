import { LockIcon } from './icons'
import { Card } from './ui/Card'
import { EmptyState } from './ui/EmptyState'
import { ButtonLink } from './ui/ButtonLink'

/** Shown inside the app when the user's role doesn't allow a page. */
export function NoAccess() {
  return (
    <Card className="p-0">
      <EmptyState
        icon={LockIcon}
        title="You don't have access to this page"
        description="Your role doesn't include it. If you need it for your work, ask your CRM admin."
        action={<ButtonLink to="/dashboard">Back to dashboard</ButtonLink>}
      />
    </Card>
  )
}
