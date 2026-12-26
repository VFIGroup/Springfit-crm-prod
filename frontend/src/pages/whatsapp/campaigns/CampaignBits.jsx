import { Fragment, useState } from 'react'
import { Alert } from '../../../components/ui/Alert'
import { Pill } from '../../../components/ui/Pill'
import { ChevronLeftIcon, ExternalLinkIcon, FileIcon, PhoneIcon, PlayIcon, ReplyIcon } from '../../../components/icons'
import { Button } from '../../../components/ui/Button'
import { cn } from '../../../lib/cn'
import { APPROVAL_INFO, fillText, HEADER_LABELS, STATUS_INFO } from './campaignFormat'

export function CampaignStatusPill({ status, size = 'md' }) {
  const info = STATUS_INFO[status] ?? { label: status, tone: 'neutral' }
  return (
    <Pill tone={info.tone} size={size}>
      {status === 'running' && <span aria-hidden className="mr-1.5 size-1.5 animate-pulse rounded-full bg-current" />}
      {info.label}
    </Pill>
  )
}

export function ApprovalPill({ approval }) {
  const info = APPROVAL_INFO[approval?.status] ?? APPROVAL_INFO.none
  return (
    <Pill tone={info.tone} size="sm">
      {info.label}
    </Pill>
  )
}

/** One KPI: label, big number, optional line underneath. */
export function KpiTile({ label, value, sub, tone, title, className }) {
  return (
    <div
      className={cn('flex min-w-0 flex-col gap-1.5 rounded-control border border-line bg-surface px-4 py-3.5', className)}
      title={title}
    >
      <span className="truncate text-[0.75rem] font-semibold text-muted">{label}</span>
      <span className={cn('truncate text-[1.5rem] leading-none font-bold tabular-nums', tone ?? 'text-ink')}>{value ?? '–'}</span>
      {sub && <span className="truncate text-[0.75rem] text-muted">{sub}</span>}
    </div>
  )
}

/**
 * What this server does with campaigns: off (build and approve only), dry run (nothing reaches
 * WhatsApp), and whether templates/audiences still come from the stand-in sources.
 */
export function ServerModeBanner({ meta, className }) {
  if (!meta) return null
  const notes = []
  if (meta.mode === 'off') {
    notes.push({
      tone: 'info',
      text: 'Sending is switched off on this server. Campaigns can be built, checked and approved, but not sent.',
    })
  }
  if (meta.mode === 'dry_run') {
    notes.push({
      tone: 'warning',
      text: 'Dry-run mode: campaigns run through every step, but nothing is sent to WhatsApp and nothing is charged.',
    })
  }
  const mocks = [meta.sources?.templates?.mock && 'templates', meta.sources?.audience?.mock && 'audiences'].filter(Boolean)
  if (mocks.length) {
    notes.push({
      tone: 'warning',
      text: `Sample data: ${mocks.join(' and ')} come from stand-in sources until the ${mocks
        .map((m) => (m === 'templates' ? 'Templates' : 'Audience & Segments'))
        .join(' and ')} module${mocks.length > 1 ? 's are' : ' is'} connected. Real sending stays locked meanwhile.`,
    })
  }
  if (!notes.length) return null
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {notes.map((note) => (
        <Alert key={note.text} tone={note.tone}>
          {note.text}
        </Alert>
      ))}
    </div>
  )
}

function MediaHeader({ format, link }) {
  const Icon = format === 'VIDEO' ? PlayIcon : FileIcon
  // A link that doesn't load (typo, private file) shows the placeholder, not a broken image.
  const [failed, setFailed] = useState(null)
  if (format === 'IMAGE' && link && failed !== link) {
    return <img src={link} alt="" onError={() => setFailed(link)} className="aspect-[1.91/1] w-full rounded-md bg-chat-pattern object-cover" />
  }
  return (
    <div className="flex aspect-[1.91/1] w-full flex-col items-center justify-center gap-2 rounded-md bg-chat-pattern text-bubble-meta">
      <Icon size={26} />
      <span className="text-[0.75rem] font-semibold">{HEADER_LABELS[format]}</span>
      {format === 'IMAGE' && link && <span className="px-4 text-center text-[0.6875rem]">This link doesn’t open as a picture here. Check it before sending.</span>}
    </div>
  )
}

