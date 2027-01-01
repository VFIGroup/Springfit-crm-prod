const FIELD_NAMES = { name: 'name', email: 'email', phone: 'phone', team: 'team', otherTeams: 'other teams', region: 'region' }

const joinList = (items) =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`

/**
 * One audit log entry about a user, in plain English.
 * `lookups.roleName(id)` turns role ids from the log into names.
 */
export function describeUserActivity(entry, lookups) {
  switch (entry.action) {
    case 'user.create':
      return 'Account created'
    case 'user.password_reset':
      return 'Given a new temporary password'
    case 'auth.password_change':
      return 'Set a new password'
    case 'auth.password_reset':
      return 'Reset password by email'
    case 'auth.logout_all':
      return 'Signed out of all devices'
    case 'auth.login':
      return entry.changes?.method === 'email_code' ? 'Signed in with an email code' : 'Signed in'
    case 'auth.login_failed':
      return 'Sign-in failed'
    case 'auth.login_code_sent':
      return 'Sign-in code emailed'
    case 'auth.password_reset_code_sent':
      return 'Password reset code emailed'
    case 'auth.logout':
      return 'Signed out'
    case 'auth.session_revoke':
      return entry.changes?.all ? 'Signed out of every device by an admin' : 'Signed out of a device by an admin'
    case 'user.update': {
      const changes = entry.changes ?? {}
      const parts = []
      if (changes.isActive) parts.push(changes.isActive.to ? 'Reactivated' : 'Deactivated')
      if (changes.role) {
        parts.push(`Role changed from ${lookups.roleName(changes.role.from)} to ${lookups.roleName(changes.role.to)}`)
      }
      const fields = Object.keys(changes)
        .filter((field) => FIELD_NAMES[field])
        .map((field) => FIELD_NAMES[field])
      if (fields.length) parts.push(`Updated ${joinList(fields)}`)
      return parts.length ? parts.join(' · ') : 'Details updated'
    }
    default:
      return entry.action
  }
}
