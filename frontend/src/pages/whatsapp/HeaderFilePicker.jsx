import { useRef } from 'react'
import { AlertIcon, CheckIcon, UploadIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { Skeleton } from '../../components/ui/Skeleton'
import { MEDIA_LABELS } from '../../components/whatsapp/template-labels'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

const FILE_HINTS = { IMAGE: 'JPEG or PNG, up to 5 MB', VIDEO: 'MP4 or 3GP, up to 16 MB', DOCUMENT: 'PDF, up to 25 MB' }
const formatBytes = (bytes) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`

/**
 * The file for a media header: one of the brand's files, or a new one. `media` is { format, types,
 * maxBytes }; `files` and `upload` are the query and mutation of wherever it is used (a chat, or a
 * campaign), so each keeps its own permissions.
 */
export function HeaderFilePicker({ media, files, upload, mediaId, onChoose, problem }) {
  const toast = useToast()
  const inputRef = useRef(null)
  const accept = media.types.join(',')

  async function chosen(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!media.types.includes(file.type)) {
      toast.error('That file type can’t be used', FILE_HINTS[media.format])
      return
    }
    if (file.size > media.maxBytes) {
      toast.error('That file is too big', FILE_HINTS[media.format])
      return
    }
    try {
      const item = await upload.mutateAsync(file)
      onChoose(item)
    } catch (error) {
      toast.error('Couldn’t upload the file', error.message)
    }
  }

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-[0.84375rem] font-semibold">{MEDIA_LABELS[media.format]} header</legend>
      <p className="text-[0.75rem] text-muted">{FILE_HINTS[media.format]}. Files are kept for this brand only.</p>
      {files.isPending && <Skeleton className="h-10 w-full" />}
      {files.data?.length > 0 && (
        <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto" aria-label="Brand files">
          {files.data.map((file) => (
            <li key={file.id}>
              <button
                type="button"
                onClick={() => onChoose(file)}
                aria-pressed={file.id === mediaId}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[0.8125rem]',
                  file.id === mediaId ? 'border-accent bg-accent/10' : 'border-line hover:bg-page',
                  focusRing,
                )}
              >
                <span className={cn('grid size-4 flex-none place-items-center rounded-full border', file.id === mediaId ? 'border-accent bg-accent text-surface' : 'border-line')}>
                  {file.id === mediaId && <CheckIcon className="size-3" aria-hidden="true" />}
                </span>
                <span className="min-w-0 flex-1 truncate">{file.filename}</span>
                <span className="flex-none text-[0.75rem] text-muted">{formatBytes(file.size)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <input ref={inputRef} type="file" accept={accept} className="sr-only" tabIndex={-1} onChange={chosen} aria-hidden="true" />
      <Button variant="secondary" size="sm" className="self-start" onClick={() => inputRef.current?.click()} loading={upload.isPending}>
        <UploadIcon className="size-4" aria-hidden="true" />
        Upload a file
      </Button>
      {problem && (
        <p className="flex items-start gap-1 text-[0.78125rem] text-rose-ink">
          <AlertIcon className="mt-0.5 size-3.5 flex-none" aria-hidden="true" />
          {problem.message}
        </p>
      )}
    </fieldset>
  )
}
