import { useState } from 'react'
import {
  useCheckSending,
  useReleaseIndependent,
  useResetNumber,
  useSending,
  useSetBrandSending,
  useSetNumberAi,
} from '../../api/whatsapp'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { Checkbox } from '../../components/ui/Checkbox'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { Spinner } from '../../components/ui/Spinner'
import { Switch } from '../../components/ui/Switch'
import { formatDateTime, formatRelativeTime } from '../../lib/format'

const MODE_INFO = {
  disabled: { label: 'Disabled', tone: 'neutral', hint: 'Never sends. Messages still arrive and become leads.' },
  legacy: { label: 'Legacy', tone: 'sky', hint: 'Sends as before, without naming a Messaging account.' },
  independent: { label: 'Independent', tone: 'lavender', hint: 'Sends on its own Messaging account (messaging_account_id).' },
}
// What a number can send now (send-status.js sendStateOf).
const SEND_STATES = {
  service_replies_eligible: { label: 'Service replies eligible', tone: 'mint', hint: 'WhatsApp accepted a real message from the CRM; templates allowed too.' },
  business_initiated_restricted: {
    label: 'Business-initiated messaging restricted',
    tone: 'sun',
    hint: 'No valid payment method: replies inside the 24-hour window go (free monthly allowance, shared with other apps on the number); templates are refused.',
  },
  blocked: { label: 'Fully blocked', tone: 'rose', hint: 'The CRM sends nothing from this number.' },
  unverified: { label: 'Unverified', tone: 'neutral', hint: 'No message from the CRM has been accepted with this setup yet.' },
}
const RESTRICTION_SOURCES = { health: 'health check', send: 'a refused template', delivery: 'a template that failed' }
const REASONS = {
  new: 'No message accepted yet',
  profile_changed: 'Its sending profile changed',
  send_accepted: 'A message was accepted',
  send_refused: 'A message was refused',
  account_blocked: "WhatsApp said the number or account can't send",
  send_payment_refused: 'A reply was refused for payment (free allowance used up?)',
  delivery_payment_refused: 'A reply failed for payment after it was accepted',
  delivery_refused: 'A message failed after it was accepted',
  delivery_blocked: 'A message failed after it was accepted',
  health_blocked: 'Health check says BLOCKED',
  health_cleared: 'The health block was lifted',
  reset: 'Set back by a Developer',
}
const CREDENTIALS = { brand: "The brand's own app", main: 'The main app' }
const TEMPLATE_SOURCES = {
  configured: 'set',
  messaging_account: 'its Messaging account',
  discovery: 'found in WHATSAPP_WABA_ID (legacy)',
  invalid: 'setting not valid',
}
const AI_MODES = { off: 'Off', suggest: 'Suggest', auto: 'Auto-reply' }

const metaError = (failure) =>
  failure?.code ? `Meta ${failure.code}${failure.subcode ? `/${failure.subcode}` : ''}` : 'Meta error'

function Detail({ label, children }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-[0.71875rem] font-semibold tracking-wide text-muted uppercase">{label}</dt>
      <dd className="truncate text-[0.84375rem]">{children ?? <span className="text-muted">—</span>}</dd>
    </div>
  )
}

const ROUTING_SOURCES = {
  standby: 'a standby copy',
  control_passed: 'a chat handed over',
  control_taken: 'a chat taken over',
  handover: 'a handover',
  send_131070: 'a reply refused with 131070',
  delivery_131070: 'a delivery failed with 131070',
}

