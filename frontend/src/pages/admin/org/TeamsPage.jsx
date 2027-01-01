import { useId, useState } from 'react'
import { useLeadConfig } from '../../../api/leads'
import { useCreateTeam, useTeams, useUpdateTeam, useUpdateTeamMember } from '../../../api/org'
import { useUpdateUser, useUsers } from '../../../api/users'
import { useAuth } from '../../../auth/useAuth'
import {
  AlertIcon,
  CloseIcon,
  HotelIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  UserPlusIcon,
  UsersIcon,
} from '../../../components/icons'
import { useConfirm } from '../../../components/confirm/useConfirm'
import { useToast } from '../../../components/toast/useToast'
import { Avatar } from '../../../components/ui/Avatar'
import { Button } from '../../../components/ui/Button'
import { Card } from '../../../components/ui/Card'
import { Checkbox } from '../../../components/ui/Checkbox'
import { Dialog } from '../../../components/ui/Dialog'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Input } from '../../../components/ui/Input'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Switch } from '../../../components/ui/Switch'
import { P } from '../../../constants/permissions'
import { otherTeamsOf } from '../users/userForm'
import { AVATAR_TONES } from '../../../constants/tones'
import { cn } from '../../../lib/cn'
import { formatRelativeTime, plural } from '../../../lib/format'
import { isHotel, teamLeadsLabel } from '../../../lib/leadTypes'
import { focusRing } from '../../../lib/styles'

const nameErrorFrom = (error) =>
  error.code === 'DUPLICATE_KEY' ? 'That name is already used.' : (error.fieldErrors?.name ?? error.message)

function toneFor(id = '') {
  const sum = [...String(id)].reduce((total, char) => total + char.charCodeAt(0), 0)
  return AVATAR_TONES[sum % AVATAR_TONES.length]
}

const iconButton = cn(
  'flex size-9 flex-none cursor-pointer items-center justify-center rounded-xl text-muted transition-colors hover:bg-page hover:text-accent-ink',
  focusRing,
)

/** Brands from the lead config (labels), so teams can be tagged with the brand they sell. */
function useBrands() {
  const config = useLeadConfig()
  const brands = config.data?.brands ?? []
  return { brands, label: (key) => brands.find((brand) => brand.key === key)?.label ?? key }
}

// ---- New team ----

function NewTeamForm({ brands }) {
  const id = useId()
  const toast = useToast()
  const createTeam = useCreateTeam()
  const [name, setName] = useState('')
  const [brand, setBrand] = useState('')
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    if (name.trim().length < 2) return setError('Use at least 2 characters.')
    try {
      const team = await createTeam.mutateAsync({ name: name.trim(), ...(brand && { brand }) })
      toast.success(`${team.name} created`)
      setName('')
      setBrand('')
      setError('')
    } catch (submitError) {
      setError(nameErrorFrom(submitError))
    }
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-2">
        <label htmlFor={id} className="sr-only">
          New team name
        </label>
        <Input
          id={id}
          value={name}
          onChange={(event) => {
            setName(event.target.value)
            setError('')
          }}
          placeholder="New team, e.g. Springfit Sales"
          maxLength={60}
          className="h-11 min-w-0 flex-1 basis-56"
          aria-invalid={Boolean(error) || undefined}
        />
        <Select
          variant="filter"
          aria-label="Brand this team sells"
          value={brand}
          onChange={(event) => setBrand(event.target.value)}
          wrapperClassName="basis-44 grow sm:grow-0"
          className="h-11"
        >
          <option value="">No brand</option>
          {brands.map((item) => (
            <option key={item.key} value={item.key}>
              {item.label}
            </option>
          ))}
        </Select>
        <Button type="submit" loading={createTeam.isPending} className="gap-2">
          {!createTeam.isPending && <PlusIcon size={17} />}
          Create team
        </Button>
      </div>
      {error && <p className="text-[0.78125rem] font-medium text-rose-ink">{error}</p>}
    </form>
  )
}

// ---- Add people ----

