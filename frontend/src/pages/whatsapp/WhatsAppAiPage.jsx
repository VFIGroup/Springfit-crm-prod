import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '../../api/keys'
import {
  useAiCredit,
  useAiSettings,
  useAiStats,
  useAiTest,
  useCheckSendStatus,
  useSaveAiSettings,
  useSendStatus,
} from '../../api/whatsapp'
import { AlertIcon, CheckCircleIcon, SendIcon, SparkleIcon } from '../../components/icons'
import { PageHeader } from '../../components/PageHeader'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { Checkbox } from '../../components/ui/Checkbox'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Pill } from '../../components/ui/Pill'
import { Select } from '../../components/ui/Select'
import { Skeleton } from '../../components/ui/Skeleton'
import { Spinner } from '../../components/ui/Spinner'
import { Switch } from '../../components/ui/Switch'
import { Textarea } from '../../components/ui/Textarea'
import { useUrlParams } from '../../hooks/useUrlParams'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { Alert } from '../../components/ui/Alert'
import { AiUsageTab } from './AiUsageTab'
import { CREDIT_ALERT_LEVELS } from './creditLevels'

const TABS = [
  { key: 'usage', label: 'Usage & credit' },
  { key: 'settings', label: 'Settings' },
  { key: 'test', label: 'Test & compare' },
  { key: 'results', label: 'Results' },
]
const WALL_STYLE = {
  backgroundImage: 'radial-gradient(var(--color-chat-pattern) 1.1px, transparent 1.3px)',
  backgroundSize: '18px 18px',
}
const PROVIDER_LABELS = { anthropic: 'Claude (Anthropic)', openai: 'OpenAI' }
const PROVIDER_KEYS = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY' }
const rupees = (value) =>
  value === null || value === undefined ? '—' : `₹${Number(value).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`

