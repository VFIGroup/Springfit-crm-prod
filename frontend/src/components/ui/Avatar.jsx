import { useState } from 'react'
import { useUserPhotos } from '../../api/users'
import { useAuth } from '../../auth/useAuth'
import { TONE_CLASSES } from '../../constants/tones'
import { cn } from '../../lib/cn'
import { getInitials } from '../../lib/format'

const SIZES = {
  sm: 'size-8.5 text-[0.6875rem]', // 34px, stacked "online" avatars
  md: 'size-9 text-xs', // 36px, tables
  lg: 'size-9.5 text-xs', // 38px, lists
  xl: 'size-10 text-[0.8125rem]', // 40px, signed-in user
}

/**
 * Round badge for a person: their profile photo when they have one (pass `userId`), otherwise
 * initials. Pass `name` (initials are worked out) or `label` to show as-is. `src` shows a picture
 * that isn't saved yet (the Account window's preview).
 */
export function Avatar({ name, label, userId, src, tone = 'lavender', size = 'md', className }) {
  const { status } = useAuth()
  const photos = useUserPhotos({ enabled: Boolean(userId) && status === 'authenticated' })
  const url = src ?? (userId ? photos.data?.[String(userId)] : null)
  // A link that stopped working (expired on a page left open) falls back to initials.
  const [brokenUrl, setBrokenUrl] = useState(null)
  const showPhoto = Boolean(url) && url !== brokenUrl

  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex flex-none items-center justify-center overflow-hidden rounded-full font-bold',
        TONE_CLASSES[tone],
        SIZES[size],
        className,
      )}
    >
      {showPhoto ? (
        <img src={url} alt="" draggable={false} className="size-full object-cover" onError={() => setBrokenUrl(url)} />
      ) : (
        (label ?? getInitials(name))
      )}
    </span>
  )
}
