import { useState } from 'react'
import { fetchChatFileLink, useChatFileLink } from '../../api/chat'
import { DownloadIcon, FileIcon } from '../../components/icons'
import { Dialog } from '../../components/ui/Dialog'
import { Skeleton } from '../../components/ui/Skeleton'
import { useToast } from '../../components/toast/useToast'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { fileSize } from './chatFormat'

/** A photo in a message. Small in the chat (a fixed size, so the list never jumps), full size on click. */
function ChatImage({ file }) {
  const link = useChatFileLink(file.id, { enabled: !file.previewUrl })
  const [open, setOpen] = useState(false)
  const src = file.previewUrl ?? link.data?.url
  return (
    <>
      <button
        type="button"
        onClick={() => src && setOpen(true)}
        aria-label={`Open photo ${file.name}`.trim()}
        className={cn('block h-44 w-56 max-w-full cursor-zoom-in overflow-hidden rounded-xl bg-line-soft', focusRing)}
      >
        {src ? (
          <img src={src} alt={file.name || 'Photo'} loading="lazy" className="size-full object-cover" />
        ) : link.isError ? (
          <span className="flex size-full items-center justify-center px-3 text-center text-xs text-muted">Photo unavailable</span>
        ) : (
          <Skeleton className="size-full rounded-none" />
        )}
      </button>
      {open && (
        <Dialog open onClose={() => setOpen(false)} title={file.name || 'Photo'} size="xl">
          <img src={src} alt={file.name || 'Photo'} className="mx-auto max-h-[70dvh] w-auto max-w-full rounded-xl" />
          <a
            href={src}
            download={file.name || 'photo.jpg'}
            className={cn('mt-4 inline-flex items-center gap-2 text-[0.84375rem] font-semibold text-accent-ink', focusRing)}
          >
            <DownloadIcon size={16} />
            Download
          </a>
        </Dialog>
      )}
    </>
  )
}

/** A PDF: opens in a new tab through a short-lived link. */
function FileChip({ file, mine }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  async function open() {
    setBusy(true)
    try {
      const { url } = await fetchChatFileLink(file.id)
      window.open(url, '_blank', 'noopener')
    } catch {
      toast.error('Could not open the file', 'Try again in a moment.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      type="button"
      onClick={open}
      disabled={busy || file.id?.startsWith?.('pending')}
      className={cn(
        'flex w-60 max-w-full cursor-pointer items-center gap-3 rounded-xl border p-2.5 text-left transition-colors',
        mine ? 'border-white bg-accent-hover' : 'border-line bg-page hover:bg-line-soft',
        focusRing,
      )}
    >
      <span className={cn('flex size-9 flex-none items-center justify-center rounded-lg', mine ? 'bg-accent text-white' : 'bg-rose text-rose-ink')}>
        <FileIcon size={18} />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-[0.84375rem] font-semibold">{file.name || 'Document'}</span>
        <span className={cn('text-[0.71875rem]', mine ? 'text-white' : 'text-muted')}>PDF · {fileSize(file.bytes)}</span>
      </span>
    </button>
  )
}

export function ChatAttachments({ files, mine }) {
  if (!files?.length) return null
  return (
    <div className="flex flex-col gap-1.5">
      {files.map((file) =>
        file.mime?.startsWith('image/') ? <ChatImage key={file.id} file={file} /> : <FileChip key={file.id} file={file} mine={mine} />,
      )}
    </div>
  )
}
