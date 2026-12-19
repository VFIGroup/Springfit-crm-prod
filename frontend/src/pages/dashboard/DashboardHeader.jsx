import { PlusIcon } from '../../components/icons'
import { PageHeader } from '../../components/PageHeader'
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
          <Button className="h-11.5 gap-2">
            <PlusIcon size={18} />
            Add lead
          </Button>
        </>
      }
    />
  )
}