/** One number of a brand: its status, last success and failure, health, and the AI's permission. */
function NumberRow({ brand, number, aiMode }) {
  const toast = useToast()
  const setAi = useSetNumberAi()
  const reset = useResetNumber()
  const [confirming, setConfirming] = useState(false)
  const [noOtherBot, setNoOtherBot] = useState(false)
  const state = SEND_STATES[number.sendState] ?? SEND_STATES.unverified
  const restriction = number.restriction
  const failure = number.lastFailure
  const fail = (title) => (error) => toast.error(title, error.message)

  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold tabular-nums">{number.masked}</span>
        {number.outbound && <Pill size="sm" tone="plain">Outbound</Pill>}
        {!number.sends && <Pill size="sm" tone="neutral">Not used to send</Pill>}
        <span title={state.hint}>
          <Pill size="sm" tone={state.tone}>
            {state.label}
          </Pill>
        </span>
        {number.statusReason && <span className="text-[0.78125rem] text-muted">{REASONS[number.statusReason] ?? number.statusReason}</span>}
      </div>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-3">
        <Detail label="Last verified">
          {number.lastAcceptedAt ? <span title={formatDateTime(number.lastAcceptedAt)}>{formatRelativeTime(number.lastAcceptedAt)}</span> : null}
        </Detail>
        <Detail label="Last failure">
          {failure ? (
            <span title={[failure.title, failure.message, failure.fbtraceId && `fbtrace_id ${failure.fbtraceId}`].filter(Boolean).join(' · ')}>
              {metaError(failure)} · {failure.kind ?? 'unknown'} · {formatRelativeTime(failure.at)}
            </span>
          ) : null}
        </Detail>
        <Detail label="Health">
          {number.health ? (
            <span title={number.health.problem ?? undefined}>
              {number.health.overall ?? 'No answer'}
              {number.health.blockScope === 'business_initiated' ? ' (payment only)' : ''}
              {number.health.errorCodes?.length ? ` · ${number.health.errorCodes.join(', ')}` : ''} ·{' '}
              {formatRelativeTime(number.health.checkedAt)}
            </span>
          ) : null}
        </Detail>
      </dl>
      {restriction && (
        <p className="text-[0.78125rem] text-sun-ink" title={`Since ${formatDateTime(restriction.since)}`}>
          Templates are refused: the WhatsApp account has no valid payment method (Meta {restriction.codes.join(', ') || 'payment'}, from{' '}
          {RESTRICTION_SOURCES[restriction.source] ?? restriction.source}). Replies inside the 24-hour window{' '}
          {number.status === 'verified' ? 'are going' : 'are allowed but not verified yet'}; if WhatsApp refuses one (free allowance used up), the number is
          blocked. AI replies stay off.
        </p>
      )}
      {number.routing && (
        <p className="text-[0.78125rem] text-sun-ink" title={`First seen ${formatDateTime(number.routing.firstSeenAt ?? number.routing.seenAt)}`}>
          WhatsApp conversation routing seen on this number ({ROUTING_SOURCES[number.routing.source] ?? number.routing.source}, {number.routing.count}×, last{' '}
          {formatRelativeTime(number.routing.seenAt)}): another app may own its chats. AI replies were stopped; check Conversation routing in Meta Business
          Settings before allowing them again.
        </p>
      )}
      {failure?.fbtraceId && (
        <p className="text-[0.75rem] text-muted">
          {failure.operation ? `${failure.operation} · ` : ''}fbtrace_id <span className="font-mono">{failure.fbtraceId}</span>
          {failure.messagingAccountId ? ` · Messaging account ${failure.messagingAccountId}` : ''}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {number.ai ? (
          <>
            <Pill size="sm" tone="mint">
              AI replies allowed{number.ai.activatedByName ? ` by ${number.ai.activatedByName}` : ''}
            </Pill>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={setAi.isPending}
              onClick={() =>
                setAi.mutate({ phoneNumberId: number.phoneNumberId, allow: false }, { onError: fail("Couldn't stop AI replies") })
              }
            >
              Stop AI replies
            </Button>
          </>
        ) : restriction ? (
          <span className="text-[0.78125rem] text-muted">AI replies stay off while the account has no valid payment method.</span>
        ) : number.status === 'verified' && number.sends ? (
          confirming ? (
            <div className="flex flex-wrap items-center gap-3 rounded-xl bg-page px-3 py-2">
              <label className="flex items-center gap-2 text-[0.8125rem]">
                <Checkbox checked={noOtherBot} onChange={(event) => setNoOtherBot(event.target.checked)} />
                No other system (ConvertWay&apos;s bot) answers {brand.label}&apos;s chats
              </label>
              <Button
                type="button"
                size="sm"
                disabled={!noOtherBot || setAi.isPending}
                onClick={() =>
                  setAi.mutate(
                    { phoneNumberId: number.phoneNumberId, allow: true },
                    {
                      onSuccess: () => {
                        setConfirming(false)
                        toast.success('AI replies allowed', aiMode === 'auto' ? 'Auto-reply can answer now.' : 'Auto-reply will answer once the brand is set to it.')
                      },
                      onError: fail("Couldn't allow AI replies"),
                    },
                  )
                }
              >
                Allow AI replies
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <Button type="button" size="sm" variant="secondary" onClick={() => setConfirming(true)}>
              Allow AI replies…
            </Button>
          )
        ) : (
          <span className="text-[0.78125rem] text-muted">AI replies need a verified number (a staff reply WhatsApp accepted).</span>
        )}
        {(number.status === 'refused' || number.status === 'blocked' || (restriction && restriction.source !== 'health')) && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={reset.isPending}
            onClick={() =>
              reset.mutate(
                { phoneNumberId: number.phoneNumberId },
                { onSuccess: () => toast.success('Set back to not verified', 'Staff can try sending again.'), onError: fail("Couldn't reset") },
              )
            }
          >
            Let staff try again
          </Button>
        )}
      </div>
    </li>
  )
}

