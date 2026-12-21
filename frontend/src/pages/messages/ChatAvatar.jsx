import { UsersIcon } from '../../components/icons'
import { Avatar } from '../../components/ui/Avatar'
import { TONE_CLASSES } from '../../constants/tones'
import { cn } from '../../lib/cn'
import { toneOf } from './chatFormat'

const SIZE_CLASS = { sm: 'size-8.5', md: 'size-9', lg: 'size-9.5', xl: 'size-10', '2xl': 'size-16' }

/** A person's photo or initials with an online dot, or a group's icon. */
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
        <Avatar name={who?.name ?? '?'} userId={who?.id} tone={toneOf(who?.id)} className="size-16 text-lg" />
      ) : (
        <Avatar name={who?.name ?? '?'} userId={who?.id} tone={toneOf(who?.id)} size={size} />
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
