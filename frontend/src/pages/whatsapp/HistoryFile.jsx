import { useEffect, useRef, useState } from 'react'
import { useHistoryFile } from '../../api/chatHistory'
import { AlertIcon, DownloadIcon, ExternalLinkIcon, EyeIcon, FileIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { buttonStyles } from '../../components/ui/button-styles'
import { Dialog } from '../../components/ui/Dialog'
import { Skeleton } from '../../components/ui/Skeleton'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { fileSize } from '../messages/chatFormat'

const LABELS = { image: 'Photo', sticker: 'Sticker', video: 'Video', audio: 'Voice message', document: 'Document' }
// The same size before and after loading, so the chat doesn't jump while someone reads it.
const SHAPES = { image: 'h-56 w-64', sticker: 'size-32', video: 'h-48 w-64', audio: 'h-10 w-64' }
const LINK_FRESH_MS = 8 * 60_000 // links work for at least 10 minutes
const NO_RETRY = new Set(['HISTORY_FILE_MISSING', 'HISTORY_FILE_EMPTY', 'NOT_FOUND'])

const typeLabel = (file) => (file.kind === 'document' ? (file.filename.split('.').pop() ?? '').toUpperCase() : LABELS[file.kind])

/** True once the element has been on (or near) the screen: a long chat doesn't load every photo at once. */
function useSeen(ref) {
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    if (seen) return undefined
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setSeen(true)
      },
      { rootMargin: '400px' },
    )
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [ref, seen])
  return seen
}

function Card({ icon: Icon = FileIcon, title, note, children }) {
  return (
    <div className="flex w-64 max-w-full flex-col gap-2 rounded-md bg-bubble-ink/[0.06] px-3 py-2.5">
      <div className="flex items-center gap-3">
        <span className="flex size-9 flex-none items-center justify-center rounded-md bg-rose text-rose-ink">
          <Icon size={18} />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[0.84375rem] font-medium" title={title}>{title}</span>
          <span className="text-[0.71875rem] text-bubble-meta">{note}</span>
        </span>
      </div>
      {children && <div className="flex flex-wrap gap-x-4 gap-y-1 pl-12">{children}</div>}
    </div>
  )
}

function Action({ icon: Icon, children, ...props }) {
  return (
    <button
      type="button"
      className={cn('flex min-h-6 cursor-pointer items-center gap-1 rounded text-[0.78125rem] font-semibold text-bubble-ink hover:underline disabled:opacity-60', focusRing)}
      {...props}
    >
      {Icon && <Icon size={14} />} {children}
    </button>
  )
}

function Preview({ file, onClose, onDownload, onBroken }) {
  return (
    <Dialog
      open
      onClose={onClose}
      size="xl"
      title={file.filename}
      description={`${typeLabel(file)} · ${fileSize(file.size)}. From ConvertWay history.`}
      footer={
        <>
          <a href={file.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className={buttonStyles({ variant: 'secondary', size: 'sm' })}>
            <ExternalLinkIcon size={15} /> Open in a new tab
          </a>
          <Button size="sm" onClick={onDownload}>
            <DownloadIcon size={15} /> Download
          </Button>
        </>
      }
    >
      {file.kind === 'image' ? (
        <img src={file.url} alt={file.filename} referrerPolicy="no-referrer" onError={onBroken} className="mx-auto max-h-[65dvh] max-w-full rounded-md object-contain" />
      ) : (
        <iframe src={file.url} title={file.filename} referrerPolicy="no-referrer" className="h-[65dvh] w-full rounded-md border border-line bg-page" />
      )}
    </Dialog>
  )
}

/**
 * A photo, video, voice note or document of an imported message, from the CRM's own copy. `path` is
 * where its short-lived links come from: they are asked for when it comes on screen.
 */
export function HistoryFile({ file, path, source = 'ConvertWay' }) {
  const box = useRef(null)
  const seen = useSeen(box)
  const query = useHistoryFile(path, { enabled: seen && !file.url, staleTime: LINK_FRESH_MS })
  const [previewing, setPreviewing] = useState(false)
  const [broken, setBroken] = useState(false)
  const [saving, setSaving] = useState(false)
  const renewed = useRef(false)
  const toast = useToast()
  const name = file.name || LABELS[file.kind] || 'File'
  const data = query.data

  // A link from a while ago has stopped working: get a new one, once. Then it's the file itself.
  function onBroken() {
    if (renewed.current) setBroken(true)
    else {
      renewed.current = true
      query.refetch()
    }
  }

  async function download() {
    setSaving(true)
    const fresh = Date.now() - query.dataUpdatedAt < LINK_FRESH_MS ? query : await query.refetch()
    setSaving(false)
    if (fresh.isError || !fresh.data) {
      toast.error('Couldn’t download the file', fresh.error?.message)
      return
    }
    const link = document.createElement('a')
    link.href = fresh.data.downloadUrl
    link.rel = 'noopener noreferrer'
    link.referrerPolicy = 'no-referrer'
    link.click()
  }

  const downloadAction = <Action icon={DownloadIcon} onClick={download} disabled={saving}>Download</Action>

  function content() {
    if (file.url) {
      // Not one of ConvertWay's own files, so there is no copy of it.
      return (
        <a href={file.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className={cn('block rounded-md', focusRing)}>
          <Card title={name} note={`Link from ${source}, may no longer open`} />
        </a>
      )
    }
    if (query.isError && !data) {
      return (
        <Card icon={AlertIcon} title={name} note={query.error.message}>
          {!NO_RETRY.has(query.error.code) && <Action onClick={() => query.refetch()} disabled={query.isFetching}>Try again</Action>}
        </Card>
      )
    }
    if (!data) return <Skeleton className={cn('max-w-full rounded-md', SHAPES[file.kind] ?? 'h-14 w-64')} />
    if (broken) {
      return <Card icon={AlertIcon} title={data.filename} note={`This browser can’t show it · ${fileSize(data.size)}`}>{downloadAction}</Card>
    }
    if (data.kind === 'image') {
      return (
        <button type="button" onClick={() => setPreviewing(true)} aria-label={`Open ${name}`} className={cn('block cursor-zoom-in rounded-md', focusRing)}>
          <img
            src={data.url}
            alt={name}
            referrerPolicy="no-referrer"
            onError={onBroken}
            className={cn('max-w-full rounded-md object-cover', SHAPES[file.kind === 'sticker' ? 'sticker' : 'image'])}
          />
        </button>
      )
    }
    if (data.kind === 'video') {
      return (
        <div className="flex flex-col gap-1">
          <video controls preload="metadata" src={data.url} onError={onBroken} aria-label={name} className={cn('max-w-full rounded-md bg-black object-contain', SHAPES.video)} />
          {downloadAction}
        </div>
      )
    }
    if (data.kind === 'audio') {
      return (
        <div className="flex flex-col gap-1">
          <audio controls preload="none" src={data.url} onError={onBroken} aria-label={name} className={cn('max-w-full', SHAPES.audio)} />
          {downloadAction}
        </div>
      )
    }
    return (
      <Card title={file.name || data.filename} note={`${typeLabel(data)} · ${fileSize(data.size)}`}>
        {data.url && <Action icon={EyeIcon} onClick={() => setPreviewing(true)}>Preview</Action>}
        {downloadAction}
      </Card>
    )
  }

  return (
    <div ref={box} className="my-1">
      {content()}
      {previewing && data?.url && <Preview file={data} onClose={() => setPreviewing(false)} onDownload={download} onBroken={onBroken} />}
    </div>
  )
}
