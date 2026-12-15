import { useRef, useState } from 'react'
import { serviceFileLink, uploadServiceFile } from '../../api/service'
import { CloseIcon, FileIcon, UploadIcon } from '../../components/icons'
import { Spinner } from '../../components/ui/Spinner'
import { cn } from '../../lib/cn'
import { prepareUpload } from '../../lib/compressImage'
import { focusRing } from '../../lib/styles'

/**
 * Pick a photo or PDF (invoice, product photo): it is shrunk if needed and uploaded right away,
 * and `onChange` gets the uploaded file ({ id, name, mime }) or null when removed.
 */
export function FileUpload({ id, value, onChange, kind = 'photo', label = 'Add a photo or PDF', accept = 'image/*,application/pdf' }) {
  const input = useRef(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState(null)

  const pick = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setProblem(null)
    setBusy(true)
    try {
      const blob = await prepareUpload(file)
      const saved = await uploadServiceFile(blob, { kind, name: file.name })
      onChange({ ...saved, name: saved.name || file.name })
    } catch (error) {
      setProblem(error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      {value ? (
        <div className="flex items-center gap-3 rounded-control border border-line bg-page/60 px-3 py-2.5">
          <FileIcon size={18} className="flex-none text-accent-ink" />
          <span className="min-w-0 flex-1 truncate text-[0.875rem] font-medium">{value.name || (value.mime === 'application/pdf' ? 'Invoice.pdf' : 'Photo')}</span>
          <button type="button" onClick={() => onChange(null)} aria-label="Remove file" className={cn('flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-ink', focusRing)}>
            <CloseIcon size={16} />
          </button>
        </div>
      ) : (
        <button
          id={id}
          type="button"
          onClick={() => input.current?.click()}
          disabled={busy}
          className={cn('flex h-12 cursor-pointer items-center justify-center gap-2 rounded-control border border-dashed border-field-line bg-field text-[0.875rem] font-semibold text-ink-2 hover:border-focus hover:text-accent-ink disabled:cursor-wait', focusRing)}
        >
          {busy ? <Spinner size={16} /> : <UploadIcon size={17} />}
          {busy ? 'Uploading…' : label}
        </button>
      )}
      <input ref={input} type="file" accept={accept} onChange={pick} className="hidden" />
      {problem && <p className="text-[0.78125rem] font-medium text-rose-ink">{problem}</p>}
    </div>
  )
}

/** Opens an uploaded file in a new tab (asks the server for a short-lived link first). */
export function OpenFileButton({ fileId, children = 'Open invoice', className }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState(null)
  const open = async () => {
    // Open the tab now (in the click) so pop-up blockers allow it, then point it at the file.
    const tab = window.open('', '_blank')
    if (tab) tab.opener = null
    setBusy(true)
    setProblem(null)
    try {
      const file = await serviceFileLink(fileId)
      if (tab) tab.location.href = file.url
      else window.location.href = file.url
    } catch (error) {
      tab?.close()
      setProblem(error.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <span className="inline-flex flex-col gap-1">
      <button type="button" onClick={open} disabled={busy} className={cn('inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[0.8125rem] font-semibold hover:bg-page disabled:cursor-wait', focusRing, className)}>
        {busy ? <Spinner size={14} /> : <FileIcon size={15} />} {children}
      </button>
      {problem && <span className="text-[0.75rem] text-rose-ink">{problem}</span>}
    </span>
  )
}
