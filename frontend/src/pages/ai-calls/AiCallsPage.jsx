import { useAiCallOverview, useSaveAiCallSettings } from '../../api/aiCalls'
import { useConfirm } from '../../components/confirm/useConfirm'
import { PageHeader } from '../../components/PageHeader'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Pill } from '../../components/ui/Pill'
import { Skeleton } from '../../components/ui/Skeleton'
import { plural } from '../../lib/format'
import { AiCallLimits } from './AiCallLimits'
import { AiCallList } from './AiCallList'
import { BrandSwitches } from './BrandSwitches'

const MODES = {
  off: { tone: 'neutral', label: 'AI doesn’t call anyone' },
  dry_run: { tone: 'sun', label: 'Trial run: lists who it would call' },
  live: { tone: 'mint', label: 'AI may call customers' },
}

function Fact({ label, value, hint }) {
  return (
    <div className="flex flex-col gap-1 rounded-control border border-line bg-surface px-4 py-3.5">
      <span className="text-[0.75rem] font-semibold text-muted">{label}</span>
      <span className="text-lg font-bold">{value}</span>
      {hint && <span className="text-[0.75rem] text-muted">{hint}</span>}
    </div>
  )
}

/** This week over all brands, both directions. */
function totals(brands) {
  const sum = (pick) => brands.reduce((total, brand) => total + pick(brand.answered) + pick(brand.placed), 0)
  return {
    today: sum((calls) => calls.today),
    week: sum((calls) => calls.week),
    minutes: sum((calls) => calls.minutes),
    usd: sum((calls) => calls.usd),
    callbacks: sum((calls) => calls.callbacks),
  }
}

/**
 * AI calls (Super Admin and Developer): which brands the Bolna AI answers for, and which new
 * enquiries it calls. docs/ai-calls.md
 */
export function AiCallsPage() {
  const overview = useAiCallOverview()
  const save = useSaveAiCallSettings()
  const confirm = useConfirm()
  const toast = useToast()
  const data = overview.data
  const week = data && totals(data.brands)
  const mode = MODES[data?.mode]

  /** Saves a change; says so, or says why not. */
  async function change(body, message) {
    try {
      await save.mutateAsync(body)
      toast.success('Saved', message)
      return true
    } catch (error) {
      toast.error('Couldn’t save', error.message)
      return false
    }
  }

  async function toggleStop() {
    if (!data.stopped) return change({ stopped: true }, 'The AI won’t call anyone until you allow it again.')
    const ok = await confirm({
      title: 'Let the AI call customers again?',
      body: 'Brands whose “calls new enquiries” switch is on start again.',
      confirmLabel: 'Allow calls',
    })
    if (ok) await change({ stopped: false }, 'The AI can call customers again.')
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="AI calls"
        eyebrow="Calls the AI answers, and new enquiries it calls"
        badge={mode && <Pill tone={data.stopped ? 'rose' : mode.tone}>{data.stopped ? 'Calling stopped' : mode.label}</Pill>}
        actions={
          data && (
            <Button variant="secondary" loading={save.isPending} onClick={toggleStop}>
              {data.stopped ? 'Allow AI to call again' : 'Stop all calls by the AI'}
            </Button>
          )
        }
      />

      {overview.isError && <Alert>{overview.error.message}</Alert>}
      {overview.isPending && <Skeleton className="h-72 w-full rounded-section" />}

      {data && (
        <>
          {!data.configured && (
            <Alert tone="info">
              Bolna isn’t connected on this server yet, so nothing here calls or answers anyone. The steps are in docs/ai-calls.md.
            </Alert>
          )}
          {data.configured && !data.webhookReady && (
            <Alert tone="warning">Bolna can’t report calls yet: the webhook key is missing on the server (docs/ai-calls.md).</Alert>
          )}
          {data.wallet?.error && <Alert tone="warning">The CRM can’t reach Bolna right now. {data.wallet.error}</Alert>}

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Fact label="AI calls today" value={week.today} hint={`${week.week} in 7 days`} />
            <Fact label="Need a call back" value={week.callbacks} hint="in 7 days" />
            <Fact label="Spent on calls" value={`$${week.usd.toFixed(2)}`} hint={`${plural(week.minutes, 'minute')} in 7 days, before GST`} />
            <Fact
              label="Left in Bolna’s wallet"
              value={Number.isFinite(data.wallet?.usd) ? `$${data.wallet.usd.toFixed(2)}` : '–'}
              hint="When it runs out, the AI stops answering"
            />
          </div>

          <BrandSwitches brands={data.brands} mode={data.mode} saving={save.isPending} onChange={change} />
          <AiCallLimits key={JSON.stringify(data.limits)} limits={data.limits} saving={save.isPending} onSave={change} />
          <AiCallList notMatched={data.notMatched} brands={data.brands} />
        </>
      )}
    </div>
  )
}
