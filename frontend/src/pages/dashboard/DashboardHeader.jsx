import { PlusIcon } from '../../components/icons'
import { PageHeader } from '../../components/PageHeader'
import { Button } from '../../components/ui/Button'
import { greetingLine } from '../../lib/format'

/** Greeting and, for people who can add leads, an "Add lead" button. */
export function DashboardHeader({ onAddLead }) {
  return (
    <PageHeader
      title="Lead dashboard"
      eyebrow={greetingLine()}
      actions={
        onAddLead && (
          <Button className="h-11 gap-2" onClick={onAddLead}>
            <PlusIcon size={18} />
            Add lead
          </Button>
        )
      }
    />
  )
}
