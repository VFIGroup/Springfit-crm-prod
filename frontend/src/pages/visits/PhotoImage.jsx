import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { CameraIcon } from '../../components/icons'
import { Skeleton } from '../../components/ui/Skeleton'
import { api } from '../../lib/api'
import { cn } from '../../lib/cn'

const LINK_MARGIN_MS = 2 * 60_000

/**
 * A visit photo. Photos are private: the API checks access and gives a link that works for a
 * few minutes (straight to S3 in production), and the image loads from that link.
 */
export function PhotoImage({ photoId, alt = 'Check-in photo', className, onClick }) {
  const photo = useQuery({
    queryKey: ['visit-photo', photoId],
    queryFn: ({ signal }) => api.get(`/visits/photos/${photoId}`, { signal }).then((res) => res.data.photo),
    enabled: Boolean(photoId),
    // Ask for a new link a little before this one stops working.
    staleTime: (query) => {
      const expiresAt = Date.parse(query.state.data?.expiresAt ?? '')
      return Number.isFinite(expiresAt) ? Math.max(0, expiresAt - Date.now() - LINK_MARGIN_MS) : 0
    },
    gcTime: 15 * 60_000,
  })
  // If a link fails to load (e.g. it just expired), get a fresh one once.
  const [failedUrl, setFailedUrl] = useState(null)
  const url = photo.data?.url ?? null

  if (!photoId || photo.isError || (url && url === failedUrl && photo.isFetched && !photo.isFetching)) {
    return (
      <div className={cn('flex items-center justify-center rounded-xl bg-page text-muted', className)}>
        <CameraIcon />
      </div>
    )
  }
  if (!url) return <Skeleton className={cn('rounded-xl', className)} />
  const onError = () => {
    if (failedUrl === url) return
    setFailedUrl(url)
    photo.refetch()
  }
  const image = <img src={url} alt={alt} onError={onError} className={cn('rounded-xl object-cover', className)} />
  if (!onClick) return image
  return (
    <button type="button" onClick={() => onClick(url)} className="cursor-zoom-in" aria-label={`Open ${alt}`}>
      {image}
    </button>
  )
}
