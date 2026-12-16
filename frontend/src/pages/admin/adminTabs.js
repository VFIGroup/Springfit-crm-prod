import { P } from '../../constants/permissions'

/** Sections of "Users and roles". A tab shows if the user has any of its permissions. */
export const ADMIN_TABS = [
  { to: '/admin/users', label: 'Users', permissions: [P.USER_VIEW] },
  { to: '/admin/roles', label: 'Roles', permissions: [P.ROLE_MANAGE, P.USER_MANAGE, P.USER_VIEW] },
  { to: '/admin/teams', label: 'Teams', permissions: [P.ORG_MANAGE, P.USER_MANAGE, P.USER_VIEW] },
  { to: '/admin/activity', label: 'Activity logs', permissions: [P.AUDIT_VIEW] },
  { to: '/admin/integrations', label: 'Integrations', permissions: [P.INTEGRATION_MANAGE] },
]

export const ADMIN_PERMISSIONS = [...new Set(ADMIN_TABS.flatMap((tab) => tab.permissions))]
