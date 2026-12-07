import { useId, useState } from 'react'
import { useCreateRegion, useCreateTeam, useRegions, useTeams, useUpdateRegion, useUpdateTeam } from '../../../api/org'
import { useAuth } from '../../../auth/useAuth'
import { AlertIcon, MapPinIcon, PencilIcon, PlusIcon, UsersIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Button } from '../../../components/ui/Button'
import { Card, CardHeader } from '../../../components/ui/Card'
import { EmptyState } from '../../../components/ui/EmptyState'
import { Input } from '../../../components/ui/Input'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { P } from '../../../constants/permissions'
import { cn } from '../../../lib/cn'
import { plural } from '../../../lib/format'
import { focusRing } from '../../../lib/styles'

const nameErrorFrom = (error) =>
  error.code === 'DUPLICATE_KEY' ? 'That name is already used.' : (error.fieldErrors?.name ?? error.message)

/** Single-line "name" form used to add a region or a team. */
function AddForm({ label, placeholder, onSubmit, busy, extra, submitLabel = 'Add' }) {
  const id = useId()
  const [name, setName] = useState('')
  const [error, setError] = useState('')

  async function handleSubmit(event) {
    event.preventDefault()
    if (name.trim().length < 2) {
      setError('Use at least 2 characters.')
      return
    }
    try {
      await onSubmit(name.trim())
      setName('')
      setError('')
    } catch (submitError) {
      setError(nameErrorFrom(submitError))
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-2">
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <Input
          id={id}
          value={name}
          onChange={(event) => {
            setName(event.target.value)
            setError('')
          }}
          placeholder={placeholder}
          maxLength={60}
          className="h-11 min-w-0 flex-1 basis-44"
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        {extra}
        <Button type="submit" loading={busy} className="gap-2">
          {!busy && <PlusIcon size={17} />}
          {submitLabel}
        </Button>
      </div>
      {error && (
        <p id={`${id}-error`} className="text-[0.78125rem] font-medium text-rose-ink">
          {error}
        </p>
      )}
    </form>
  )
}

/** A region or team row: name, details, and (for org managers) rename + activate/deactivate. */
function OrgRow({ item, meta, canManage, onRename, onToggleActive }) {
  const id = useId()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(item.name)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save(event) {
    event.preventDefault()
    if (name.trim() === item.name) {
      setEditing(false)
      return
    }
    if (name.trim().length < 2) {
      setError('Use at least 2 characters.')
      return
    }
    setBusy(true)
    try {
      await onRename(name.trim())
      setEditing(false)
      setError('')
    } catch (renameError) {
      setError(nameErrorFrom(renameError))
    } finally {
      setBusy(false)
    }
  }

  if (editing) {
    return (
      <li className="border-t border-line-soft px-5 py-3 first:border-t-0">
        <form onSubmit={save} noValidate className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={id} className="sr-only">
              New name for {item.name}
            </label>
            <Input
              id={id}
              value={name}
              autoFocus
              maxLength={60}
              onChange={(event) => {
                setName(event.target.value)
                setError('')
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setName(item.name)
                  setEditing(false)
                }
              }}
              className="h-10 min-w-0 flex-1 basis-40"
              aria-invalid={Boolean(error) || undefined}
            />
            <Button type="submit" size="sm" loading={busy}>
              Save
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setName(item.name)
                setError('')
                setEditing(false)
              }}
            >
              Cancel
            </Button>
          </div>
          {error && <p className="text-[0.78125rem] font-medium text-rose-ink">{error}</p>}
        </form>
      </li>
    )
  }

  return (
    <li
      className={cn(
        'flex flex-wrap items-center gap-3 border-t border-line-soft px-5 py-3.5 first:border-t-0',
        !item.isActive && 'bg-page/50',
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn('flex flex-wrap items-center gap-2 font-semibold', !item.isActive && 'text-muted')}>
          {item.name}
          {!item.isActive && <Pill tone="neutral">Inactive</Pill>}
        </span>
        <span className="text-[0.78125rem] text-muted">{meta}</span>
      </div>
      {canManage && (
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setEditing(true)}
            aria-label={`Rename ${item.name}`}
            title="Rename"
            className={cn(
              'flex size-9 cursor-pointer items-center justify-center rounded-xl text-muted transition-colors hover:bg-page hover:text-accent',
              focusRing,
            )}
          >
            <PencilIcon size={17} />
          </button>
          <Button
            size="sm"
            variant="ghost"
            loading={busy}
            onClick={async () => {
              setBusy(true)
              try {
                await onToggleActive()
              } finally {
                setBusy(false)
              }
            }}
            className={item.isActive ? 'text-rose-ink hover:bg-rose hover:text-rose-ink' : 'text-mint-ink hover:bg-mint'}
          >
            {item.isActive ? 'Deactivate' : 'Activate'}
          </Button>
        </div>
      )}
    </li>
  )
}

function ListSkeleton() {
  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className="flex flex-col gap-1.5">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-3 w-24" />
        </div>
      ))}
    </div>
  )
}

function LoadError({ query, label }) {
  return (
    <EmptyState
      icon={AlertIcon}
      tone="rose"
      title={`Couldn't load ${label}`}
      description={query.error?.message}
      action={
        <Button variant="secondary" onClick={() => query.refetch()}>
          Try again
        </Button>
      }
    />
  )
}

