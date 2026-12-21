import { Link } from 'react-router'
import { useStudioTeamUpdate } from '../../api/distribution'
import { HotelIcon, PauseIcon, PlayIcon, UserPlusIcon, UsersIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { useConfirm } from '../../components/confirm/useConfirm'
import { Avatar } from '../../components/ui/Avatar'
import { Card } from '../../components/ui/Card'
import { EmptyState } from '../../components/ui/EmptyState'
import { Pill } from '../../components/ui/Pill'
import { Switch } from '../../components/ui/Switch'
import { cn } from '../../lib/cn'
import { formatRelativeTime, plural } from '../../lib/format'
import { isHotel, teamLeadsLabel } from '../../lib/leadTypes'
import { focusRing } from '../../lib/styles'
import { toneFor } from '../leads/leadFormat'
import { brandColor, METHODS } from './distributionFormat'

function MethodPicker({ team, onChange, disabled }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div role="radiogroup" aria-label={`How ${team.name} shares leads`} className="grid gap-2 sm:grid-cols-3">
        {METHODS.map((method) => {
          const selected = team.method === method.key
          return (
            <button
              key={method.key}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => !selected && onChange(method.key)}
              className={cn(
                'flex cursor-pointer flex-col gap-0.5 rounded-xl border px-3 py-2.5 text-left transition-all disabled:cursor-not-allowed',
                selected
                  ? 'border-focus bg-lavender/60 shadow-[0_0_0_3px_var(--color-focus-ring)]'
                  : 'border-line hover:bg-page',
                focusRing,
              )}
            >
              <span className={cn('text-[0.8125rem] font-bold', selected ? 'text-accent-ink' : 'text-ink')}>
                {method.label}
              </span>
              <span className="text-[0.71875rem] leading-snug text-muted">{method.hint}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function WeightStepper({ member, onChange, disabled }) {
  const button =
    'flex size-7 cursor-pointer items-center justify-center rounded-lg text-[0.9375rem] font-bold text-ink-2 hover:bg-page disabled:cursor-not-allowed disabled:opacity-40'
  return (
    <span className="inline-flex items-center gap-0.5 rounded-xl border border-line bg-surface p-0.5">
      <button
        type="button"
        aria-label={`Lower ${member.name}'s weight`}
        disabled={disabled || member.weight <= 1}
        onClick={() => onChange(member.weight - 1)}
        className={cn(button, focusRing)}
      >
        −
      </button>
      <span className="w-6 text-center text-[0.8125rem] font-bold tabular-nums" aria-label="Weight">
        {member.weight}×
      </span>
      <button
        type="button"
        aria-label={`Raise ${member.name}'s weight`}
        disabled={disabled || member.weight >= 5}
        onClick={() => onChange(member.weight + 1)}
        className={cn(button, focusRing)}
      >
        +
      </button>
    </span>
  )
}

function memberStatus(member) {
  if (!member.canTakeLeads) return { label: 'Can’t take leads', tone: 'neutral', hint: 'Their role can’t view and update leads' }
  if (!member.inRotation) return { label: 'Paused', tone: 'sun' }
  if (member.atCap) return { label: 'At limit', tone: 'peach' }
  if (member.isNext) return { label: 'Next', tone: 'mint' }
  return null
}

function TeamCard({ team, brandLabel }) {
  const update = useStudioTeamUpdate()
  const toast = useToast()
  const confirm = useConfirm()
  const ordered = [...team.members].sort(
    (a, b) => (a.position ?? 1e9) - (b.position ?? 1e9) || a.name.localeCompare(b.name),
  )
  const maxOpen = Math.max(1, ...team.members.map((member) => member.open))
  const busyFor = (userId) => update.isPending && update.variables?.userId === userId
  const leads = teamLeadsLabel(team, brandLabel) // "Springfit" or "Springfit hotel"

  // Asks first when `question` is given (see useConfirm), then saves.
  async function save(changes, done, question) {
    if (question && !(await confirm(question))) return
    update.mutate(
      { teamId: team.id, ...changes },
      {
        onSuccess: () => done && toast.success(done),
        onError: (error) => toast.error('Couldn’t save', error.message),
      },
    )
  }

  return (
    <Card className="gap-5 px-5 py-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="size-2.5 rounded-full"
              style={{ background: brandColor(team.brand), boxShadow: `0 0 0 4px ${brandColor(team.brand)}26` }}
            />
            <h3 className="text-[1.0625rem] font-bold">{team.name}</h3>
            <Pill tone="neutral">{brandLabel(team.brand)}</Pill>
            {isHotel(team) && (
              <Pill tone="sun" className="gap-1">
                <HotelIcon size={12} strokeWidth={2.2} />
                Hotel leads
              </Pill>
            )}
          </div>
          <span className="text-xs text-muted">
            {plural(team.rotationSize, 'person', 'people')} in rotation · {team.online} online ·{' '}
            {team.available} can take a lead now
          </span>
        </div>
        <label className="flex items-center gap-3 rounded-control bg-page/70 px-3 py-2">
          <span className="flex flex-col">
            <span className="text-[0.8125rem] font-semibold">Takes {leads} leads</span>
            <span className="text-[0.71875rem] text-muted">{team.autoAssign ? 'Included in distribution' : 'Left out'}</span>
          </span>
          <Switch
            checked={team.autoAssign}
            disabled={update.isPending}
            label={`${team.name} takes ${leads} leads`}
            onChange={(next) =>
              save(
                { autoAssign: next },
                next ? `${team.name} now takes ${leads} leads` : `${team.name} left out of distribution`,
                {
                  title: next
                    ? `Give ${leads} leads to ${team.name} automatically?`
                    : `Stop automatic leads for ${team.name}?`,
                  body: next
                    ? 'New leads of this brand are shared between its members in turn.'
                    : `New ${leads} leads will wait in Unassigned until someone assigns them by hand.`,
                  confirmLabel: next ? 'Turn on' : 'Turn off',
                  tone: next ? 'primary' : 'danger',
                },
              )
            }
          />
        </label>
      </div>

      <MethodPicker
        team={team}
        disabled={update.isPending}
        onChange={(method) =>
          save({ distributionMethod: method }, 'Sharing method saved', {
            title: `Change how ${team.name} shares leads?`,
            body: 'New leads for this team are shared the new way from the next lead. Leads already given out don’t move.',
            confirmLabel: 'Change',
          })
        }
      />

      {team.members.length === 0 ? (
        <EmptyState
          icon={UsersIcon}
          title="Nobody in this team yet"
          description="Add people on the Teams page. Until then, this brand’s leads wait in the queue."
          action={
            <Link to="/admin/teams" className="text-[0.84375rem] font-semibold text-accent-ink hover:underline">
              Open Teams
            </Link>
          }
          className="py-8"
        />
      ) : (
        <div className="-mx-5 overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-[0.8125rem]">
            <thead>
              <tr className="border-y border-line-soft text-[0.6875rem] font-bold tracking-wide text-muted uppercase">
                <th className="py-2 pr-2 pl-5 font-bold">#</th>
                <th className="px-2 py-2 font-bold">Person</th>
                <th className="px-2 py-2 font-bold">Open leads</th>
                <th className="px-2 py-2 font-bold">Today</th>
                {team.method === 'weighted' && <th className="px-2 py-2 font-bold">Weight</th>}
                <th className="py-2 pr-5 pl-2 text-right font-bold">Rotation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {ordered.map((member) => {
                const status = memberStatus(member)
                return (
                  <tr key={member.id} className={cn(member.position === null && 'text-muted')}>
                    <td className="py-2.5 pr-2 pl-5 font-bold text-muted tabular-nums">{member.position ?? '—'}</td>
                    <td className="px-2 py-2.5">
                      <span className="flex items-center gap-2.5">
                        <span className="relative flex-none">
                          <Avatar name={member.name} userId={member.id} tone={toneFor(member.id)} size="sm" />
                          <span
                            title={member.online ? 'Online' : 'Offline'}
                            className={cn(
                              'absolute -right-0.5 -bottom-0.5 size-3 rounded-full border-2 border-surface',
                              member.online ? 'bg-src-web' : 'bg-line',
                            )}
                          />
                        </span>
                        <span className="flex min-w-0 flex-col">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate font-semibold text-ink">{member.name}</span>
                            {status && (
                              <Pill tone={status.tone} size="sm" className="px-2 py-0.5" title={status.hint}>
                                {status.label}
                              </Pill>
                            )}
                          </span>
                          <span className="truncate text-xs text-muted">
                            {[
                              member.online ? 'Online' : 'Offline',
                              member.title ?? member.role?.name,
                              member.lastAutoAssignedAt && `last lead ${formatRelativeTime(member.lastAutoAssignedAt)}`,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </span>
                      </span>
                    </td>
                    <td className="px-2 py-2.5">
                      <span className="flex items-center gap-2">
                        <span className="h-1.5 w-20 overflow-hidden rounded-full bg-line-soft">
                          <span
                            className="block h-full rounded-full bg-focus transition-[width] duration-500"
                            style={{ width: `${Math.max(4, (member.open / maxOpen) * 100)}%` }}
                          />
                        </span>
                        <span className="tabular-nums">{member.open}</span>
                      </span>
                    </td>
                    <td className="px-2 py-2.5 font-semibold tabular-nums">{member.assignedToday}</td>
                    {team.method === 'weighted' && (
                      <td className="px-2 py-2.5">
                        <WeightStepper
                          member={member}
                          disabled={busyFor(member.id) || !member.canTakeLeads}
                          onChange={(weight) => save({ userId: member.id, distributionWeight: weight })}
                        />
                      </td>
                    )}
                    <td className="py-2.5 pr-5 pl-2 text-right">
                      {member.canTakeLeads && (
                        <button
                          type="button"
                          disabled={busyFor(member.id)}
                          onClick={() =>
                            save(
                              { userId: member.id, inRotation: !member.inRotation },
                              member.inRotation ? `${member.name} paused` : `${member.name} is back in the rotation`,
                              member.inRotation && {
                                title: `Pause ${member.name}?`,
                                body: 'They won’t get new leads from the rotation until you resume them. Their current leads stay with them.',
                                confirmLabel: 'Pause',
                              },
                            )
                          }
                          className={cn(
                            'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold transition-colors disabled:opacity-50',
                            member.inRotation ? 'text-ink-3 hover:bg-page hover:text-ink' : 'bg-mint text-mint-ink hover:bg-mint/80',
                            focusRing,
                          )}
                        >
                          {member.inRotation ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
                          {member.inRotation ? 'Pause' : 'Resume'}
                        </button>
                      )}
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

/** Each brand team: whether it takes part, how it shares leads, and its rotation. */
export function TeamsPanel({ overview, brandLabel }) {
  if (overview.teams.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={UsersIcon}
          title="No brand teams yet"
          description="Create a team with a brand on the Teams page, then add people to it."
          action={
            <Link to="/admin/teams" className="inline-flex items-center gap-1.5 text-[0.84375rem] font-semibold text-accent-ink hover:underline">
              <UserPlusIcon size={16} /> Open Teams
            </Link>
          }
        />
      </Card>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      {overview.teams.map((team) => (
        <TeamCard key={team.id} team={team} brandLabel={brandLabel} />
      ))}
    </div>
  )
}