/** A brand that has been independent: legacy sending stays blocked until released on purpose. */
function IndependentLock({ brand }) {
  const toast = useToast()
  const release = useReleaseIndependent()
  const [confirming, setConfirming] = useState(false)
  const [intended, setIntended] = useState(false)
  const lock = brand.independentLock
  if (!lock) return null
  if (!lock.blocksSending) {
    return (
      <p className="-mt-2 text-[0.78125rem] text-muted">
        Independent since {formatDateTime(lock.lockedAt)}: if its settings stop saying independent, {brand.label} stops sending
        rather than going back to legacy.
      </p>
    )
  }
  return (
    <Alert tone="warning">
      <div className="flex flex-col gap-2">
        <p>
          {brand.label} has sent on its own Messaging account ({lock.messagingAccountId}) since {formatDateTime(lock.lockedAt)}, but its
          settings no longer say independent, so it does not send: legacy messages name no account, and WhatsApp could bill the
          partner&apos;s. To stop sending use <b>disabled</b>. Allow legacy again only once that is intended.
        </p>
        {confirming ? (
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-[0.8125rem]">
              <Checkbox checked={intended} onChange={(event) => setIntended(event.target.checked)} />
              Legacy sending for {brand.label} is intended, even if the partner&apos;s account is billed
            </label>
            <Button
              type="button"
              size="sm"
              disabled={!intended || release.isPending}
              onClick={() =>
                release.mutate(
                  { brand: brand.brand },
                  {
                    onSuccess: () => {
                      setConfirming(false)
                      toast.success(`${brand.label}: legacy sending allowed`, 'The lock is released.')
                    },
                    onError: (error) => toast.error("Couldn't release the lock", error.message),
                  },
                )
              }
            >
              Allow legacy sending
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <div>
            <Button type="button" size="sm" variant="secondary" onClick={() => setConfirming(true)}>
              Allow legacy sending…
            </Button>
          </div>
        )}
      </div>
    </Alert>
  )
}

