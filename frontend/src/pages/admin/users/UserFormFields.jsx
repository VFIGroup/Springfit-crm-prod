import { phoneInput } from '../../../lib/phone'
import { Checkbox } from '../../../components/ui/Checkbox'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Select } from '../../../components/ui/Select'
import { SCOPE_INFO } from '../../../constants/permissions'
import { fieldA11y } from '../../../lib/forms'

/** Explains what a role's scope means for this person, and what it needs. */
function scopeHint(role) {
  if (!role) return null
  const { sees } = SCOPE_INFO[role.scope]
  const needs = { team: ' Needs a team.', region: ' Needs a region, or a team in one.' }[role.scope] ?? ''
  return `${role.name} sees: ${sees.toLowerCase()}.${needs}`
}

/**
 * Name, email, job title, phone, role, team and region: shared by "Add user" and "Edit user".
 * Controlled: `onChange(patch)` receives only the fields that changed.
 *
 * Choosing a team also sets the region to that team's region (as the server does), and the
 * region picker locks while a team is selected.
 */
export function UserFormFields({ idPrefix, values, onChange, errors, roles, teams, regions, loading }) {
  const role = roles.find((candidate) => candidate.id === values.roleId)
  const selectedTeam = teams.find((team) => team.id === values.teamId)

  // Inactive teams/regions can't be newly chosen, but an existing one stays visible.
  const teamOptions = teams.filter((team) => team.isActive || team.id === values.teamId)
  const regionOptions = regions.filter((region) => region.isActive || region.id === values.regionId)
  // Grouped by region only when some team has one; brand teams have no region.
  const grouped = teamOptions.some((team) => team.region)
  const teamsByRegion = teamOptions.reduce((groups, team) => {
    const regionName = team.region?.name ?? 'No region'
    ;(groups[regionName] ??= []).push(team)
    return groups
  }, {})
  const teamOption = (team) => (
    <option key={team.id} value={team.id}>
      {team.name}
      {team.isActive ? '' : ' (inactive)'}
    </option>
  )

  const id = (field) => `${idPrefix}-${field}`
  const text = (field) => (event) => onChange({ [field]: event.target.value })

  function handleTeamChange(event) {
    const teamId = event.target.value
    const team = teams.find((candidate) => candidate.id === teamId)
    onChange({
      teamId,
      regionId: team ? (team.region?.id ?? '') : values.regionId,
      // The main team isn't listed twice; without a sales team there are no other teams.
      otherTeamIds: team && team.kind !== 'ivr_desk' ? values.otherTeamIds.filter((item) => item !== teamId) : [],
    })
  }

  // Other teams: one person can take the leads of two brands.
  const otherOptions =
    selectedTeam && selectedTeam.kind !== 'ivr_desk'
      ? teams.filter(
          (team) =>
            team.id !== values.teamId &&
            team.kind !== 'ivr_desk' &&
            (team.isActive || values.otherTeamIds.includes(team.id)),
        )
      : []
  const toggleOther = (teamId) =>
    onChange({
      otherTeamIds: values.otherTeamIds.includes(teamId)
        ? values.otherTeamIds.filter((item) => item !== teamId)
        : [...values.otherTeamIds, teamId],
    })

  const teamRequired = role?.scope === 'team'
  const regionRequired = role?.scope === 'region' && !values.teamId
  // Regions aren't used for now: only shown for region-scoped roles or someone who already has one.
  const showRegion = role?.scope === 'region' || Boolean(values.regionId && !selectedTeam)

  return (
    <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
      <FormField id={id('name')} label="Full name" error={errors.name}>
        <Input
          id={id('name')}
          value={values.name}
          onChange={text('name')}
          autoComplete="off"
          placeholder="e.g. Ravi Kumar"
          data-autofocus
          {...fieldA11y(id('name'), errors.name)}
        />
      </FormField>

      <FormField id={id('email')} label="Email" error={errors.email}>
        <Input
          id={id('email')}
          type="email"
          value={values.email}
          onChange={text('email')}
          autoComplete="off"
          placeholder="name@gmail.com"
          {...fieldA11y(id('email'), errors.email)}
        />
      </FormField>

      <FormField id={id('title')} label="Job title (optional)" error={errors.title}>
        <Input
          id={id('title')}
          value={values.title}
          onChange={text('title')}
          autoComplete="off"
          maxLength={100}
          placeholder="e.g. ASM - Pune, Springfit CCE"
          {...fieldA11y(id('title'), errors.title)}
        />
      </FormField>

      <FormField id={id('phone')} label="Mobile number (optional)" error={errors.phone}>
        <Input
          id={id('phone')}
          type="tel"
          inputMode="tel"
          maxLength={20}
          value={values.phone}
          onChange={(event) => onChange({ phone: phoneInput(event.target.value) })}
          autoComplete="off"
          placeholder="+91 98765 43210"
          {...fieldA11y(id('phone'), errors.phone)}
        />
      </FormField>

      <FormField id={id('role')} label="Role" error={errors.roleId}>
        <Select
          id={id('role')}
          value={values.roleId}
          onChange={text('roleId')}
          disabled={loading}
          {...fieldA11y(id('role'), errors.roleId)}
        >
          <option value="">{loading ? 'Loading roles…' : 'Choose a role'}</option>
          {roles.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </Select>
      </FormField>

      {role && (
        <p className="-mt-2 rounded-xl bg-page px-3.5 py-2.5 text-[0.78125rem] leading-snug text-ink-3 sm:col-span-2">
          {scopeHint(role)}
        </p>
      )}

      <FormField id={id('team')} label={teamRequired ? 'Team' : 'Team (optional)'} error={errors.teamId}>
        <Select
          id={id('team')}
          value={values.teamId}
          onChange={handleTeamChange}
          disabled={loading}
          {...fieldA11y(id('team'), errors.teamId)}
        >
          <option value="">{teamOptions.length ? 'No team' : 'No teams yet'}</option>
          {grouped
            ? Object.entries(teamsByRegion).map(([regionName, regionTeams]) => (
                <optgroup key={regionName} label={regionName}>
                  {regionTeams.map(teamOption)}
                </optgroup>
              ))
            : teamOptions.map(teamOption)}
        </Select>
      </FormField>

      {otherOptions.length > 0 && (
        <fieldset className="flex flex-col gap-2 sm:col-span-2">
          <legend className="mb-1 text-[0.8125rem] font-semibold text-ink-2">Also takes leads for (optional)</legend>
          <div className="flex flex-wrap gap-2">
            {otherOptions.map((team) => (
              <label
                key={team.id}
                className="flex cursor-pointer items-center gap-2 rounded-xl border border-line px-3 py-2 text-[0.84375rem] text-ink hover:bg-page"
              >
                <Checkbox checked={values.otherTeamIds.includes(team.id)} onChange={() => toggleOther(team.id)} />
                {team.name}
                {team.isActive ? '' : ' (inactive)'}
              </label>
            ))}
          </div>
          <p className="text-[0.78125rem] text-muted">They get their turn in each of these teams too.</p>
          {errors.otherTeamIds && (
            <p role="alert" className="text-[0.78125rem] font-medium text-rose-ink">{errors.otherTeamIds}</p>
          )}
        </fieldset>
      )}

      {showRegion && (
      <FormField
        id={id('region')}
        label={regionRequired ? 'Region' : 'Region (optional)'}
        error={errors.regionId}
        hint={selectedTeam?.region ? `Set by the team: ${selectedTeam.region.name}` : undefined}
      >
        <Select
          id={id('region')}
          value={values.regionId}
          onChange={text('regionId')}
          disabled={loading || Boolean(selectedTeam)}
          {...fieldA11y(id('region'), errors.regionId, { hasHint: Boolean(selectedTeam) })}
        >
          <option value="">{regionOptions.length ? 'No region' : 'No regions yet'}</option>
          {regionOptions.map((region) => (
            <option key={region.id} value={region.id}>
              {region.name}
              {region.isActive ? '' : ' (inactive)'}
            </option>
          ))}
        </Select>
      </FormField>
      )}
    </div>
  )
}
