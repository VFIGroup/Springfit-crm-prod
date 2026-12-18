import { UsersIcon } from '../../components/icons'
import { Avatar } from '../../components/ui/Avatar'
import { TONE_CLASSES } from '../../constants/tones'
import { cn } from '../../lib/cn'
import { toneOf } from './chatFormat'

const SIZE_CLASS = { sm: 'size-8.5', md: 'size-9', lg: 'size-9.5', xl: 'size-10', '2xl': 'size-16' }

/** A person's initials with an online dot, or a group's icon. */
export function ChatAvatar({ chat, person, size = 'lg', showOnline = true, className }) {
  const group = chat?.type === 'group'
  const who = person ?? chat?.other
  return (
    <span className={cn('relative flex-none', className)}>
      {group ? (
        <span
          aria-hidden="true"
          className={cn('flex items-center justify-center rounded-full', TONE_CLASSES[toneOf(chat.id)], SIZE_CLASS[size])}
        >
          <UsersIcon size={size === '2xl' ? 28 : 18} />
        </span>
      ) : size === '2xl' ? (
        <span
          aria-hidden="true"
          className={cn('flex items-center justify-center rounded-full text-lg font-bold', TONE_CLASSES[toneOf(who?.id)], SIZE_CLASS[size])}
        >
          {(who?.name ?? '?').split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('')}
        </span>
      ) : (
        <Avatar name={who?.name ?? '?'} tone={toneOf(who?.id)} size={size} />
      )}
      {showOnline && !group && who?.online && (
        <span
          title="Online"
          className="absolute right-0 bottom-0 size-2.5 rounded-full bg-mint-solid ring-2 ring-surface"
        />
      )}
    </span>
  )
}
