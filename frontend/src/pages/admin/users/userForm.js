import { checkPhone } from '../../../lib/phone'
import { formErrorsFrom } from '../../../lib/forms'

/** Teams someone is in besides their main one: [{ id, name }]. */
export const otherTeamsOf = (user) => (user?.otherTeams ?? []).map((entry) => entry.team).filter(Boolean)

/** Form values for "Add user" / "Edit user". Ids are '' when nothing is selected. */
export function userFormValues(user) {
  return {
    name: user?.name ?? '',
    email: user?.email ?? '',
    phone: user?.phone ?? '',
    title: user?.title ?? '',
    roleId: user?.role?.id ?? '',
    teamId: user?.team?.id ?? '',
    otherTeamIds: otherTeamsOf(user).map((team) => team.id),
    regionId: user?.region?.id ?? '',
  }
}

/** Quick checks before calling the API (the server validates everything again). */
export function validateUserForm(values, role) {
  const errors = {}
  if (values.name.trim().length < 2) errors.name = 'Enter their full name.'
  const phone = checkPhone(values.phone)
  if (phone.state === 'invalid' || phone.state === 'short') errors.phone = phone.message
  if (!/^\S+@\S+\.\S+$/.test(values.email.trim())) errors.email = 'Enter a valid email address.'
  if (!values.roleId) errors.roleId = 'Choose a role.'
  if (role?.scope === 'team' && !values.teamId) errors.teamId = `${role.name} needs a team.`
  if (role?.scope === 'region' && !values.teamId && !values.regionId) {
    errors.regionId = `${role.name} needs a region (or a team in one).`
  }
  return errors
}

// Server error codes that belong to a specific field.
const CODE_TO_FIELD = {
  EMAIL_TAKEN: 'email',
  DUPLICATE_KEY: 'email',
  ROLE_NOT_ASSIGNABLE: 'roleId',
  ROLE_NOT_FOUND: 'roleId',
  TEAM_REQUIRED: 'teamId',
  INVALID_TEAM: 'teamId',
  TEAM_REGION_MISMATCH: 'teamId',
  OTHER_TEAMS_NEED_TEAM: 'otherTeamIds',
  INVALID_OTHER_TEAM: 'otherTeamIds',
  REGION_REQUIRED: 'regionId',
  INVALID_REGION: 'regionId',
}

/** Turns an API error into { formError, fieldErrors }, putting known problems next to their field. */
export function userFormErrors(error) {
  const field = CODE_TO_FIELD[error?.code]
  if (field) return { formError: '', fieldErrors: { [field]: error.message } }
  return formErrorsFrom(error)
}

const nullIfEmpty = (value) => value || null

/** Body for POST /users. The region comes from the team when one is chosen. */
export function createUserPayload(values, password) {
  return {
    name: values.name.trim(),
    email: values.email.trim(),
    ...(values.phone.trim() && { phone: values.phone.trim() }),
    ...(values.title.trim() && { title: values.title.trim() }),
    password,
    roleId: values.roleId,
    ...(values.teamId ? { teamId: values.teamId } : values.regionId && { regionId: values.regionId }),
    ...(values.otherTeamIds.length > 0 && { otherTeamIds: values.otherTeamIds }),
  }
}

/** Body for PATCH /users/:id with only what changed. Role, team and region travel together. */
export function updateUserPayload(original, values) {
  const changes = {}
  for (const field of ['name', 'email', 'phone', 'title']) {
    if (values[field].trim() !== original[field]) changes[field] = values[field].trim()
  }
  const placementChanged = ['roleId', 'teamId', 'regionId'].some((field) => values[field] !== original[field])
  if (placementChanged) {
    changes.roleId = values.roleId
    changes.teamId = nullIfEmpty(values.teamId)
    changes.regionId = nullIfEmpty(values.regionId)
  }
  const sorted = (ids) => [...ids].sort().join()
  if (placementChanged || sorted(values.otherTeamIds) !== sorted(original.otherTeamIds)) {
    changes.otherTeamIds = values.otherTeamIds
  }
  return changes
}
