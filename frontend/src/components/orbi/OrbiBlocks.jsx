import { useEffect, useId, useState } from 'react'
import { Link } from 'react-router'
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useAssignLeads } from '../../api/leads'
import { sendDraft } from '../../api/orbi'
import { useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '../../api/keys'
import { CHART, useChartMotion } from '../../pages/dashboard/chartTheme'
import { ChartTooltipBox } from '../../pages/dashboard/charts'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { AnimatedNumber } from '../ui/AnimatedNumber'
import { Avatar } from '../ui/Avatar'
import { Button } from '../ui/Button'
import { Pill } from '../ui/Pill'
import { ArrowUpIcon, CheckCircleIcon, ChevronRightIcon, SendIcon } from '../icons'
import { toneFor } from '../../pages/leads/leadFormat'

/**
 * What Orbi's tools found, drawn from the data the server sent (never from the AI's words):
 * a number, a few numbers, a chart, a list of leads, people, a message draft, a link.
 */

const ist = (options) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', ...options })
const shortMoment = ist({ day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
const moment = (date) => (date ? shortMoment.format(new Date(date)) : '')

// Frosted cards, like the window they sit in.
const box = 'rounded-2xl border border-line/60 bg-surface/85 backdrop-blur'

function StatBlock({ block }) {
  return (
    <div className={cn(box, 'px-4 py-3')}>
      <p className="flex items-baseline gap-2">
        <AnimatedNumber value={block.value} className="text-[1.75rem] leading-none font-bold text-ink tabular-nums" />
        <span className="text-sm font-semibold text-ink-2">{block.label}</span>
      </p>
      {block.note && <p className="mt-1.5 text-xs text-muted first-letter:uppercase">{block.note}</p>}
    </div>
  )
}

function StatsBlock({ block }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {block.items.map((item) => (
        <div key={item.label} className={cn(box, 'px-3 py-2.5')}>
          <AnimatedNumber
            value={item.value}
            className={cn(
              'text-xl leading-none font-bold tabular-nums',
              item.tone === 'warn' ? 'text-peach-ink' : 'text-ink',
            )}
          />
          <p className="mt-1 text-[0.71875rem] leading-snug text-muted">{item.label}</p>
        </div>
      ))}
    </div>
  )
}

const countFormat = (value) => (value ? value.toLocaleString('en-IN') : '')

function ChartTooltip({ active, payload }) {
  if (!active || !payload?.length) return null
  const row = payload[0].payload
  return <ChartTooltipBox title={row.label} rows={[{ label: 'Leads', value: row.value.toLocaleString('en-IN') }]} />
}

function ChartBlock({ block }) {
  const motion = useChartMotion()
  const titleId = useId()
  const total = block.data.reduce((sum, item) => sum + item.value, 0)
  const table = (
    <table className="sr-only">
      <caption>{block.title}</caption>
      <tbody>
        {block.data.map((item) => (
          <tr key={item.label}>
            <th scope="row">{item.label}</th>
            <td>{item.value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )

  if (block.kind === 'time') {
    // Thin columns over time; only some labels fit, so let the axis skip.
    return (
      <figure className={cn(box, 'px-2 pt-3 pb-1')} aria-labelledby={titleId}>
        <figcaption id={titleId} className="px-2 text-xs font-semibold text-ink-2">
          {block.title}
        </figcaption>
        <div className="h-40" aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={block.data} margin={{ top: 12, right: 8, left: -18, bottom: 0 }} barCategoryGap="18%">
              <CartesianGrid vertical={false} stroke={CHART.grid} strokeDasharray="3 3" />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={false}
                tick={{ fill: CHART.axis, fontSize: 10 }}
                interval="preserveStartEnd"
                minTickGap={14}
              />
              <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: CHART.axis, fontSize: 10 }} width={40} />
              <Tooltip cursor={{ fill: 'var(--color-page)' }} content={<ChartTooltip />} />
              <Bar dataKey="value" fill={CHART.series[0]} radius={[4, 4, 0, 0]} maxBarSize={22} {...motion} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        {table}
      </figure>
    )
  }

  return (
    <figure className={cn(box, 'px-2 pt-3 pb-2')} aria-labelledby={titleId}>
      <figcaption id={titleId} className="px-2 text-xs font-semibold text-ink-2">
        {block.title}
        <span className="font-normal text-muted"> · {total.toLocaleString('en-IN')} in all</span>
      </figcaption>
      <div style={{ height: block.data.length * 30 + 8 }} aria-hidden="true">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={block.data} layout="vertical" margin={{ top: 4, right: 40, left: 0, bottom: 4 }} barCategoryGap={8}>
            <XAxis type="number" hide allowDecimals={false} />
            <YAxis
              type="category"
              dataKey="label"
              width={108}
              tickLine={false}
              axisLine={false}
              tick={{ fill: 'var(--color-ink-2)', fontSize: 11 }}
            />
            <Tooltip cursor={{ fill: 'var(--color-page)' }} content={<ChartTooltip />} />
            <Bar dataKey="value" fill={CHART.series[0]} radius={[0, 4, 4, 0]} maxBarSize={14} {...motion}>
              <LabelList dataKey="value" position="right" fill={CHART.ink} fontSize={11} fontWeight={600} formatter={countFormat} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      {table}
    </figure>
  )
}

function LeadsBlock({ block, onNavigate }) {
  if (!block.rows.length) {
    return <p className={cn(box, 'px-4 py-3 text-sm text-muted')}>No leads match.</p>
  }
  return (
    <div className={cn(box, 'overflow-hidden')}>
      <ul className="divide-y divide-line">
        {block.rows.map((row) => (
          <li key={row.id}>
            <Link
              to={`/leads?lead=${row.id}`}
              onClick={onNavigate}
              className={cn('flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-page', focusRing)}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[0.8125rem] font-semibold text-ink">{row.name}</span>
                <span className="block truncate text-[0.71875rem] text-muted">
                  {row.brand} · {row.owner ?? 'Unassigned'} ·{' '}
                  {row.followUpAt ? `call back ${moment(row.followUpAt)}` : moment(row.receivedAt)}
                </span>
              </span>
              <Pill tone={row.statusTone} size="sm">
                {row.status}
              </Pill>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

function PeopleBlock({ block, onPick }) {
  return (
    <div className={cn(box, 'overflow-hidden')}>
      {block.title && <p className="border-b border-line px-3 py-2 text-xs font-semibold text-ink-2 first-letter:uppercase">{block.title}</p>}
      <ul className="max-h-72 divide-y divide-line overflow-y-auto">
        {block.rows.map((person) => (
          <li key={person.id} className="flex items-center gap-3 px-3 py-2">
            <span className="relative">
              <Avatar name={person.name} userId={person.id} tone={toneFor(person.id)} size="sm" />
              {person.online && (
                <span className="absolute right-0 bottom-0 size-2.5 rounded-full bg-mint-solid ring-2 ring-surface" aria-label="Online" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[0.8125rem] font-semibold text-ink">{person.name}</span>
              <span className="block truncate text-[0.71875rem] text-muted">
                {[person.team, person.title || person.role].filter(Boolean).join(' · ') || 'No team'}
              </span>
            </span>
            {onPick && (
              <button
                type="button"
                onClick={() => onPick(person)}
                className={cn('rounded-lg px-2 py-1 text-xs font-semibold text-accent-ink hover:bg-accent-tint', focusRing)}
              >
                Message
              </button>
            )}
          </li>
        ))}
      </ul>
      {block.total > block.rows.length && (
        <p className="border-t border-line px-3 py-2 text-xs text-muted">
          Showing {block.rows.length} of {block.total}
        </p>
      )}
    </div>
  )
}

/** The message Orbi wrote. Nothing is sent until the person presses Send. */
function DraftBlock({ block, onChange, onNavigate }) {
  const queryClient = useQueryClient()
  const [text, setText] = useState(block.text)
  const [state, setState] = useState(block.sent ? 'sent' : block.cancelled ? 'cancelled' : 'draft')
  const [error, setError] = useState('')
  const textId = useId()

  async function send() {
    if (!text.trim()) return
    setState('sending')
    setError('')
    try {
      const conversation = await sendDraft({ userId: block.to.id, text: text.trim(), clientId: block.clientId })
      queryClient.invalidateQueries({ queryKey: queryKeys.chatConversations })
      setState('sent')
      onChange({ ...block, text: text.trim(), sent: true, conversationId: conversation.id })
    } catch (err) {
      setState('draft')
      setError(err.message || 'Could not send. Try again.')
    }
  }

  function cancel() {
    setState('cancelled')
    onChange({ ...block, cancelled: true })
  }

  if (state === 'cancelled') {
    return <p className={cn(box, 'px-4 py-3 text-sm text-muted')}>Message to {block.to.name} not sent.</p>
  }

  if (state === 'sent') {
    return (
      <div className={cn(box, 'flex items-start gap-3 px-4 py-3')}>
        <CheckCircleIcon size={20} className="mt-0.5 flex-none text-mint-ink" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink">Sent to {block.to.name}</p>
          <p className="mt-0.5 line-clamp-3 text-[0.8125rem] whitespace-pre-wrap text-ink-2">{block.text}</p>
          {block.conversationId && (
            <Link
              to={`/messages/${block.conversationId}`}
              onClick={onNavigate}
              className={cn('mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-accent-ink hover:underline', focusRing)}
            >
              Open chat <ChevronRightIcon size={13} />
            </Link>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className={cn(box, 'p-3 ring-1 ring-accent/25')}>
      <div className="mb-2 flex items-center gap-2">
        <Avatar name={block.to.name} userId={block.to.id} tone={toneFor(block.to.id)} size="sm" />
        <div className="min-w-0">
          <p className="text-[0.71875rem] font-semibold tracking-wide text-muted uppercase">Message to</p>
          <p className="truncate text-sm font-semibold text-ink">
            {block.to.name}
            {block.to.team && <span className="font-normal text-muted"> · {block.to.team}</span>}
          </p>
        </div>
      </div>
      <label htmlFor={textId} className="sr-only">
        Message to {block.to.name}
      </label>
      <textarea
        id={textId}
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={Math.min(6, Math.max(2, text.split('\n').length + Math.floor(text.length / 48)))}
        maxLength={3000}
        className="w-full resize-none rounded-lg border border-field-line bg-field px-3 py-2 text-[0.8125rem] text-ink outline-none focus:border-focus focus:bg-surface focus:ring-3 focus:ring-focus-ring"
      />
      {error && <p className="mt-1.5 text-xs text-rose-ink">{error}</p>}
      <div className="mt-2 flex items-center justify-between gap-2">
        <p className="text-[0.71875rem] text-muted">Check it, then press Send.</p>
        <div className="flex gap-1.5">
          <Button variant="ghost" size="sm" onClick={cancel} disabled={state === 'sending'}>
            Cancel
          </Button>
          <Button size="sm" onClick={send} disabled={state === 'sending' || !text.trim()} className="gap-1.5">
            <SendIcon size={15} />
            {state === 'sending' ? 'Sending…' : 'Send'}
          </Button>
        </div>
      </div>
    </div>
  )
}

function LinkBlock({ block, onNavigate }) {
  return (
    <Link
      to={block.to}
      onClick={onNavigate}
      className={cn(
        'inline-flex items-center gap-1.5 self-start rounded-full bg-accent-tint px-3 py-1.5 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent hover:text-white',
        focusRing,
      )}
    >
      {block.label}
      <ArrowUpIcon size={13} className="rotate-45" />
    </Link>
  )
}

function ReassignmentBlock({ block, onChange }) {
  const assign = useAssignLeads()
  const { from, to, dayStart, leadIds, outcome } = block
  const date = new Date(dayStart).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' })
  const expiresAt = Date.parse(dayStart) + 86400000
  const [expired, setExpired] = useState(() => Date.now() >= expiresAt)
  useEffect(() => {
    if (expired || outcome) return
    const timer = setTimeout(() => setExpired(true), Math.max(0, expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [expired, expiresAt, outcome])

  async function confirm() {
    try {
      const { assigned } = await assign.mutateAsync({
        leadIds,
        expectedOwnerId: from.id,
        assigneeId: to.id,
        dayStart,
      })
      onChange({ ...block, outcome: `Assigned ${assigned} of ${leadIds.length} to ${to.name}.` })
    } catch {
      // The mutation exposes the server error below.
    }
  }

  return (
    <div className="rounded-xl border border-line p-3 text-sm">
      <p className="font-semibold">{from.name} → {to.name}</p>
      <p className="mt-1">{leadIds.length} open {leadIds.length === 1 ? 'lead' : 'leads'} received on {date} (IST)</p>
      {outcome || expired ? (
        <p role="status">{outcome || 'Preview expired. Ask again for today.'}</p>
      ) : (
        <>
          <p className="my-2 text-xs text-muted">Ownership stays with {to.name} after today. Future leads are unaffected.</p>
          {assign.error && <p role="alert" className="text-xs text-rose-ink">{assign.error.message}</p>}
          <div className="flex flex-wrap justify-end gap-1">
            <Button variant="ghost" size="sm" disabled={assign.isPending} onClick={() => onChange({ ...block, outcome: 'Cancelled' })}>
              Cancel
            </Button>
            <Button size="sm" disabled={assign.isPending} onClick={confirm}>
              {assign.isPending ? 'Assigning…' : 'Confirm assignment'}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

/** All of a reply's blocks. `onBlockChange(index, block)` keeps a draft's state in the conversation. */
export function OrbiBlocks({ blocks, onBlockChange, onNavigate, onPickPerson }) {
  if (!blocks?.length) return null
  return (
    <div className="flex flex-col gap-2">
      {blocks.map((block, index) => {
        const key = `${block.type}-${index}`
        switch (block.type) {
          case 'stat':
            return <StatBlock key={key} block={block} />
          case 'stats':
            return <StatsBlock key={key} block={block} />
          case 'chart':
            return <ChartBlock key={key} block={block} />
          case 'leads':
            return <LeadsBlock key={key} block={block} onNavigate={onNavigate} />
          case 'people':
            return <PeopleBlock key={key} block={block} onPick={onPickPerson} />
          case 'reassignment':
            return <ReassignmentBlock key={key} block={block} onChange={(next) => onBlockChange(index, next)} />
          case 'draft':
            return (
              <DraftBlock
                key={block.clientId ?? key}
                block={block}
                onChange={(next) => onBlockChange(index, next)}
                onNavigate={onNavigate}
              />
            )
          case 'link':
            return <LinkBlock key={key} block={block} onNavigate={onNavigate} />
          default:
            return null
        }
      })}
    </div>
  )
}