function BrandCard({ brand }) {
  const toast = useToast()
  const setSending = useSetBrandSending()
  const mode = MODE_INFO[brand.mode] ?? MODE_INFO.legacy
  return (
    <Card className="gap-4 py-5">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-[1rem] font-bold">{brand.label}</h3>
        <Pill tone={mode.tone} title={mode.hint}>
          {mode.label}
        </Pill>
        {!brand.valid && brand.mode !== 'disabled' && <Pill tone="rose">Not sending: setup problem</Pill>}
        <div className="ml-auto flex items-center gap-2 text-[0.8125rem] font-semibold">
          {setSending.isPending && <Spinner size={14} />}
          <span>{brand.sendingEnabled ? 'Sending on' : 'Sending off'}</span>
          <Switch
            checked={brand.sendingEnabled}
            disabled={setSending.isPending}
            label={`Sending from the CRM for ${brand.label}`}
            onChange={(enabled) =>
              setSending.mutate(
                { brand: brand.brand, enabled },
                {
                  onSuccess: () =>
                    enabled
                      ? toast.success(`${brand.label}: sending on`, 'AI replies stay off until allowed again.')
                      : toast.success(`${brand.label}: sending off`, 'Nothing is sent from the CRM for this brand.'),
                  onError: (error) => toast.error("Couldn't change sending", error.message),
                },
              )
            }
          />
        </div>
      </div>
      {!brand.sendingEnabled && brand.switchChangedAt && (
        <p className="-mt-2 text-[0.78125rem] text-muted">
          Switched off {formatRelativeTime(brand.switchChangedAt)}
          {brand.switchChangedByName ? ` by ${brand.switchChangedByName}` : ''}
          {brand.switchNote ? `: ${brand.switchNote}` : ''}
        </p>
      )}
      <IndependentLock brand={brand} />
      <dl className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        <Detail label="Outbound number">
          {brand.outboundNumber}
          {brand.outboundNumber && brand.outboundNumberSource === 'only_number' ? ' (its only number)' : ''}
        </Detail>
        <Detail label="Messaging account">{brand.messagingAccountId}</Detail>
        <Detail label="Template account">
          {brand.templateAccountId ?? (brand.templateSource === 'discovery' ? 'Legacy lookup' : null)}
          {brand.templateAccountId && brand.templateSource ? ` (${TEMPLATE_SOURCES[brand.templateSource] ?? brand.templateSource})` : ''}
        </Detail>
        <Detail label="Credentials">{CREDENTIALS[brand.credentialSource]}</Detail>
        <Detail label="App ID">{brand.appId}</Detail>
        <Detail label="AI mode">{AI_MODES[brand.aiMode] ?? brand.aiMode}</Detail>
        <Detail label="Standby copies">{brand.standbyLeads ? 'Kept, become leads' : 'Not kept'}</Detail>
      </dl>
      {brand.problems.length > 0 && (
        <Alert tone="error">
          <ul className="flex list-disc flex-col gap-1 pl-4">
            {brand.problems.map((problem) => (
              <li key={problem.code + problem.message}>{problem.message}</li>
            ))}
          </ul>
        </Alert>
      )}
      {brand.warnings.length > 0 && (
        <Alert tone="warning">
          <ul className="flex list-disc flex-col gap-1 pl-4">
            {brand.warnings.map((warning) => (
              <li key={warning.code + warning.message}>{warning.message}</li>
            ))}
          </ul>
        </Alert>
      )}
      <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
        {brand.numbers.map((number) => (
          <NumberRow key={number.phoneNumberId} brand={brand} number={number} aiMode={brand.aiMode} />
        ))}
      </ul>
    </Card>
  )
}

const REPORT_COLUMNS = [
  ['attempted', 'Attempted'],
  ['accepted', 'Accepted'],
  ['delivered', 'Delivered'],
  ['read', 'Read'],
  ['failed', 'Failed'],
  ['deliveryUnknown', 'Delivery unknown'],
]

