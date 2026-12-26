import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { revealContact, useAudienceContact, useLiftSuppression } from '../../../api/audience'
import { useAuth } from '../../../auth/useAuth'
import { EyeIcon, ExternalLinkIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { buttonStyles } from '../../../components/ui/button-styles'
import { CopyButton } from '../../../components/ui/CopyButton'
import { Dialog } from '../../../components/ui/Dialog'
import { FormField } from '../../../components/ui/FormField'
import { Pill } from '../../../components/ui/Pill'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Textarea } from '../../../components/ui/Textarea'
import { P } from '../../../constants/permissions'
import { formatDate, formatDateTime, formatRelativeTime } from '../../../lib/format'
import { ConsentDialog, SuppressDialog, TagDialog } from './ContactDialogs'
import { ConsentPill, EligibilityPill, TagPill } from './audienceBits'
import { CONSENT_LABEL, ORIGIN_LABEL, labelsFrom, rupees } from './audienceFormat'

const REVEAL_MS = 60_000

function Row({ label, children }) {
  return (
    <div className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-3 border-b border-line-soft py-2 text-[0.84375rem] last:border-0">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 text-ink">{children || <span className="text-muted">—</span>}</dd>
    </div>
  )
}

function Section({ title, action, children }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[0.71875rem] font-bold tracking-[0.08em] text-muted uppercase">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

/** The number, for a minute, after a logged reveal. Never cached. */
function PhoneReveal({ contact }) {
  const { can } = useAuth()
  const toast = useToast()
  const [shown, setShown] = useState(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!shown) return undefined
    const timer = setTimeout(() => setShown(null), REVEAL_MS)
    return () => clearTimeout(timer)
  }, [shown])

  async function reveal() {
    setBusy(true)
    try {
      const result = await revealContact(contact.id)
      setShown(result)
      if (result.remaining !== null) toast.success('Number shown for a minute', `${result.remaining} reveals left today`)
    } catch (error) {
      toast.error('Couldn’t show the number', error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className="flex flex-wrap items-center gap-2 tabular-nums">
      {shown ? (
        <>
          <span className="font-semibold">{shown.phone}</span>
          <CopyButton text={shown.dial} label="Copy" variant="ghost" />
        </>
      ) : (
        <>
          <span>{contact.phone}</span>
          {can(P.AUDIENCE_CONTACT_REVEAL) && (
            <Button size="sm" variant="ghost" onClick={reveal} loading={busy} title="Shows the full number for a minute. Logged.">
              {!busy && <EyeIcon size={15} />} Reveal
            </Button>
          )}
        </>
      )}
    </span>
  )
}

function LiftDialog({ open, onClose, contactId }) {
  const toast = useToast()
  const lift = useLiftSuppression()
  const [note, setNote] = useState('')
  async function save() {
    try {
      await lift.mutateAsync({ contactIds: [contactId], note: note.trim() })
      toast.success('Taken off the do-not-contact list', 'Their consent is unchanged.')
      onClose()
    } catch (error) {
      toast.error('Couldn’t lift it', error.message)
    }
  }
  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={lift.isPending}
      dismissOnBackdrop={false}
      size="sm"
      title="Lift do not contact?"
      description="They can be messaged again if they are opted in. Say why: it goes in their history."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={lift.isPending}>Cancel</Button>
          <Button onClick={save} loading={lift.isPending} disabled={!note.trim()}>Lift</Button>
        </>
      }
    >
      <FormField id="lift-note" label="Why">
        <Textarea id="lift-note" rows={3} maxLength={300} value={note} onChange={(event) => setNote(event.target.value)} data-autofocus />
      </FormField>
    </Dialog>
  )
}

const HISTORY_TEXT = {
  consent: (event) =>
    event.from === event.to
      ? `${CONSENT_LABEL[event.to] ?? event.to} (unchanged)`
      : `${CONSENT_LABEL[event.from] ?? 'Unknown'} → ${CONSENT_LABEL[event.to] ?? event.to}`,
  prompt: (event) => (event.to === 'declined' ? 'Said no to the consent request' : 'Consent request sent'),
  suppression: (event) => (event.to === 'suppressed' ? 'Added to do not contact' : 'Do not contact lifted'),
}

