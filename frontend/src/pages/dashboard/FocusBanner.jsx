import { Avatar } from '../../components/ui/Avatar'
import { Button } from '../../components/ui/Button'
import { cn } from '../../lib/cn'
import { focus } from '../../mocks/dashboard'

const ONLINE_TONES = ['sky', 'mint', 'peach']

/** "Today's focus" banner: unattended leads and who is online to call them. */
export function FocusBanner() {
  const { waitingLeads, oldestWaiting, telecallersOnline, onlineSample } = focus
  const othersOnline = telecallersOnline - onlineSample.length

  return (
    <section className="flex flex-wrap items-center justify-between gap-5 rounded-section bg-accent-tint px-6.5 py-5.5">
      <div className="flex grow basis-90 flex-col gap-1.5">
        <span className="text-[0.71875rem] font-bold tracking-widest text-accent-ink uppercase">Today’s focus</span>
        <h2 className="text-[1.3125rem] font-bold tracking-[-0.015em]">
          {waitingLeads} new leads are waiting for their first call
        </h2>
        <span className="text-sm text-ink-3">The oldest one arrived {oldestWaiting} ago.</span>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2.5">
          <div className="flex">
            {onlineSample.map((name, index) => (
              <Avatar
                key={name}
                name={name}
                tone={ONLINE_TONES[index % ONLINE_TONES.length]}
                size="sm"
                className={cn('border-2 border-surface', index > 0 && '-ml-2.5')}
              />
            ))}
            {othersOnline > 0 && (
              <Avatar label={`+${othersOnline}`} tone="plain" size="sm" className="-ml-2.5 border-2 border-surface" />
            )}
          </div>
          <span className="text-[0.8125rem] text-ink-3">{telecallersOnline} telecallers online</span>
        </div>
        <Button variant="secondary" className="rounded-xl border-0 px-4.5">
          Auto-assign
        </Button>
        <Button className="rounded-xl px-4.5 shadow-none">Start calling</Button>
      </div>
    </section>
  )
}