export function TeamsPage() {
  const toast = useToast()
  const { can } = useAuth()
  const canManage = can(P.ORG_MANAGE)

  const regions = useRegions()
  const teams = useTeams()
  const createRegion = useCreateRegion()
  const updateRegion = useUpdateRegion()
  const createTeam = useCreateTeam()
  const updateTeam = useUpdateTeam()

  const [regionFilter, setRegionFilter] = useState('')
  const [newTeamRegion, setNewTeamRegion] = useState('')

  const activeRegions = (regions.data ?? []).filter((region) => region.isActive)
  const visibleTeams = (teams.data ?? []).filter((team) => !regionFilter || team.region?.id === regionFilter)
  // Default the "new team" region to the filtered region, or the first active one.
  const teamRegionId = newTeamRegion || regionFilter || activeRegions[0]?.id || ''

  async function toggleRegion(region) {
    try {
      await updateRegion.mutateAsync({ id: region.id, isActive: !region.isActive })
      toast.success(region.isActive ? `${region.name} deactivated` : `${region.name} activated`)
    } catch (error) {
      toast.error("Couldn't update the region", error.message)
    }
  }

  async function toggleTeam(team) {
    try {
      await updateTeam.mutateAsync({ id: team.id, isActive: !team.isActive })
      toast.success(team.isActive ? `${team.name} deactivated` : `${team.name} activated`)
    } catch (error) {
      toast.error("Couldn't update the team", error.message)
    }
  }

  return (
    <>
      <p className="max-w-3xl text-[0.84375rem] leading-relaxed text-muted">
        Regions contain teams, and people belong to a team or a region. Team Leads see their team’s records and
        Sales Managers see their region’s. Deactivating hides a team or region from new assignments; people already
        in it keep it.
      </p>

      <div className="flex flex-wrap items-start gap-4">
        {/* Regions */}
        <Card className="min-w-0 grow basis-90 gap-0 px-0 py-0">
          <div className="flex flex-col gap-4 border-b border-line-soft px-5 py-5">
            <CardHeader
              title="Regions"
              subtitle={regions.data ? plural(regions.data.length, 'region') : 'Loading…'}
            />
            {canManage && (
              <AddForm
                label="New region name"
                placeholder="New region, e.g. Delhi NCR"
                busy={createRegion.isPending}
                onSubmit={async (name) => {
                  const region = await createRegion.mutateAsync({ name })
                  toast.success(`${region.name} added`)
                }}
              />
            )}
          </div>
          {regions.isPending ? (
            <ListSkeleton />
          ) : regions.isError ? (
            <LoadError query={regions} label="regions" />
          ) : regions.data.length === 0 ? (
            <EmptyState
              icon={MapPinIcon}
              title="No regions yet"
              description="Add your first region, for example North or Delhi NCR. Teams are created inside a region."
            />
          ) : (
            <ul className="py-1">
              {regions.data.map((region) => (
                <OrgRow
                  key={region.id}
                  item={region}
                  meta={`${plural(region.teamCount, 'team')} · ${plural(region.userCount, 'person', 'people')}`}
                  canManage={canManage}
                  onRename={(name) => updateRegion.mutateAsync({ id: region.id, name })}
                  onToggleActive={() => toggleRegion(region)}
                />
              ))}
            </ul>
          )}
        </Card>

        {/* Teams */}
        <Card className="min-w-0 grow-[1.4] basis-110 gap-0 px-0 py-0">
          <div className="flex flex-col gap-4 border-b border-line-soft px-5 py-5">
            <CardHeader
              title="Teams"
              subtitle={teams.data ? plural(visibleTeams.length, 'team') : 'Loading…'}
              action={
                <Select
                  variant="filter"
                  aria-label="Show teams in region"
                  value={regionFilter}
                  onChange={(event) => setRegionFilter(event.target.value)}
                  wrapperClassName="w-48"
                  className="h-10"
                >
                  <option value="">All regions</option>
                  {regions.data?.map((region) => (
                    <option key={region.id} value={region.id}>
                      {region.name}
                    </option>
                  ))}
                </Select>
              }
            />
            {canManage &&
              (activeRegions.length === 0 ? (
                <p className="rounded-xl bg-page px-4 py-3 text-[0.8125rem] text-muted">
                  Add an active region first; every team belongs to one.
                </p>
              ) : (
                <AddForm
                  label="New team name"
                  placeholder="New team, e.g. Inbound calls"
                  busy={createTeam.isPending}
                  extra={
                    <Select
                      variant="filter"
                      aria-label="Region for the new team"
                      value={teamRegionId}
                      onChange={(event) => setNewTeamRegion(event.target.value)}
                      wrapperClassName="basis-40 grow sm:grow-0"
                      className="h-11"
                    >
                      {activeRegions.map((region) => (
                        <option key={region.id} value={region.id}>
                          {region.name}
                        </option>
                      ))}
                    </Select>
                  }
                  onSubmit={async (name) => {
                    const team = await createTeam.mutateAsync({ name, regionId: teamRegionId })
                    toast.success(`${team.name} added`, team.region?.name)
                  }}
                />
              ))}
          </div>
          {teams.isPending ? (
            <ListSkeleton />
          ) : teams.isError ? (
            <LoadError query={teams} label="teams" />
          ) : visibleTeams.length === 0 ? (
            <EmptyState
              icon={UsersIcon}
              title={regionFilter ? 'No teams in this region' : 'No teams yet'}
              description="Teams group people who work leads together, for example an inbound call team."
            />
          ) : (
            <ul className="py-1">
              {visibleTeams.map((team) => (
                <OrgRow
                  key={team.id}
                  item={team}
                  meta={`${team.region?.name ?? 'No region'} · ${plural(team.userCount, 'person', 'people')}`}
                  canManage={canManage}
                  onRename={(name) => updateTeam.mutateAsync({ id: team.id, name })}
                  onToggleActive={() => toggleTeam(team)}
                />
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  )
}
