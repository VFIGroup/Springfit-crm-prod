import { useEffect, useRef, useState } from 'react'
import { useRemoveMyPhoto, useSetMyPhoto, useUserPhotos } from '../api/users'
import { squarePhoto } from '../lib/squarePhoto'
import { CameraIcon, TrashIcon } from './icons'
import { useToast } from './toast/useToast'
import { Button } from './ui/Button'

/**
 * The Account window's photo controls: add, change (with a preview before saving) or remove your
 * photo. The picture is cropped to the middle square and shrunk in the browser (squarePhoto).
 * Returns the preview link, a function that opens the file picker, the hidden input and the buttons.
 */
export function useProfilePhoto(user, { onBusyChange } = {}) {
  const toast = useToast()
  const photos = useUserPhotos()
  const save = useSetMyPhoto()
  const remove = useRemoveMyPhoto()
  const inputRef = useRef(null)
  const [pending, setPending] = useState(null) // { blob, url }

  const hasPhoto = Boolean(photos.data?.[String(user.id)])
  const busy = save.isPending || remove.isPending

  useEffect(() => {
    onBusyChange?.(busy)
  }, [busy, onBusyChange])

  // Frees the preview picture when it is replaced or the window closes.
  useEffect(() => () => pending && URL.revokeObjectURL(pending.url), [pending])

  async function onFile(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const blob = await squarePhoto(file)
      setPending({ blob, url: URL.createObjectURL(blob) })
    } catch (error) {
      toast.error('Couldn’t use that picture', error.message)
    }
  }

  function saveNow() {
    save.mutate(pending.blob, {
      onSuccess: () => {
        setPending(null)
        toast.success('Photo saved', 'Everyone sees it next to your name.')
      },
      onError: (error) => toast.error('Couldn’t save your photo', error.message),
    })
  }

  function removeNow() {
    remove.mutate(undefined, {
      onSuccess: () => toast.success('Photo removed', 'Your initials show again.'),
      onError: (error) => toast.error('Couldn’t remove your photo', error.message),
    })
  }

  const pick = () => inputRef.current?.click()

  const input = (
    <input ref={inputRef} type="file" accept="image/*" className="hidden" onChange={onFile} tabIndex={-1} />
  )

  const actions = pending ? (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" onClick={saveNow} loading={save.isPending}>
        Save photo
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setPending(null)} disabled={save.isPending}>
        Cancel
      </Button>
    </div>
  ) : (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="secondary" onClick={pick} disabled={busy}>
        <CameraIcon size={15} />
        {hasPhoto ? 'Change photo' : 'Add photo'}
      </Button>
      {hasPhoto && (
        <Button
          size="sm"
          variant="ghost"
          onClick={removeNow}
          loading={remove.isPending}
          className="text-rose-ink hover:bg-rose hover:text-rose-ink"
        >
          <TrashIcon size={15} />
          Remove
        </Button>
      )}
    </div>
  )

  return { pending: pending?.url ?? null, pick, input, actions }
}