function Report({ report, labels }) {
  const rows = Object.entries(report?.brands ?? {}).flatMap(([brand, counts]) =>
    ['staff', 'ai'].map((who) => ({ brand, who, counts: counts[who] })).filter((row) => row.counts.attempted > 0),
  )
  return (
    <Card className="gap-3 py-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-[1.0625rem] font-bold">Outgoing messages, last {report?.days ?? 30} days</h2>
        <p className="text-[0.8125rem] text-muted">
          From the CRM, by staff and by the AI. Read counts as delivered too. Messages WhatsApp refused straight away are counted
          only from this version on; nothing is guessed for older ones.
        </p>
      </div>
      {rows.length === 0 ? (
        <p className="py-6 text-center text-[0.875rem] text-muted">Nothing sent from the CRM in this period.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-[0.84375rem]">
            <thead className="text-[0.71875rem] font-semibold tracking-wide text-muted uppercase">
              <tr className="border-b border-line">
                <th className="py-2 pr-3">Brand</th>
                <th className="px-3 py-2">By</th>
                {REPORT_COLUMNS.map(([key, label]) => (
                  <th key={key} className="px-3 py-2 text-right">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.brand}-${row.who}`} className="border-b border-line-soft">
                  <td className="py-2.5 pr-3 font-semibold">{labels[row.brand] ?? row.brand}</td>
                  <td className="px-3 py-2.5">{row.who === 'ai' ? 'AI' : 'Staff'}</td>
                  {REPORT_COLUMNS.map(([key]) => (
                    <td key={key} className="px-3 py-2.5 text-right tabular-nums">
                      {row.counts[key]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

const UNHANDLED = {
  username_only: 'Customer writes with a username (no phone number): held in the queue, no lead yet',
  standby_not_kept: 'Standby copy not kept (brand not in WHATSAPP_STANDBY_LEADS)',
  echo_no_phone: "Another app's reply to a username: not kept",
  handover_no_phone: 'Handover for a username: chat not found',
  unknown_field: 'Webhook field the CRM does not handle',
  malformed: 'Event without the ids the CRM needs',
}

/** Webhook events the CRM did not add, counted only (never who or what). */
function Unhandled({ rows }) {
  if (!rows?.length) return null
  return (
    <Card className="gap-3 py-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-[1.0625rem] font-bold">Not added to the CRM, last 30 days</h2>
        <p className="text-[0.8125rem] text-muted">Counts only: who sent them and what they said are never kept here.</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[34rem] text-left text-[0.84375rem]">
          <thead className="text-[0.71875rem] font-semibold tracking-wide text-muted uppercase">
            <tr className="border-b border-line">
              <th className="py-2 pr-3">Brand</th>
              <th className="px-3 py-2">What</th>
              <th className="px-3 py-2 text-right">Count</th>
              <th className="px-3 py-2 text-right">Last</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.brand}-${row.reason}-${row.detail}`} className="border-b border-line-soft">
                <td className="py-2.5 pr-3 font-semibold">{row.label}</td>
                <td className="px-3 py-2.5">
                  {UNHANDLED[row.reason] ?? row.reason}
                  {row.detail ? <span className="text-muted"> · {row.detail}</span> : null}
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">{row.count}</td>
                <td className="px-3 py-2.5 text-right whitespace-nowrap">{formatRelativeTime(row.lastAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

/** WhatsApp → AI assistant → Sending (Developers): how each brand sends, and the controls. */
export function WhatsAppSendingTab() {
  const sending = useSending()
  const check = useCheckSending()
  const toast = useToast()
  const brands = sending.data?.brands ?? []
  const labels = Object.fromEntries(brands.map((brand) => [brand.brand, brand.label]))
  const globalProblems = sending.data?.issues?.problems ?? []
  const globalWarnings = sending.data?.issues?.warnings ?? []

  return (
    <div className="flex flex-col gap-5">
      <Card className="gap-3 py-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex max-w-3xl flex-col gap-1">
            <h2 className="text-[1.0625rem] font-bold">Sending from the CRM</h2>
            <p className="text-[0.8125rem] text-muted">
              Messages arrive on every number whatever is set here. A number is <b>verified</b> only when WhatsApp accepts a real
              message from it; the health check can only block one. Auto-reply needs a verified number and your permission for it,
              and stops again after any refusal or setup change. Error 10/2593181 is WhatsApp refusing permission; its cause
              isn&apos;t confirmed.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={check.isPending}
            onClick={() => check.mutate(undefined, { onError: (error) => toast.error("Couldn't check", error.message) })}
          >
            {check.isPending ? <Spinner size={14} /> : null}
            Check health now
          </Button>
        </div>
        {globalProblems.length > 0 && (
          <Alert tone="error">
            <ul className="flex list-disc flex-col gap-1 pl-4">
              {globalProblems.map((problem) => (
                <li key={problem.code + problem.message}>{problem.message}</li>
              ))}
            </ul>
          </Alert>
        )}
        {globalWarnings.length > 0 && (
          <Alert tone="warning">
            <ul className="flex list-disc flex-col gap-1 pl-4">
              {globalWarnings.map((warning) => (
                <li key={warning.code + warning.message}>{warning.message}</li>
              ))}
            </ul>
          </Alert>
        )}
      </Card>
      {sending.isPending ? (
        <Skeleton className="h-64 w-full rounded-section" />
      ) : sending.isError ? (
        <p className="text-[0.875rem] text-rose-ink">Couldn&apos;t load: {sending.error.message}</p>
      ) : brands.length === 0 ? (
        <p className="py-8 text-center text-[0.875rem] text-muted">No WhatsApp numbers are connected.</p>
      ) : (
        <>
          {brands.map((brand) => (
            <BrandCard key={brand.brand} brand={brand} />
          ))}
          <Report report={sending.data.report} labels={labels} />
          <Unhandled rows={sending.data.unhandled} />
        </>
      )}
    </div>
  )
}