/** One contact: who they are, how to reach them, consent, tags, segments and history. */
export function ContactDrawer({ contactId, onClose, config, tags }) {
  const { can } = useAuth()
  const contact = useAudienceContact(contactId)
  const [dialog, setDialog] = useState(null)
  const labels = labelsFrom(config)
  const data = contact.data
  const sourceLabel = (key) => (config?.allConsentSources ?? config?.consentSources ?? []).find((item) => item.key === key)?.label ?? key
  const channelLabel = (key) =>
    config?.consentChannels?.find((item) => item.key === key)?.label ??
    (key?.startsWith('import:') ? `Import · ${config?.optInMethods?.find((item) => item.key === key.slice(7))?.label ?? key.slice(7)}` : key)
  const reasonLabel = (key) => config?.suppressionReasons?.find((item) => item.key === key)?.label ?? key

  return (
    <Dialog open={Boolean(contactId)} onClose={onClose} placement="right" size="lg" title={data?.name ?? 'Contact'} description={data ? `${labels.brand(data.brand)} · ${data.phone}` : undefined}>
      {contact.isError ? (
        <Alert>{contact.error.message}</Alert>
      ) : !data ? (
        <div className="flex flex-col gap-3">
          {Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-8 rounded-lg" />)}
        </div>
      ) : (
        <div className="flex flex-col gap-6">
          <div className="flex flex-wrap items-center gap-2">
            <EligibilityPill contact={data} />
            {/* The eligibility pill already says "No opt-in" / "Opted out" when consent is the reason. */}
            {!['no_consent', 'opted_out'].includes(data.excludedBecause) && <ConsentPill status={data.consent.status} />}
            {data.origins.map((origin) => (
              <Pill key={origin} size="sm" tone="plain" className="border border-line">{ORIGIN_LABEL[origin] ?? origin}</Pill>
            ))}
            {data.leadId && (
              <Link to={`/leads?lead=${data.leadId}`} className={buttonStyles({ variant: 'ghost', size: 'sm', className: 'ml-auto' })}>
                Open lead <ExternalLinkIcon size={14} />
              </Link>
            )}
          </div>

          {data.suppression.active && (
            <Alert tone="error">
              On the do-not-contact list ({reasonLabel(data.suppression.reason)}) since {formatDate(data.suppression.at)}.
              {data.suppression.note && ` “${data.suppression.note}”`}
            </Alert>
          )}

          <Section title="Contact">
            <dl>
              <Row label="Mobile"><PhoneReveal contact={data} /></Row>
              <Row label="WhatsApp">
                {data.whatsapp.capable ? 'Mobile number' : 'Not a mobile number'}
                {data.whatsapp.lastInboundAt && ` · last wrote ${formatRelativeTime(data.whatsapp.lastInboundAt)}`}
              </Row>
              <Row label="Place">{[data.city, data.state, data.pincode].filter(Boolean).join(', ')}</Row>
              <Row label="Last interaction">{data.lastInteractionAt && formatDateTime(data.lastInteractionAt)}</Row>
              <Row label="First seen">{formatDate(data.firstSeenAt)}</Row>
            </dl>
          </Section>

          <Section title="Lead">
            <dl>
              <Row label="Status">{data.leadStatus && <Pill size="sm" tone={labels.statusTone(data.leadStatus)}>{labels.status(data.leadStatus)}</Pill>}</Row>
              <Row label="Source">{data.leadSource && labels.source(data.leadSource)}{data.campaign && ` · ${data.campaign}`}</Row>
              <Row label="Interested in">{data.interest}</Row>
              <Row label="Assigned to">{data.assignedTo?.name}{data.team && ` · ${data.team.name}`}</Row>
              <Row label="Enquiries">{data.leadCount > 0 ? data.leadCount : null}</Row>
            </dl>
          </Section>

          <Section title="Purchases">
            <dl>
              <Row label="Orders">{data.orderCount > 0 ? `${data.orderCount} · ${rupees(data.totalSpent)} in total` : null}</Row>
              <Row label="Last purchase">
                {data.lastPurchase && `${data.lastPurchase.title ?? 'Order'} · ${rupees(data.lastPurchase.total)} · ${formatDate(data.lastPurchase.at)}`}
              </Row>
            </dl>
          </Section>

          <Section
            title="Tags"
            action={can(P.AUDIENCE_TAG_MANAGE) && <Button size="sm" variant="ghost" onClick={() => setDialog('tags')}>Edit</Button>}
          >
            <div className="flex flex-wrap gap-1.5">
              {data.tags.length === 0 ? <span className="text-[0.84375rem] text-muted">No tags</span> : data.tags.map((tag) => <TagPill key={tag.id} tag={tag} />)}
            </div>
          </Section>

          <Section title="Segments">
            <div className="flex flex-wrap gap-1.5">
              {data.segments.length === 0 ? (
                <span className="text-[0.84375rem] text-muted">In no segment</span>
              ) : (
                data.segments.map((segment) => (
                  <Link key={segment.id} to={`/whatsapp/audience/segments/${segment.id}`}>
                    <Pill size="sm" tone={segment.type === 'dynamic' ? 'sky' : 'peach'}>{segment.name}</Pill>
                  </Link>
                ))
              )}
            </div>
          </Section>

          <Section
            title="Consent"
            action={
              can(P.AUDIENCE_SUPPRESSION_MANAGE) && (
                <span className="flex gap-1">
                  {data.consent.status !== 'opted_out' && (
                    <Button size="sm" variant="ghost" onClick={() => setDialog('consent')}>Record opt-out</Button>
                  )}
                  {data.suppression.active ? (
                    <Button size="sm" variant="ghost" onClick={() => setDialog('lift')}>Lift do not contact</Button>
                  ) : (
                    <Button size="sm" variant="ghost" onClick={() => setDialog('suppress')}>Do not contact</Button>
                  )}
                </span>
              )
            }
          >
            <dl>
              <Row label="Status"><ConsentPill status={data.consent.status} /></Row>
              <Row label="Source">{data.consent.source && sourceLabel(data.consent.source)}</Row>
              <Row label="How">{data.consent.channel && channelLabel(data.consent.channel)}</Row>
              <Row label="Given on">{data.consent.capturedAt && formatDateTime(data.consent.capturedAt)}</Row>
              <Row label="Recorded">{data.consent.at && formatDateTime(data.consent.at)}</Row>
              <Row label="Wording">
                {data.consent.wordingText && (
                  <span className="flex flex-col gap-0.5">
                    <span className="text-ink-2">“{data.consent.wordingText}”</span>
                    {data.consent.wordingVersion && <span className="text-[0.75rem] text-muted">Version {data.consent.wordingVersion}</span>}
                  </span>
                )}
              </Row>
              <Row label="Reference">{data.consent.reference && <span className="break-all">{data.consent.reference}</span>}</Row>
              <Row label="Evidence">{data.consent.evidence}</Row>
              <Row label="Asked">
                {data.consent.promptedAt && `Consent request sent ${formatRelativeTime(data.consent.promptedAt)}`}
                {data.consent.declinedAt && ` · said no ${formatRelativeTime(data.consent.declinedAt)}`}
              </Row>
            </dl>
            {data.consent.status === 'unknown' && (
              <p className="mt-1 text-[0.8125rem] text-muted">
                No marketing consent yet. It can only come from the person: a “Yes” on a consent request in their WhatsApp chat, a
                ticked box on a website or Meta form, or an approved consent import.
              </p>
            )}
            {data.history.length > 0 && (
              <ol className="mt-2 flex flex-col gap-2 border-l-2 border-line-soft pl-4" aria-label="Consent history">
                {data.history.map((event) => (
                  <li key={event.id} className="flex flex-col text-[0.8125rem]">
                    <span className="font-semibold">{(HISTORY_TEXT[event.kind] ?? (() => event.kind))(event)}</span>
                    <span className="text-muted">
                      {formatDateTime(event.at)} · {event.by}
                      {event.source && event.kind !== 'prompt' && ` · ${sourceLabel(event.source)}`}
                      {event.reason && ` · ${reasonLabel(event.reason)}`}
                    </span>
                    {(event.evidence || event.note) && <span className="text-ink-2">“{event.evidence || event.note}”</span>}
                    {event.wordingVersion && <span className="text-muted">Wording version {event.wordingVersion}{event.reference && ` · ref ${event.reference}`}</span>}
                    {event.outcome && <span className="text-rose-ink">{event.outcome}</span>}
                  </li>
                ))}
              </ol>
            )}
          </Section>

          {data.imported && (
            <Section title="From an import">
              <dl>
                <Row label="Name in the file">{data.imported.name}</Row>
                <Row label="Place in the file">{[data.imported.city, data.imported.state].filter(Boolean).join(', ')}</Row>
                <Row label="Imported">{formatDate(data.imported.at)}</Row>
              </dl>
            </Section>
          )}
        </div>
      )}

      {data && dialog === 'tags' && (
        <TagDialog open onClose={() => setDialog(null)} brand={data.brand} tags={tags} target={{ contactIds: [data.id], request: { contactIds: [data.id] } }} />
      )}
      {data && dialog === 'consent' && <ConsentDialog open onClose={() => setDialog(null)} contactIds={[data.id]} config={config} />}
      {data && dialog === 'suppress' && <SuppressDialog open onClose={() => setDialog(null)} contactIds={[data.id]} config={config} />}
      {data && dialog === 'lift' && <LiftDialog open onClose={() => setDialog(null)} contactId={data.id} />}
    </Dialog>
  )
}
