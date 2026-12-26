import { CopyIcon, NoteIcon, PhoneIcon } from '../icons'
import { BUTTON_LABELS, MEDIA_LABELS, WALL_STYLE } from './template-labels'

// A WhatsApp template as the customer would see it on their phone. Shared by WhatsApp → Templates
// (the library and the editor) and the "Send a template" window in chats.

/** Text with WhatsApp's *bold*, _italic_ and ~strike~, and {{blanks}} shown as chips. */
function RichText({ text, samples, showSamples }) {
  const pieces = String(text ?? '').split(/(\{\{\s*\w+\s*\}\})/g)
  return pieces.map((piece, index) => {
    const variable = piece.match(/^\{\{\s*(\w+)\s*\}\}$/)
    if (variable) {
      const sample = samples?.[variable[1]]
      return (
        <span
          key={index}
          className="mx-px rounded bg-sky px-1 font-medium text-sky-ink"
          title={`Blank {{${variable[1]}}}${sample ? ` · sample: ${sample}` : ''}`}
        >
          {showSamples && sample ? sample : `{{${variable[1]}}}`}
        </span>
      )
    }
    return <Formatted key={index} text={piece} />
  })
}

function Formatted({ text }) {
  const parts = text.split(/(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g)
  return parts.map((part, index) => {
    if (/^\*[^*]+\*$/.test(part)) return <strong key={index}>{part.slice(1, -1)}</strong>
    if (/^_[^_]+_$/.test(part)) return <em key={index}>{part.slice(1, -1)}</em>
    if (/^~[^~]+~$/.test(part)) return <s key={index}>{part.slice(1, -1)}</s>
    return <span key={index}>{part}</span>
  })
}

function ButtonIcon({ type }) {
  if (type === 'PHONE_NUMBER') return <PhoneIcon className="size-4" aria-hidden="true" />
  if (type === 'COPY_CODE' || type === 'OTP') return <CopyIcon className="size-4" aria-hidden="true" />
  if (type === 'URL')
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="size-4" aria-hidden="true">
        <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
      </svg>
    )
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="size-4" aria-hidden="true">
      <path d="M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" />
    </svg>
  )
}

function MediaHeader({ format, file }) {
  if (format === 'IMAGE' && file?.url) {
    return <img src={file.url} alt="" className="mb-1.5 max-h-48 w-full rounded-md object-cover" />
  }
  if (format === 'DOCUMENT' && file?.filename) {
    return (
      <div className="mb-1.5 flex items-center gap-2 rounded-md bg-bubble-ink/[0.06] px-2.5 py-2 text-[0.8125rem]">
        <NoteIcon className="size-5 flex-none text-bubble-meta" aria-hidden="true" />
        <span className="min-w-0 truncate font-medium">{file.filename}</span>
      </div>
    )
  }
  return (
    <div className="mb-1.5 grid h-32 place-items-center rounded-md bg-bubble-ink/[0.06] text-bubble-meta">
      <span className="flex flex-col items-center gap-1 px-2 text-center text-[0.78125rem]">
        <NoteIcon className="size-6" aria-hidden="true" />
        {file?.filename ?? `${MEDIA_LABELS[format] ?? format} header · added when sending`}
      </span>
    </div>
  )
}

/**
 * header: { format: 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'LOCATION', text } or null.
 * variables: [{ part, key, example }] to show samples (or blanks as chips) in the text.
 * file: the chosen header file ({ url, filename }), if any.
 */
export function TemplatePreview({ header, body, footer, buttons = [], variables = [], showSamples = false, file, title }) {
  const samples = (part) => Object.fromEntries(variables.filter((v) => v.part === part).map((v) => [v.key, v.example]))
  const media = header && header.format !== 'TEXT' ? header.format : null
  return (
    <div className="mx-auto w-full max-w-[22rem] overflow-hidden rounded-[1.75rem] border-[6px] border-night bg-chat-wall shadow-lg">
      <div className="flex items-center gap-2 bg-surface px-3 py-2 shadow-xs">
        <span className="grid size-7 place-items-center rounded-full bg-mint text-[0.6875rem] font-bold text-mint-ink">WA</span>
        <span className="min-w-0 truncate text-[0.8125rem] font-semibold">{title ?? 'Customer’s WhatsApp'}</span>
      </div>
      <div className="min-h-64 px-3 py-4" style={WALL_STYLE}>
        <div className="relative max-w-[92%]">
          <span aria-hidden="true" className="absolute top-0 -left-2 size-0 border-r-[9px] border-b-[10px] border-r-bubble-in border-b-transparent" />
          <div className="rounded-lg rounded-tl-none bg-bubble-in px-2 pt-1.5 pb-1 text-[0.90625rem] leading-[1.4] text-bubble-ink shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
            {media && <MediaHeader format={media} file={file} />}
            {header?.format === 'TEXT' && header.text && (
              <p className="mb-1 font-bold break-words">
                <RichText text={header.text} samples={samples('header')} showSamples={showSamples} />
              </p>
            )}
            <p className="break-words whitespace-pre-wrap">
              {body ? (
                <RichText text={body} samples={samples('body')} showSamples={showSamples} />
              ) : (
                <span className="text-bubble-meta">The message text appears here.</span>
              )}
            </p>
            {footer && <p className="mt-1 text-[0.78125rem] break-words text-bubble-meta">{footer}</p>}
            <span className="mt-0.5 block text-right text-[0.6875rem] text-bubble-meta">12:00 PM</span>
          </div>
          {buttons.length > 0 && (
            <div className="mt-0.5 flex flex-col gap-0.5">
              {buttons.map((button, index) => (
                <span
                  key={index}
                  className="flex min-w-0 items-center justify-center gap-1.5 rounded-lg bg-bubble-in px-2 py-2 text-[0.84375rem] font-medium text-bubble-ink shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]"
                  title={button.url ?? button.phone ?? BUTTON_LABELS[button.type] ?? button.type}
                >
                  <ButtonIcon type={button.type} />
                  <span className="truncate">{button.text || BUTTON_LABELS[button.type] || button.type}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