function AddPeopleDialog({ team, onClose }) {
  const toast = useToast()
  const confirm = useConfirm()
  const updateUser = useUpdateUser()
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState(() => new Set())
  const [saving, setSaving] = useState(false)
  // Keep the team they are in and add this one, so they take both teams' leads.
  const [keepTeam, setKeepTeam] = useState(false)
  const canBeOther = team.kind !== 'ivr_desk'
  const users = useUsers({ status: 'active', limit: 100, ...(search.trim() && { search: search.trim() }) })
  const candidates = (users.data?.users ?? []).filter(
    (user) => user.team?.id !== team.id && !otherTeamsOf(user).some((other) => other.id === team.id),
  )

  function toggle(id) {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function save() {
    const picked = candidates.filter((user) => selected.has(user.id))
    const moving = picked.filter((user) => user.team)
    const ok = await confirm({
      title: `Add ${plural(selected.size, 'person', 'people')} to ${team.name}?`,
      body: !moving.length
        ? 'They’ll be part of this team and can get its leads.'
        : keepTeam
          ? 'Anyone already in another team stays there too, and gets leads from both.'
          : 'Anyone already in another team moves here and stops getting that team’s leads.',
      details: moving.map((user) =>
        keepTeam ? `${user.name} stays in ${user.team.name} too` : `${user.name} leaves ${user.team.name}`,
      ),
      confirmLabel: 'Add to team',
    })
    if (!ok) return
    setSaving(true)
    const failed = []
    for (const user of picked) {
      try {
        await updateUser.mutateAsync(
          keepTeam && user.team
            ? { id: user.id, otherTeamIds: [...otherTeamsOf(user).map((other) => other.id), team.id] }
            : { id: user.id, teamId: team.id },
        )
      } catch (error) {
        failed.push(error.message)
      }
    }
    setSaving(false)
    const added = picked.length - failed.length
    if (added > 0) toast.success(`Added ${plural(added, 'person', 'people')} to ${team.name}`)
    if (failed.length > 0) toast.error(`Couldn't add ${plural(failed.length, 'person', 'people')}`, failed[0])
    onClose()
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Add people to ${team.name}`}
      description={
        keepTeam
          ? 'People already in another team stay there and take leads for both.'
          : 'People already in another team move to this one.'
      }
      size="md"
      busy={saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={save} loading={saving} disabled={selected.size === 0}>
            {selected.size ? `Add ${plural(selected.size, 'person', 'people')}` : 'Add people'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="relative">
          <SearchIcon size={17} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" />
          <Input
            data-autofocus
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search name, email or job title"
            aria-label="Search people"
            className="h-11 pl-10"
          />
        </div>
        <div className="max-h-[50vh] overflow-y-auto rounded-control border border-line">
          {users.isPending ? (
            <div className="flex flex-col gap-3 p-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : candidates.length === 0 ? (
            <p className="p-5 text-center text-[0.84375rem] text-muted">
              {search ? 'Nobody matches that search.' : 'Everyone is already in this team.'}
            </p>
          ) : (
            <ul>
              {candidates.map((user) => (
                <li key={user.id} className="border-t border-line-soft first:border-t-0">
                  <label className="flex cursor-pointer items-center gap-3 px-4 py-2.5 hover:bg-page/70">
                    <Checkbox checked={selected.has(user.id)} onChange={() => toggle(user.id)} />
                    <Avatar name={user.name} userId={user.id} tone={toneFor(user.id)} size="sm" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[0.84375rem] font-semibold text-ink">{user.name}</span>
                      <span className="truncate text-xs text-muted">
                        {[user.title, user.role?.name].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    {user.team && (
                      <Pill tone="neutral" size="sm" className="flex-none">
                        {user.team.name}
                      </Pill>
                    )}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
        {canBeOther && (
          <label className="flex cursor-pointer items-start gap-3 rounded-control bg-page/70 px-3.5 py-3">
            <Checkbox checked={keepTeam} onChange={(event) => setKeepTeam(event.target.checked)} className="mt-0.5" />
            <span className="flex flex-col gap-0.5">
              <span className="text-[0.84375rem] font-semibold text-ink">Keep their current team too</span>
              <span className="text-xs text-muted">They take leads for both teams, e.g. one person for two brands.</span>
            </span>
          </label>
        )}
        {users.data?.pagination?.total > 100 && !search && (
          <p className="text-xs text-muted">Showing the first 100. Search to find others.</p>
        )}
      </div>
    </Dialog>
  )
}

// ---- Team card ----

/**
 * Members in turn order, as the server decides it: the lowest turn goes next (someone new joins at
 * the team's lowest), then whoever got a lead longest ago. Paused people and people whose role
 * can't work leads come last.
 */
function rotationOrder(members) {
  const rank = (member) => (!member.canTakeLeads ? 2 : member.inRotation ? 0 : 1)
  const turns = members.filter((member) => typeof member.turn === 'number').map((member) => member.turn)
  const floor = turns.length > 0 ? Math.min(...turns) : 0
  const turn = (member) => (typeof member.turn === 'number' ? member.turn : floor)
  const time = (member) => (member.lastAutoAssignedAt ? new Date(member.lastAutoAssignedAt).getTime() : -1)
  return [...members].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      turn(a) - turn(b) ||
      time(a) - time(b) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
}

function AutoAssignRow({ team, brandLabel, canManageOrg, rotationSize }) {
  const updateTeam = useUpdateTeam()
  const toast = useToast()
  const confirm = useConfirm()

  if (!team.brand) {
    return (
      <p className="text-xs text-muted">
        Give this team a brand so it can take that brand's leads automatically.
      </p>
    )
  }

  const leads = teamLeadsLabel(team, brandLabel)

  async function toggle(next) {
    const ok = await confirm({
      title: next
        ? `Give ${leads} leads to ${team.name} automatically?`
        : `Stop automatic leads for ${team.name}?`,
      body: next
        ? 'While Lead distribution is on, new leads of this brand are shared between its members in turn.'
        : `New ${leads} leads will wait in Unassigned until someone assigns them by hand.`,
      confirmLabel: next ? 'Turn on' : 'Turn off',
      tone: next ? 'primary' : 'danger',
    })
    if (!ok) return
    try {
      await updateTeam.mutateAsync({ id: team.id, autoAssign: next })
      toast.success(
        next ? `${team.name} takes ${leads} leads` : `${team.name} left automatic distribution`,
        next
          ? 'While Lead distribution is on, new leads go to its members in turn.'
          : `${leads} leads now wait in the queue.`,
      )
    } catch (error) {
      toast.error("Couldn't change auto-assign", error.message)
    }
  }

  return (
    <div className="flex items-center gap-3 rounded-control bg-page/70 px-3 py-2.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[0.8125rem] font-semibold text-ink">Takes {leads} leads automatically</span>
        <span className="text-xs text-muted">
          {team.autoAssign
            ? rotationSize > 0
              ? `Shared between ${plural(rotationSize, 'person', 'people')} while Lead distribution is on`
              : 'Nobody in the rotation yet: leads will wait'
            : 'Off: this team gets leads only by hand'}
        </span>
      </div>
      <Switch
        checked={team.autoAssign}
        onChange={toggle}
        disabled={!canManageOrg || !team.isActive || updateTeam.isPending}
        label={`Auto-assign new ${leads} leads to ${team.name}`}
      />
    </div>
  )
}

function TeamCard({ team, teamName, brandLabel, brands, canManageOrg, canManageUsers, filter }) {
  const toast = useToast()
  const confirm = useConfirm()
  const updateTeam = useUpdateTeam()
  const updateUser = useUpdateUser()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(team.name)
  const [brand, setBrand] = useState(team.brand ?? '')
  const [leadType, setLeadType] = useState(team.leadType ?? 'retail')
  const [error, setError] = useState('')
  const [adding, setAdding] = useState(false)
  const [removingId, setRemovingId] = useState(null)
  const updateMember = useUpdateTeamMember()

  const ordered = rotationOrder(team.members ?? [])
  const inRotation = ordered.filter((member) => member.canTakeLeads && member.inRotation)
  const nextId = team.distributionMethod === 'fewest_open' ? null : inRotation[0]?.id
  const members = ordered.filter(
    (member) => !filter || `${member.name} ${member.title ?? ''}`.toLowerCase().includes(filter),
  )

  async function toggleRotation(member) {
    if (member.inRotation) {
      const ok = await confirm({
        title: `Pause ${member.name}?`,
        body: `They won’t get new leads from the rotation${member.otherTeamIds?.length > 0 ? ' in any of their teams' : ''} until you resume them. Their current leads stay with them.`,
        confirmLabel: 'Pause',
      })
      if (!ok) return
    }
    try {
      await updateMember.mutateAsync({ teamId: team.id, userId: member.id, inRotation: !member.inRotation })
      toast.success(
        member.inRotation ? `${member.name} paused` : `${member.name} back in the rotation`,
        member.inRotation ? "They won't get new leads from the rotation until resumed." : undefined,
      )
    } catch (toggleError) {
      toast.error("Couldn't update the rotation", toggleError.message)
    }
  }

  async function saveEdit(event) {
    event.preventDefault()
    if (name.trim().length < 2) return setError('Use at least 2 characters.')
    const brandChanged = (brand || null) !== (team.brand ?? null)
    const typeChanged = Boolean(brand) && leadType !== (team.leadType ?? 'retail')
    if (brandChanged || typeChanged) {
      const next = teamLeadsLabel({ brand, leadType }, brandLabel)
      const ok = await confirm({
        title: brandChanged ? `Change ${team.name}’s brand?` : `Change which leads ${team.name} takes?`,
        body: brand
          ? `From now on this team takes ${next} leads${team.brand ? ` instead of ${teamLeadsLabel(team, brandLabel)} leads` : ''}. Leads it already has stay where they are.`
          : 'Without a brand, this team gets no automatic leads. Leads it already has stay where they are.',
        confirmLabel: brandChanged ? 'Change brand' : 'Change',
      })
      if (!ok) return
    }
    try {
      await updateTeam.mutateAsync({
        id: team.id,
        name: name.trim(),
        brand: brand || null,
        ...(brand && { leadType }),
      })
      setEditing(false)
      setError('')
    } catch (saveError) {
      setError(nameErrorFrom(saveError))
    }
  }

  async function toggleActive() {
    if (team.isActive) {
      const ok = await confirm({
        title: `Deactivate ${team.name}?`,
        body: 'The team stops getting automatic leads and can’t be picked for new leads. Its people and their leads stay as they are, and you can activate it again later.',
        confirmLabel: 'Deactivate',
        tone: 'danger',
      })
      if (!ok) return
    }
    try {
      await updateTeam.mutateAsync({ id: team.id, isActive: !team.isActive })
      toast.success(team.isActive ? `${team.name} deactivated` : `${team.name} activated`)
    } catch (toggleError) {
      toast.error("Couldn't update the team", toggleError.message)
    }
  }

  async function remove(member) {
    const staysElsewhere = member.otherTeamIds?.length > 0
    const ok = await confirm({
      title: `Remove ${member.name} from ${team.name}?`,
      body: staysElsewhere
        ? 'They stop getting this team’s leads but stay in their other team. Leads they already have stay with them.'
        : 'They stop getting this team’s leads. Leads they already have stay with them.',
      confirmLabel: 'Remove',
      tone: 'danger',
    })
    if (!ok) return
    setRemovingId(member.id)
    try {
      await updateUser.mutateAsync(
        member.mainTeamId === team.id
          ? { id: member.id, teamId: null }
          : { id: member.id, otherTeamIds: member.otherTeamIds.filter((id) => id !== team.id) },
      )
      toast.success(`${member.name} removed from ${team.name}`)
    } catch (removeError) {
      toast.error(`Couldn't remove ${member.name}`, removeError.message)
    } finally {
      setRemovingId(null)
    }
  }

  return (
    <Card className={cn('gap-0 px-0 py-0', !team.isActive && 'opacity-75')}>
      <div className="flex flex-col gap-3 border-b border-line-soft px-5 py-4">
        {editing ? (
          <form onSubmit={saveEdit} noValidate className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              <Input
                value={name}
                autoFocus
                maxLength={60}
                aria-label="Team name"
                onChange={(event) => {
                  setName(event.target.value)
                  setError('')
                }}
                className="h-10 min-w-0 flex-1 basis-40"
              />
              <Select
                variant="filter"
                aria-label="Brand"
                value={brand}
                onChange={(event) => setBrand(event.target.value)}
                wrapperClassName="basis-36 grow sm:grow-0"
                className="h-10"
              >
                <option value="">No brand</option>
                {brands.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </Select>
              {brand && (
                <Select
                  variant="filter"
                  aria-label="Which leads"
                  value={leadType}
                  onChange={(event) => setLeadType(event.target.value)}
                  wrapperClassName="basis-36 grow sm:grow-0"
                  className="h-10"
                >
                  <option value="retail">Retail leads</option>
                  <option value="hotel">Hotel leads</option>
                </Select>
              )}
            </div>
            {error && <p className="text-[0.78125rem] font-medium text-rose-ink">{error}</p>}
            <div className="flex gap-2">
              <Button type="submit" size="sm" loading={updateTeam.isPending}>
                Save
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setName(team.name)
                  setBrand(team.brand ?? '')
                  setLeadType(team.leadType ?? 'retail')
                  setError('')
                  setEditing(false)
                }}
              >
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1.5">
              <h3 className="truncate text-[1rem] font-bold text-ink">{team.name}</h3>
              <div className="flex flex-wrap items-center gap-1.5">
                {team.brand && <Pill tone="lavender">{brandLabel(team.brand)}</Pill>}
                {team.brand && isHotel(team) && (
                  <Pill tone="sun" className="gap-1">
                    <HotelIcon size={12} strokeWidth={2.2} />
                    Hotel leads
                  </Pill>
                )}
                <Pill tone="plain" className="border border-line">
                  {plural(team.userCount, 'member')}
                </Pill>
                {!team.isActive && <Pill tone="neutral">Inactive</Pill>}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {canManageUsers && team.isActive && (
                <Button size="sm" variant="soft" className="h-9 gap-1.5 rounded-lg" onClick={() => setAdding(true)}>
                  <UserPlusIcon size={15} />
                  Add people
                </Button>
              )}
              {canManageOrg && (
                <button type="button" onClick={() => setEditing(true)} aria-label={`Edit ${team.name}`} title="Edit" className={iconButton}>
                  <PencilIcon size={17} />
                </button>
              )}
            </div>
          </div>
        )}
        {!editing && team.members !== undefined && (
          <AutoAssignRow
            team={team}
            brandLabel={brandLabel}
            canManageOrg={canManageOrg}
            rotationSize={inRotation.length}
          />
        )}
      </div>

      {team.members === undefined ? (
        <p className="px-5 py-4 text-[0.8125rem] text-muted">{plural(team.userCount, 'member')}</p>
      ) : members.length === 0 ? (
        <p className="px-5 py-6 text-center text-[0.8125rem] text-muted">
          {filter ? 'Nobody here matches.' : 'No one in this team yet.'}
        </p>
      ) : (
        <ul className="max-h-96 overflow-y-auto py-1">
          {members.map((member) => (
            <li key={member.id} className="group flex items-center gap-3 px-5 py-2">
              <Avatar name={member.name} userId={member.id} tone={toneFor(member.id)} size="sm" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-[0.84375rem] font-semibold text-ink">{member.name}</span>
                  {member.id === nextId && (
                    <Pill tone="mint" size="sm" className="px-2 py-0.5" title="Gets the next lead in the rotation">
                      Next
                    </Pill>
                  )}
                  {member.canTakeLeads && !member.inRotation && (
                    <Pill tone="sun" size="sm" className="px-2 py-0.5">
                      Paused
                    </Pill>
                  )}
                  {!member.canTakeLeads && (
                    <Pill tone="neutral" size="sm" className="px-2 py-0.5" title="Their role can't view and update leads">
                      Not in rotation
                    </Pill>
                  )}
                </span>
                <span className="truncate text-xs text-muted">
                  {[
                    member.otherTeamIds?.length > 0 &&
                      `also in ${[member.mainTeamId, ...member.otherTeamIds]
                        .filter((id) => id !== team.id)
                        .map(teamName)
                        .join(', ')}`,
                    member.title,
                    member.role?.name,
                    member.lastAutoAssignedAt && `last lead ${formatRelativeTime(member.lastAutoAssignedAt)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              {canManageOrg && member.canTakeLeads && team.isActive && (
                <button
                  type="button"
                  onClick={() => toggleRotation(member)}
                  disabled={updateMember.isPending && updateMember.variables?.userId === member.id}
                  aria-label={member.inRotation ? `Pause ${member.name} in the rotation` : `Resume ${member.name} in the rotation`}
                  title={member.inRotation ? 'Pause (no new leads from the rotation)' : 'Resume'}
                  className={cn(
                    iconButton,
                    'size-8 hover:text-ink disabled:opacity-50',
                    member.inRotation && 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                  )}
                >
                  {member.inRotation ? <PauseIcon size={15} /> : <PlayIcon size={15} />}
                </button>
              )}
              {canManageUsers && (
                <button
                  type="button"
                  onClick={() => remove(member)}
                  disabled={removingId === member.id}
                  aria-label={`Remove ${member.name} from ${team.name}`}
                  title="Remove from team"
                  className={cn(iconButton, 'size-8 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-rose-ink disabled:opacity-50')}
                >
                  <CloseIcon size={15} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canManageOrg && (
        <div className="mt-auto flex justify-end border-t border-line-soft px-3 py-1.5">
          <Button
            size="sm"
            variant="ghost"
            onClick={toggleActive}
            className={team.isActive ? 'text-muted hover:bg-rose hover:text-rose-ink' : 'text-mint-ink hover:bg-mint'}
          >
            {team.isActive ? 'Deactivate team' : 'Activate team'}
          </Button>
        </div>
      )}

      {adding && <AddPeopleDialog team={team} onClose={() => setAdding(false)} />}
    </Card>
  )
}

export function TeamsPage() {
  const { can } = useAuth()
  const canManageOrg = can(P.ORG_MANAGE)
  const canManageUsers = can(P.USER_MANAGE)
  const teams = useTeams()
  const { brands, label } = useBrands()
  const [search, setSearch] = useState('')
  const filter = search.trim().toLowerCase()

  const list = teams.data ?? []
  // Active teams first; with a search, only teams whose name or members match.
  const visible = [...list]
    .sort((a, b) => Number(b.isActive) - Number(a.isActive))
    .filter(
      (team) =>
        !filter ||
        team.name.toLowerCase().includes(filter) ||
        team.members?.some((member) => `${member.name} ${member.title ?? ''}`.toLowerCase().includes(filter)),
    )

  return (
    <>
      <p className="max-w-3xl text-[0.84375rem] leading-relaxed text-muted">
        Teams group people who work leads together, for example one sales team per brand. Leads can be given to a
        team's queue or to a person in it. Team Leads see their own team's leads.
      </p>

      <Card className="gap-4 px-5 py-5">
        {canManageOrg && <NewTeamForm brands={brands} />}
        <div className="relative max-w-sm">
          <SearchIcon size={17} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Find a team or person"
            aria-label="Find a team or person"
            className="h-11 pl-10"
          />
        </div>
      </Card>

      {teams.isPending ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-56 w-full rounded-section" />
          ))}
        </div>
      ) : teams.isError ? (
        <EmptyState
          icon={AlertIcon}
          tone="rose"
          title="Couldn't load teams"
          description={teams.error?.message}
          action={
            <Button variant="secondary" onClick={() => teams.refetch()}>
              Try again
            </Button>
          }
        />
      ) : visible.length === 0 ? (
        <EmptyState
          icon={UsersIcon}
          title={filter ? 'No matches' : 'No teams yet'}
          description={filter ? 'No team or person matches that search.' : 'Create a team for each brand, e.g. Springfit Sales.'}
        />
      ) : (
        <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
          {visible.map((team) => (
            <TeamCard
              key={team.id}
              team={team}
              teamName={(id) => list.find((item) => item.id === id)?.name ?? 'another team'}
              brands={brands}
              brandLabel={label}
              canManageOrg={canManageOrg}
              canManageUsers={canManageUsers}
              filter={filter}
            />
          ))}
        </div>
      )}
    </>
  )
}
