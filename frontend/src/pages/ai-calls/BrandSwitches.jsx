import { useConfirm } from '../../components/confirm/useConfirm'
import { Card, CardHeader } from '../../components/ui/Card'
import { Select } from '../../components/ui/Select'
import { Switch } from '../../components/ui/Switch'
import { formatRelativeTime, plural } from '../../lib/format'
import { brandColor } from '../distribution/distributionFormat'

const INCOMING = {
  off: 'Off: staff answer',
  backup: 'When staff don’t answer',
  all: 'All calls',
}

/** The forwarding itself is set in MyOperator; the CRM can't change it. */
const STEPS = {
  off: (brand) => `In MyOperator, set ${brand.label}’s staff call flow as primary. Until you do, calls keep reaching the AI.`,
  backup: (brand) =>
    `In MyOperator, set ${brand.label}’s call flow that rings staff first and then the user “AI – ${brand.label}” (${brand.number}) as primary. Until you do, nothing changes for callers.`,
  all: (brand) =>
    `In MyOperator, set ${brand.label}’s call flow that rings “AI – ${brand.label}” (${brand.number}) first, then staff, as primary. Until you do, nothing changes for callers.`,
}

/** What MyOperator really does with the brand's calls, from the calls that arrived. */
function whatHappens({ incoming, phone }) {
  if (phone.total === 0) return { text: 'No calls in 7 days' }
  const text = `7 days: ${plural(phone.total, 'call')}, AI answered ${phone.byAi}, staff ${phone.byStaff}`
  if (incoming === 'off' && phone.byAi > 0) return { text: `${text}. Last by the AI ${formatRelativeTime(phone.lastByAi)}` }
  if (incoming !== 'off' && phone.byAi === 0) return { text: `${text}. None reached the AI: check MyOperator`, warn: true }
  return { text }
}

function BrandRow({ brand, mode, saving, onChange }) {
  const confirm = useConfirm()
  const actual = whatHappens(brand)

  async function setIncoming(incoming) {
    const ok = await confirm({
      title: incoming === 'off' ? `Staff answer ${brand.label}’s calls again?` : `AI answers for ${brand.label}: ${INCOMING[incoming].toLowerCase()}?`,
      body: `This saves your choice in the CRM. The calls themselves are forwarded by MyOperator, so do this too: ${STEPS[incoming](brand)}`,
      confirmLabel: 'Save',
    })
    if (ok) await onChange({ brands: { [brand.key]: { incoming } } }, STEPS[incoming](brand))
  }

  async function setOutgoing(outgoing) {
    if (outgoing) {
      const ok = await confirm({
        title: `Let the AI call ${brand.label}’s new enquiries?`,
        body: `Only enquiries that arrive from now on. ${mode === 'live' ? 'Real customers will be called.' : 'Nobody is called yet: the server only allows a trial run or nothing at the moment.'} TRAI asks for AI calls to be declared to the phone operator first.`,
        confirmLabel: 'Switch on',
      })
      if (!ok) return
    }
    await onChange(
      { brands: { [brand.key]: { outgoing } } },
      outgoing ? `The AI calls ${brand.label}’s new enquiries from now on.` : `The AI no longer calls ${brand.label}’s enquiries.`,
    )
  }

  const whyNoCalls = !brand.hasAgents.outgoing
    ? 'No calling agent yet'
    : !brand.canCall
      ? 'Needs a Bolna number first'
      : !brand.staffCallsKnown
      ? 'Needs calling from the CRM first, so the AI can see who staff already called'
      : null

  return (
    <li className="grid gap-x-6 gap-y-3 px-6 py-4 lg:grid-cols-[minmax(9rem,1fr)_minmax(0,1.7fr)_minmax(0,1.3fr)] lg:items-start">
      <div className="flex flex-col gap-0.5">
        <span className="flex items-center gap-2 text-[0.9375rem] font-bold">
          <span className="size-2 flex-none rounded-full" style={{ background: brandColor(brand.key) }} aria-hidden="true" />
          {brand.label}
        </span>
        <span className="text-[0.75rem] text-muted tabular-nums">{brand.number ?? (brand.hasAgents.incoming ? 'Agent connected, no number yet' : 'No AI agent yet')}</span>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-[0.75rem] font-semibold text-muted">AI answers incoming calls</span>
        <Select
          aria-label={`When the AI answers ${brand.label}’s calls`}
          className="h-10"
          value={brand.incoming}
          disabled={saving || (!brand.canAnswer && brand.incoming === 'off')}
          onChange={(event) => setIncoming(event.target.value)}
        >
          {Object.entries(INCOMING).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </Select>
        <span className={actual.warn ? 'text-[0.75rem] font-semibold text-sun-ink' : 'text-[0.75rem] text-muted'}>{actual.text}</span>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-[0.75rem] font-semibold text-muted">AI calls new enquiries</span>
        <span className="flex h-10 items-center gap-2.5">
          <Switch
            checked={brand.outgoing}
            disabled={saving || (!brand.outgoing && Boolean(whyNoCalls))}
            onChange={setOutgoing}
            label={`AI calls ${brand.label}’s new enquiries`}
          />
          <span className="text-[0.84375rem] font-semibold">{brand.outgoing ? 'On' : 'Off'}</span>
        </span>
        <span className="text-[0.75rem] text-muted">
          {whyNoCalls ?? `7 days: ${plural(brand.placed.week, 'call')}, spoke to ${brand.placed.spoke}`}
        </span>
      </div>
    </li>
  )
}

export function BrandSwitches({ brands, ...rest }) {
  return (
    <Card className="gap-0 px-0 py-0">
      <CardHeader
        className="border-b border-line-soft px-6 py-4"
        title="Brands"
        subtitle="Forwarding calls to the AI is switched in MyOperator. Choose here what you set there; the line under it shows what really happens."
      />
      <ul className="flex flex-col divide-y divide-line-soft">
        {brands.map((brand) => (
          <BrandRow key={brand.key} brand={brand} {...rest} />
        ))}
      </ul>
    </Card>
  )
}
