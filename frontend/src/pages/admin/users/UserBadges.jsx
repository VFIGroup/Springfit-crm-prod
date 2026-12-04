import { Pill } from '../../../components/ui/Pill'

/** One compact status for tables: Deactivated, Temp password (hasn't set their own yet) or Active. */
export function UserStatusPill({ user }) {
  if (!user.isActive) return <Pill tone="neutral">Deactivated</Pill>
  if (user.mustChangePassword) {
    return (
      <Pill tone="sun" title="Hasn't chosen their own password yet">
        Temp password
      </Pill>
    )
  }
  return <Pill tone="mint">Active</Pill>
}

/** Status pills for a user: Active / Deactivated, "You", "Temporary password". */
export function UserBadges({ user, isSelf }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Pill tone={user.isActive ? 'mint' : 'neutral'}>{user.isActive ? 'Active' : 'Deactivated'}</Pill>
      {isSelf && <Pill tone="lavender">You</Pill>}
      {user.isActive && user.mustChangePassword && (
        <Pill tone="sun" title="Hasn't chosen their own password yet">
          Temporary password
        </Pill>
      )}
    </span>
  )
}
