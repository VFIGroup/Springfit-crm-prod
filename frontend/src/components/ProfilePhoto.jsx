import { focusRing } from '../lib/styles'
import { cn } from '../lib/cn'
import { CameraIcon } from './icons'
import { Avatar } from './ui/Avatar'

/** The signed-in person's photo in the Account window; clicking it chooses a new one. */
export function ProfilePhotoAvatar({ user, pending, onPick }) {
  return (
    <button
      type="button"
      onClick={onPick}
      aria-label="Change your photo"
      title="Change your photo"
      className={cn('group relative flex-none rounded-full', focusRing)}
    >
      <Avatar name={user.name} userId={user.id} src={pending ?? undefined} className="size-16 text-xl" />
      <span className="absolute -right-0.5 -bottom-0.5 flex size-6.5 items-center justify-center rounded-full bg-surface text-ink-2 shadow-sm ring-1 ring-line transition-colors group-hover:text-accent-ink">
        <CameraIcon size={14} />
      </span>
    </button>
  )
}