/** Text with its blanks highlighted (unfilled) or filled in. */
function Rich({ text, part, values, highlight }) {
  const filled = fillText(text, part, values)
  if (!highlight) return filled
  const pieces = filled.split(/(\{\{\s*[\w]+\s*\}\})/g)
  return pieces.map((piece, index) =>
    /^\{\{/.test(piece) ? (
      <mark key={index} className="rounded bg-sun px-1 text-sun-ink">
        {piece}
      </mark>
    ) : (
      <Fragment key={index}>{piece}</Fragment>
    ),
  )
}

/**
 * The message as the customer sees it on WhatsApp: the chat wall, the business's bubble (header,
 * body, footer, time) and its buttons underneath.
 */
export function TemplatePreview({ template, values, headerMedia, className, label = 'Message preview' }) {
  if (!template) return null
  const header = template.header
  const buttons = template.buttons ?? []
  return (
    <figure aria-label={label} className={cn('flex flex-col gap-0 rounded-section bg-chat-wall p-4', className)}>
      <div className="flex max-w-[22rem] flex-col gap-1">
        <div className="relative flex flex-col gap-1.5 rounded-lg rounded-tl-none bg-bubble-in p-1.5 text-bubble-ink shadow-xs">
          {header && header.format !== 'TEXT' && <MediaHeader format={header.format} link={headerMedia?.link} />}
          <div className="flex flex-col gap-1.5 px-1.5 pt-0.5 pb-1">
            {header?.format === 'TEXT' && (
              <p className="text-[0.875rem] font-bold">
                <Rich text={header.text} part="header" values={values} highlight={!values} />
              </p>
            )}
            <p className="text-[0.875rem] leading-snug whitespace-pre-line">
              <Rich text={template.body} part="body" values={values} highlight={!values} />
            </p>
            {template.footer && <p className="text-[0.75rem] text-bubble-meta">{template.footer}</p>}
            <span className="self-end text-[0.6875rem] text-bubble-meta">10:30</span>
          </div>
        </div>
        {buttons.map((button, index) => (
          <div
            key={`${button.text}-${index}`}
            className="flex items-center justify-center gap-1.5 rounded-lg bg-bubble-in px-3 py-2 text-[0.84375rem] font-semibold text-sky-ink shadow-xs"
          >
            {button.type === 'URL' && <ExternalLinkIcon size={14} />}
            {button.type === 'PHONE_NUMBER' && <PhoneIcon size={14} />}
            {button.type === 'QUICK_REPLY' && <ReplyIcon size={14} />}
            {button.text}
          </div>
        ))}
      </div>
    </figure>
  )
}

/** A thin progress bar with an accessible value. */
export function ProgressBar({ value, label }) {
  const pct = Math.max(0, Math.min(100, value ?? 0))
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
      className="h-2 w-full overflow-hidden rounded-full bg-line"
    >
      <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${pct}%` }} />
    </div>
  )
}

/** Back / Save draft / Continue under each step. */
export function StepFooter({ onBack, onSave, onNext, nextLabel = 'Continue', busy, nextDisabled, children }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-soft pt-4">
      <div>{onBack && <Button variant="ghost" onClick={onBack} disabled={busy}><ChevronLeftIcon size={18} /> Back</Button>}</div>
      <div className="flex flex-wrap items-center gap-2">
        {children}
        {onSave && <Button variant="secondary" onClick={onSave} disabled={busy}>Save draft</Button>}
        {onNext && <Button onClick={onNext} loading={busy} disabled={nextDisabled}>{nextLabel}</Button>}
      </div>
    </div>
  )
}

