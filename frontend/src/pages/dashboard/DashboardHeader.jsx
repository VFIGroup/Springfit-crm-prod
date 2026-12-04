import { PlusIcon } from '../../components/icons'
import { NotificationsButton } from '../../components/NotificationsButton'
import { PageHeader } from '../../components/PageHeader'
import { SearchField } from '../../components/SearchField'
import { Button } from '../../components/ui/Button'
import { Pill } from '../../components/ui/Pill'
import { greetingLine } from '../../lib/format'

export function DashboardHeader() {
  return (
    <PageHeader
      title="Lead dashboard"
      eyebrow={greetingLine()}
      badge={
        <Pill tone="sun" size="sm">
          Sample data
        </Pill>
      }
      actions={
        <>
          <SearchField label="Search leads" placeholder="Search name, phone or city" />
          <NotificationsButton hasUnread />
          <Button className="h-11.5 gap-2">
            <PlusIcon size={18} />
            Add lead
          </Button>
        </>
      }
    />
  )
}
