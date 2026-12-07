import { PhoneIcon } from '../../components/icons'
import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { Pill } from '../../components/ui/Pill'
import { TextLink } from '../../components/ui/TextLink'
import { AVATAR_TONES } from '../../constants/tones'
import { followUpsToday } from '../../mocks/dashboard'

export function FollowUpsCard() {
  const { due, overdue, items } = followUpsToday

  return (
    <Card className="grow basis-95 gap-3">
      <CardHeader
        title="Follow-ups due today"
        subtitle={`${due} due · ${overdue} overdue`}
        action={
          <TextLink to="/follow-ups" className="py-1 text-[0.8125rem]">
            View all
          </TextLink>
        }
      />
      <ul className="flex flex-col">
        {items.map((item, index) => (
          <li key={item.id} className="flex items-center gap-3 border-t border-line-soft py-2">
            <Avatar name={item.name} tone={AVATAR_TONES[index % AVATAR_TONES.length]} size="lg" />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-sm font-semibold">{item.name}</span>
              <span className="truncate text-xs text-muted">{item.note}</span>
            </div>
            <Pill tone={item.overdue ? 'rose' : 'neutral'}>{item.time}</Pill>
            <Button variant="soft" aria-label={`Call ${item.name}`} className="size-11 flex-none px-0">
              <PhoneIcon size={18} />
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  )
}