function Tabs({ value, onChange }) {
  return (
    <div role="tablist" className="flex gap-1 rounded-control border border-line bg-surface p-1 shadow-xs">
      {TABS.map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          aria-selected={value === tab.key}
          onClick={() => onChange(tab.key)}
          className={cn(
            'flex h-8 cursor-pointer items-center rounded-[10px] px-3.5 text-[0.8125rem] font-semibold whitespace-nowrap transition-colors',
            focusRing,
            value === tab.key ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink',
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )
}

function ModelOptions({ models, withDefault }) {
  return (
    <>
      {withDefault && <option value="">Default model</option>}
      {['anthropic', 'openai'].map((provider) => (
        <optgroup key={provider} label={PROVIDER_LABELS[provider]}>
          {models
            .filter((model) => model.provider === provider)
            .map((model) => (
              <option key={model.key} value={model.key} disabled={!model.available}>
                {model.label} · {model.level} · ~{rupees(model.estimatePerLeadInr)}/lead
                {model.available ? '' : ' (no API key)'}
              </option>
            ))}
        </optgroup>
      ))}
    </>
  )
}

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

const SEND_STATUS_INFO = {
  ok: { label: 'Can send', tone: 'bg-mint text-mint-ink', icon: CheckCircleIcon },
  partner_billing: { label: "Paid by ConvertWay's partner: replies go from ConvertWay", tone: 'bg-sun text-sun-ink', icon: AlertIcon },
  no_access: { label: 'WhatsApp refused access', tone: 'bg-rose text-rose-ink', icon: AlertIcon },
  unknown: { label: 'Not checked yet', tone: 'bg-page text-ink-2', icon: AlertIcon },
}

/** Which numbers the CRM can send from. Auto-reply and staff replies wait on the others. */
function SendStatusCard({ brandLabels }) {
  const status = useSendStatus()
  const check = useCheckSendStatus()
  const toast = useToast()
  return (
    <Card className="gap-3 py-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-[1.0625rem] font-bold">Sending from the CRM</h2>
          <p className="text-[0.8125rem] text-muted">
            Messages arrive on every number. The CRM can only reply where WhatsApp allows it: numbers paid for through a
            partner's credit line can't be used yet, so Auto-reply skips them. Checked every 30 minutes, without messaging anyone.
          </p>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={check.isPending}
          onClick={() =>
            check.mutate(undefined, { onError: (error) => toast.error("Couldn't check", error.message) })
          }
        >
          {check.isPending ? <Spinner size={14} /> : null}
          Check now
        </Button>
      </div>
      {status.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : status.isError ? (
        <p className="text-[0.8125rem] text-rose-ink">Couldn't load the numbers.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {status.data.map((number) => {
            const info = SEND_STATUS_INFO[number.status] ?? SEND_STATUS_INFO.unknown
            const Icon = info.icon
            return (
              <li key={number.phoneNumberId} className="flex flex-wrap items-center justify-between gap-2 text-[0.8125rem]">
                <span className="font-semibold">
                  {brandLabels[number.brand] ?? number.brand}{' '}
                  <span className="font-normal text-muted">· {number.phoneNumberId}</span>
                </span>
                <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-semibold', info.tone)}>
                  <Icon size={14} />
                  {info.label}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

function SettingsTab({ data }) {
  const queryClient = useQueryClient()
  const save = useSaveAiSettings()
  const toast = useToast()
  const ids = useId()
  const [form, setForm] = useState(() => structuredClone(data.settings))
  const [openBrand, setOpenBrand] = useState(null)
  const dirty = JSON.stringify(form) !== JSON.stringify(data.settings)

  const setBrand = (brand, changes) =>
    setForm((current) => ({
      ...current,
      brands: current.brands.map((entry) => (entry.brand === brand ? { ...entry, ...changes } : entry)),
    }))

  async function submit(event) {
    event.preventDefault()
    try {
      await save.mutateAsync({
        model: form.model,
        instructions: form.instructions,
        humanWaitMinutes: Number(form.humanWaitMinutes),
        maxRepliesPerDay: Number(form.maxRepliesPerDay),
        orbiEnabled: form.orbiEnabled,
        orbiDailyLimit: Number(form.orbiDailyLimit),
        orbiOffRoles: form.orbiOffRoles ?? [],
        brands: form.brands.map(({ brand, mode, model, knowledge }) => ({ brand, mode, model: model || null, knowledge })),
      })
      // The Orbi button follows the switch straight away.
      queryClient.invalidateQueries({ queryKey: queryKeys.orbiStatus })
      toast.success('AI settings saved')
    } catch (error) {
      toast.error("Couldn't save", error.message)
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      {/* Providers */}
      <Card className="gap-3 py-5">
        <h2 className="text-[1.0625rem] font-bold">AI providers</h2>
        <div className="flex flex-wrap gap-3">
          {Object.entries(data.providers).map(([provider, ready]) => (
            <span
              key={provider}
              className={cn(
                'inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[0.8125rem] font-semibold',
                ready ? 'bg-mint text-mint-ink' : 'bg-sun text-sun-ink',
              )}
            >
              {ready ? <CheckCircleIcon size={15} /> : <AlertIcon size={15} />}
              {PROVIDER_LABELS[provider]}: {ready ? 'connected' : `no key (${PROVIDER_KEYS[provider]} on the server)`}
            </span>
          ))}
        </div>
        <p className="text-[0.8125rem] text-muted">
          Costs are estimates from the providers' price lists (about ₹{data.usdToInr} per $). Your provider's bill is the real
          number.
        </p>
      </Card>

      <SendStatusCard
        brandLabels={Object.fromEntries((data.settings.brands ?? []).map((entry) => [entry.brand, entry.label ?? entry.brand]))}
      />

      {/* Brands */}
      <Card className="gap-4 py-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h2 className="text-[1.0625rem] font-bold">Brands</h2>
            <p className="text-[0.8125rem] text-muted">
              <b>Suggest</b>: writes a reply for staff to check. <b>Auto-reply</b>: replies by itself until a person takes over.
              Switch Convertway's bot off for a brand before turning on Auto-reply, or customers get two answers.
            </p>
          </div>
          <FormField id={`${ids}-model`} label="Default model">
            <Select id={`${ids}-model`} value={form.model} onChange={(event) => setForm({ ...form, model: event.target.value })}>
              <ModelOptions models={data.models} />
            </Select>
          </FormField>
        </div>
        <div className="flex flex-col divide-y divide-line rounded-xl border border-line">
          {form.brands.map((entry) => (
            <div key={entry.brand} className="flex flex-col gap-3 px-4 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <span className="min-w-28 font-semibold">{entry.label}</span>
                {!entry.whatsappConnected && <Pill tone="neutral">WhatsApp not connected</Pill>}
                <div className="flex gap-1 rounded-full bg-page p-1" role="radiogroup" aria-label={`${entry.label} mode`}>
                  {data.modes.map((mode) => (
                    <button
                      key={mode.key}
                      type="button"
                      role="radio"
                      aria-checked={entry.mode === mode.key}
                      title={mode.description}
                      onClick={() => setBrand(entry.brand, { mode: mode.key })}
                      className={cn(
                        'h-7 cursor-pointer rounded-full px-3 text-[0.78125rem] font-semibold transition-colors',
                        focusRing,
                        entry.mode === mode.key
                          ? mode.key === 'auto'
                            ? 'bg-chat-unread text-white'
                            : mode.key === 'suggest'
                              ? 'bg-accent text-white'
                              : 'bg-surface text-ink shadow-xs'
                          : 'text-ink-3 hover:text-ink',
                      )}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
                <Select
                  variant="filter"
                  aria-label={`${entry.label} model`}
                  value={entry.model ?? ''}
                  onChange={(event) => setBrand(entry.brand, { model: event.target.value || null })}
                  wrapperClassName="min-w-60 flex-1 sm:flex-none"
                  className="h-9"
                >
                  <ModelOptions models={data.models} withDefault />
                </Select>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="ml-auto"
                  onClick={() => setOpenBrand(openBrand === entry.brand ? null : entry.brand)}
                >
                  {openBrand === entry.brand ? 'Hide brand info' : `Brand info${entry.knowledge ? ' ✓' : ''}`}
                </Button>
              </div>
              {openBrand === entry.brand && (
                <FormField
                  id={`${ids}-${entry.brand}-knowledge`}
                  label={`What the AI should know about ${entry.label}`}
                  hint="Offers, delivery times and areas, warranty, store timings, EMI, return policy, what never to promise. Prices and stores come from the CRM automatically."
                >
                  <Textarea
                    id={`${ids}-${entry.brand}-knowledge`}
                    rows={6}
                    maxLength={8000}
                    value={entry.knowledge}
                    onChange={(event) => setBrand(entry.brand, { knowledge: event.target.value })}
                    placeholder="e.g. Free delivery in 5–7 days in metros. 10-year warranty on Ortho range. No-cost EMI on cards above ₹15,000. Stores open 10 AM – 9 PM."
                  />
                </FormField>
              )}
            </div>
          ))}
        </div>
      </Card>

      {/* Behaviour */}
      <Card className="gap-4 py-5">
        <h2 className="text-[1.0625rem] font-bold">How it behaves</h2>
        <FormField
          id={`${ids}-instructions`}
          label="Instructions for every brand (optional)"
          hint="Tone, language, things to always or never say. The AI already keeps replies short, matches the customer's language and never invents prices."
        >
          <Textarea
            id={`${ids}-instructions`}
            rows={4}
            maxLength={4000}
            value={form.instructions}
            onChange={(event) => setForm({ ...form, instructions: event.target.value })}
            placeholder="e.g. Always greet with 'Namaste'. Mention the Diwali offer when they ask about prices."
          />
        </FormField>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            id={`${ids}-wait`}
            label="Step in after (minutes)"
            hint="After a sales person has replied, the AI answers a new customer message only if nobody does within this time, and tells them."
          >
            <Input
              id={`${ids}-wait`}
              type="number"
              min={1}
              max={1440}
              value={form.humanWaitMinutes}
              onChange={(event) => setForm({ ...form, humanWaitMinutes: event.target.value })}
            />
          </FormField>
          <FormField id={`${ids}-max`} label="Most AI replies per chat per day" hint="A cost and safety limit.">
            <Input
              id={`${ids}-max`}
              type="number"
              min={1}
              max={100}
              value={form.maxRepliesPerDay}
              onChange={(event) => setForm({ ...form, maxRepliesPerDay: event.target.value })}
            />
          </FormField>
        </div>
      </Card>

      {/* Orbi, the helper on every page */}
      <Card className="gap-4 py-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[1.0625rem] font-bold">Orbi, the CRM helper</h2>
            <p className="mt-1 text-[0.8125rem] text-muted">
              The round button at the bottom right of every page. Everyone can ask it about their own leads, find
              colleagues, draft messages and get help with the CRM. It always uses Claude Haiku 5.5 (the cheapest), sees
              only what each person can see, and never sends anything by itself. Its cost shows under Usage and credit.
            </p>
          </div>
          <Switch
            checked={form.orbiEnabled}
            onChange={(orbiEnabled) => setForm({ ...form, orbiEnabled })}
            label="Orbi on for everyone"
          />
        </div>
        <div className="sm:max-w-xs">
        <FormField
          id={`${ids}-orbi-limit`}
          label="Questions per person per day"
          hint="A cost limit. One question costs about ₹0.04."
        >
          <Input
            id={`${ids}-orbi-limit`}
            type="number"
            min={1}
            max={2000}
            disabled={!form.orbiEnabled}
            value={form.orbiDailyLimit}
            onChange={(event) => setForm({ ...form, orbiDailyLimit: event.target.value })}
          />
        </FormField>
        </div>
        {data.roles?.length > 0 && (
          <fieldset className="flex flex-col gap-2.5" disabled={!form.orbiEnabled}>
            <legend className="text-[0.8125rem] font-semibold">Who can use Orbi</legend>
            <p className="-mt-1 text-[0.75rem] text-muted">
              Untick a role to hide Orbi from everyone in it. New roles get Orbi. The Help page’s help bot stays on for
              everyone.
            </p>
            <div className="grid gap-x-5 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
              {data.roles.map((role) => {
                const off = (form.orbiOffRoles ?? []).includes(role.id)
                return (
                  <label key={role.id} className="flex items-center gap-2.5 text-[0.84375rem]">
                    <Checkbox
                      checked={!off}
                      onChange={() =>
                        setForm({
                          ...form,
                          orbiOffRoles: off
                            ? form.orbiOffRoles.filter((id) => id !== role.id)
                            : [...(form.orbiOffRoles ?? []), role.id],
                        })
                      }
                    />
                    {role.name}
                  </label>
                )
              })}
            </div>
          </fieldset>
        )}
      </Card>

      <div className="sticky bottom-4 flex justify-end">
        <Button type="submit" loading={save.isPending} disabled={!dirty} className="shadow-card">
          Save settings
        </Button>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------------------------------------
// Test & compare
// ---------------------------------------------------------------------------------------------

function TestColumn({ modelKey, models, customer, replies, onModelChange, removable, onRemove }) {
  const model = models.find((item) => item.key === modelKey)
  // Interleave the customer's messages with this model's replies.
  const turns = customer.flatMap((text, index) => [{ from: 'customer', text }, ...(replies[index] ? [replies[index]] : [])])
  const total = replies.reduce((sum, reply) => sum + (reply?.costInr ?? 0), 0)
  // The chat scrolls inside the column (not the page), and follows new messages.
  const listRef = useRef(null)
  useEffect(() => {
    const list = listRef.current
    if (list) list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' })
  }, [turns.length, replies])
  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-line">
      <div className="flex items-center gap-2 border-b border-line bg-surface px-3 py-2">
        <Select
          variant="filter"
          aria-label="Model"
          value={modelKey}
          onChange={(event) => onModelChange(event.target.value)}
          wrapperClassName="flex-1"
          className="h-9"
        >
          <ModelOptions models={models} />
        </Select>
        {removable && (
          <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
            Remove
          </Button>
        )}
      </div>
      <div ref={listRef} className="flex h-[26rem] flex-col gap-2 overflow-y-auto overscroll-contain bg-chat-wall p-3" style={WALL_STYLE}>
        {turns.length === 0 && (
          <p className="m-auto rounded-lg bg-bubble-in px-3 py-2 text-[0.8125rem] text-bubble-meta shadow-sm">
            Type a customer message below
          </p>
        )}
        {turns.map((turn, index) =>
          turn.from === 'customer' ? (
            <div key={index} className="max-w-[85%] self-start rounded-lg rounded-tl-none bg-bubble-in px-3 py-2 text-[0.875rem] text-bubble-ink shadow-sm">
              {turn.text}
            </div>
          ) : turn.pending ? (
            <div key={index} className="flex items-center gap-2 self-end rounded-lg bg-bubble-out px-3 py-2 text-[0.8125rem] text-bubble-meta shadow-sm">
              <Spinner size={14} /> {model?.label ?? modelKey} is thinking…
            </div>
          ) : turn.error ? (
            <div key={index} className="max-w-[85%] self-end rounded-lg bg-rose px-3 py-2 text-[0.8125rem] text-rose-ink">
              {turn.error}
            </div>
          ) : (
            <div key={index} className="flex max-w-[85%] flex-col items-end gap-1 self-end">
              <div className="rounded-lg rounded-tr-none bg-bubble-out px-3 py-2 text-[0.875rem] whitespace-pre-wrap text-bubble-ink shadow-sm">
                {turn.reply ?? <span className="text-bubble-meta italic">No reply (the AI decided this needs no answer)</span>}
              </div>
              {turn.actions?.length > 0 && (
                <div className="flex flex-wrap justify-end gap-1">
                  {turn.actions.map((action, actionIndex) => (
                    <Pill key={actionIndex} tone={action.name.startsWith('alert_team') ? 'peach' : 'sky'} size="sm" title={action.note}>
                      {action.name.replace('alert_team:', 'Alert: ').replace('save_customer_details', 'Saved details').replace('_', ' ')}
                    </Pill>
                  ))}
                </div>
              )}
              <span className="text-[0.6875rem] text-bubble-meta">
                {(turn.durationMs / 1000).toFixed(1)} s · {rupees(turn.costInr)} · {turn.usage?.input + turn.usage?.cachedInput} in /{' '}
                {turn.usage?.output} out tokens
              </span>
            </div>
          ),
        )}
      </div>
      <div className="border-t border-line bg-surface px-3 py-2 text-[0.75rem] text-muted">
        Total for this chat: <b className="text-ink">{rupees(Math.round(total * 100) / 100)}</b>
      </div>
    </div>
  )
}

function TestTab({ data }) {
  const test = useAiTest()
  const ids = useId()
  const brands = data.settings.brands
  const firstAvailable = data.models.find((model) => model.available)?.key ?? data.settings.model
  const [brand, setBrand] = useState(brands.find((entry) => entry.whatsappConnected)?.brand ?? brands[0].brand)
  const [columns, setColumns] = useState(() => [data.settings.model || firstAvailable])
  const [customer, setCustomer] = useState([])
  // replies[column][turn] = { reply, actions, costInr, durationMs, usage } | { pending } | { error }
  const [replies, setReplies] = useState([[]])
  const [text, setText] = useState('')
  const busy = replies.some((column) => column.some((reply) => reply?.pending))

  function reset() {
    setCustomer([])
    setReplies(columns.map(() => []))
  }

  async function send(event) {
    event.preventDefault()
    const message = text.trim()
    if (!message || busy) return
    const turn = customer.length
    const nextCustomer = [...customer, message]
    setCustomer(nextCustomer)
    setText('')
    setReplies((current) => current.map((column) => [...column.slice(0, turn), { pending: true }]))
    await Promise.all(
      columns.map(async (modelKey, columnIndex) => {
        // This model's own chat so far: customer messages and its own replies.
        const history = nextCustomer.flatMap((customerText, index) => {
          const own = replies[columnIndex]?.[index]
          return [
            { from: 'customer', text: customerText },
            ...(index < turn && own?.reply ? [{ from: 'business', text: own.reply }] : []),
          ]
        })
        let result
        try {
          result = await test.mutateAsync({ brand, model: modelKey, messages: history })
        } catch (error) {
          result = { error: error.message }
        }
        setReplies((current) =>
          current.map((column, index) => (index === columnIndex ? [...column.slice(0, turn), result] : column)),
        )
      }),
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="gap-4 py-5">
        <div className="flex flex-wrap items-end gap-3">
          <FormField id={`${ids}-brand`} label="Brand (uses its saved brand info)">
            <Select
              id={`${ids}-brand`}
              value={brand}
              onChange={(event) => {
                setBrand(event.target.value)
                reset()
              }}
            >
              {brands.map((entry) => (
                <option key={entry.brand} value={entry.brand}>
                  {entry.label}
                </option>
              ))}
            </Select>
          </FormField>
          <div className="ml-auto flex gap-2">
            {columns.length < 3 && (
              <Button
                type="button"
                variant="soft"
                onClick={() => {
                  const next = data.models.find((model) => model.available && !columns.includes(model.key))?.key ?? firstAvailable
                  setColumns([...columns, next])
                  setReplies([...replies.map(() => []), []])
                  setCustomer([])
                }}
              >
                + Compare another model
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={reset} disabled={busy || customer.length === 0}>
              New test chat
            </Button>
          </div>
        </div>
        <p className="text-[0.8125rem] text-muted">
          Nothing is sent on WhatsApp and nothing is saved on leads: alerts and saved details only show as labels. Each model
          gets the same customer messages, so you can compare their answers, speed and cost.
        </p>
      </Card>

      <div className="flex flex-col gap-3 lg:flex-row">
        {columns.map((modelKey, index) => (
          <TestColumn
            key={index}
            modelKey={modelKey}
            models={data.models}
            customer={customer}
            replies={replies[index] ?? []}
            removable={columns.length > 1}
            onRemove={() => {
              setColumns(columns.filter((_, columnIndex) => columnIndex !== index))
              setReplies(replies.filter((_, columnIndex) => columnIndex !== index))
            }}
            onModelChange={(value) => {
              // A different model: start the test chat again so every column answers the same messages.
              setColumns(columns.map((key, columnIndex) => (columnIndex === index ? value : key)))
              setCustomer([])
              setReplies(columns.map(() => []))
            }}
          />
        ))}
      </div>

      <form onSubmit={send} className="flex items-end gap-2 rounded-xl border border-line bg-surface p-2.5">
        <label htmlFor={`${ids}-text`} className="sr-only">
          Customer message
        </label>
        <Textarea
          id={`${ids}-text`}
          rows={1}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) send(event)
          }}
          placeholder="Type as the customer, e.g. “Queen size ortho ka price kya hai? Pune mein delivery hogi?”"
          className="min-h-10 flex-1 resize-none bg-field py-2.5"
        />
        <Button type="submit" disabled={!text.trim() || busy} className="gap-2">
          {busy ? <Spinner size={16} /> : <SendIcon size={16} />} Send
        </Button>
      </form>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------------------------

function ResultsTab() {
  const [days, setDays] = useState(30)
  const stats = useAiStats(days)
  const rows = stats.data?.models ?? []

  return (
    <Card className="gap-4 py-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-[1.0625rem] font-bold">How each model is doing</h2>
          <p className="text-[0.8125rem] text-muted">
            Real chats only (Auto-reply). Staff rate AI messages with 👍 / 👎 in the chat. Test runs are counted apart.
          </p>
        </div>
        <Select variant="filter" value={days} onChange={(event) => setDays(Number(event.target.value))} aria-label="Period" className="h-9">
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
        </Select>
      </div>
      {stats.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : rows.length === 0 ? (
        <p className="py-8 text-center text-[0.875rem] text-muted">No AI activity yet in this period.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] text-left text-[0.84375rem]">
            <thead className="text-[0.71875rem] font-semibold tracking-wide text-muted uppercase">
              <tr className="border-b border-line">
                <th className="py-2 pr-3">Model</th>
                <th className="px-3 py-2 text-right">Leads</th>
                <th className="px-3 py-2 text-right">AI replies</th>
                <th className="px-3 py-2 text-right">Staff rating</th>
                <th className="px-3 py-2 text-right">Handed over</th>
                <th className="px-3 py-2 text-right">Errors</th>
                <th className="px-3 py-2 text-right">Avg time</th>
                <th className="px-3 py-2 text-right">Cost</th>
                <th className="px-3 py-2 text-right">Per lead</th>
                <th className="py-2 pl-3 text-right">Tests</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const rated = row.ratings.up + row.ratings.down
                return (
                  <tr key={row.model} className="border-b border-line-soft">
                    <td className="py-2.5 pr-3 font-semibold">{row.label}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{row.auto.leads}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{row.auto.replies}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">
                      {rated ? `${Math.round((row.ratings.up / rated) * 100)}% 👍 (${row.ratings.up}/${rated})` : '—'}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{row.auto.handovers}</td>
                    <td className={cn('px-3 py-2.5 text-right tabular-nums', row.auto.errors > 0 && 'font-semibold text-rose-ink')}>
                      {row.auto.errors}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{row.auto.avgSeconds ? `${row.auto.avgSeconds} s` : '—'}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{rupees(row.auto.costInr)}</td>
                    <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{rupees(row.costPerLeadInr)}</td>
                    <td className="py-2.5 pl-3 text-right text-muted tabular-nums">
                      {row.test.runs} · {rupees(row.test.costInr)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

// ---------------------------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------------------------

/** WhatsApp → AI assistant (whatsapp.manage): settings, a test screen to compare models, results. */
/** A warning on every tab while a provider's credit is running low (the Usage & credit tab has the detail). */
function CreditBanner({ onOpen, onUsageTab }) {
  const credit = useAiCredit()
  const short = (credit.data?.providers ?? []).filter((provider) => CREDIT_ALERT_LEVELS.includes(provider.level))
  if (!short.length) return null
  const empty = short.some((provider) => provider.level === 'empty')
  const names = short.map((provider) => provider.label).join(' and ')
  return (
    <Alert tone={empty ? 'error' : 'warning'} className="flex flex-wrap items-center justify-between gap-3">
      <span>
        {empty
          ? `${names} credit has run out. The AI can't reply until credit is added.`
          : `${names} credit is running low. Add credit before it runs out so the AI keeps replying.`}
      </span>
      {!onUsageTab && (
        <Button size="sm" variant="secondary" onClick={onOpen}>
          Open Usage &amp; credit
        </Button>
      )}
    </Alert>
  )
}

export function WhatsAppAiPage() {
  const settings = useAiSettings()
  const [params, update] = useUrlParams()
  const tab = TABS.some((item) => item.key === params.get('tab')) ? params.get('tab') : 'usage'
  const activeBrands = useMemo(
    () => (settings.data?.settings.brands ?? []).filter((brand) => brand.mode !== 'off'),
    [settings.data],
  )

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="AI assistant"
        eyebrow={
          settings.data
            ? activeBrands.length
              ? `On for ${activeBrands.map((brand) => `${brand.label} (${brand.mode === 'auto' ? 'auto-reply' : 'suggest'})`).join(', ')}`
              : 'Off for every brand'
            : 'WhatsApp'
        }
        badge={<SparkleIcon size={22} className="text-accent-ink" />}
        actions={<Tabs value={tab} onChange={(next) => update({ tab: next })} />}
      />
      <CreditBanner onOpen={() => update({ tab: 'usage' })} onUsageTab={tab === 'usage'} />
      {tab === 'usage' && <AiUsageTab />}
      {tab !== 'usage' && settings.isPending && <Skeleton className="h-96 w-full rounded-section" />}
      {tab !== 'usage' && settings.isError && <p className="text-[0.875rem] text-rose-ink">Couldn't load: {settings.error.message}</p>}
      {/* Re-created when the saved settings change, so the form starts from what was saved. */}
      {settings.data && tab === 'settings' && <SettingsTab key={JSON.stringify(settings.data.settings)} data={settings.data} />}
      {settings.data && tab === 'test' && <TestTab data={settings.data} />}
      {tab === 'results' && <ResultsTab />}
    </div>
  )
}
