import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { SCOPE_RANK } from '../constants/permissions'
import { api, onSessionEvent, refreshSession, setAccessToken } from '../lib/api'
import { queryClient } from '../lib/queryClient'
import { AuthContext } from './AuthContext'

const NO_PERMISSIONS = new Set()

/** Orbi's conversations are kept in this browser (components/orbi); signing out removes them. */
function forgetOrbiChats() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith('vfi.orbi.')) localStorage.removeItem(key)
  } catch {
    // storage blocked: nothing was kept
  }
}
const SIGNED_OUT = { status: 'unauthenticated', user: null, permissions: NO_PERMISSIONS, signedInWith: null }

/** Holds who is signed in. Wrap the app in it once (see main.jsx). */
export function AuthProvider({ children }) {
  const [session, setSession] = useState({ ...SIGNED_OUT, status: 'loading' })
  const signedInUserId = useRef(null)

  // signedInWith: 'password' | 'email_code' (how this device signed in).
  const applySession = useCallback(({ user, permissions, accessToken, signedInWith }) => {
    // A different person signed in on this browser: drop everything cached for the last one.
    if (signedInUserId.current && signedInUserId.current !== user.id) queryClient.clear()
    signedInUserId.current = user.id
    setAccessToken(accessToken)
    setSession({
      status: 'authenticated',
      user,
      permissions: new Set(permissions),
      signedInWith: signedInWith ?? 'password',
    })
  }, [])

  const clearSession = useCallback(() => {
    signedInUserId.current = null
    setAccessToken(null)
    queryClient.clear()
    forgetOrbiChats()
    setSession(SIGNED_OUT)
  }, [])

  // On first load, restore the session from the refresh cookie (if there is one).
  useEffect(() => {
    let cancelled = false
    refreshSession()
      .then((data) => !cancelled && applySession(data))
      .catch(() => !cancelled && clearSession())
    return () => {
      cancelled = true
    }
  }, [applySession, clearSession])

  // React to the API saying the session ended or a password change is needed.
  useEffect(() => {
    onSessionEvent((event) => {
      if (event === 'expired') clearSession()
      if (event === 'password-change-required') {
        setSession((current) =>
          current.user ? { ...current, user: { ...current.user, mustChangePassword: true } } : current,
        )
      }
    })
    return () => onSessionEvent(() => {})
  }, [clearSession])

  const login = useCallback(
    async ({ email, password, remember }) => {
      const { data } = await api.post('/auth/login', { email, password, remember })
      applySession(data)
      return data.user
    },
    [applySession],
  )

  /** Signs in with the 6-digit code emailed by POST /auth/login/code. */
  const loginWithCode = useCallback(
    async ({ email, code, remember }) => {
      const { data } = await api.post('/auth/login/code/verify', { email, code, remember })
      applySession(data)
      return data.user
    },
    [applySession],
  )

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout')
    } catch {
      // Sign out locally even if the server can't be reached.
    }
    clearSession()
  }, [clearSession])

  const changePassword = useCallback(
    // `code`: the emailed 6-digit code, when password changes need one.
    // `currentPassword` can be left out only on a temporary password after an email-code sign-in.
    async ({ currentPassword, newPassword, code }) => {
      const { data } = await api.patch('/auth/change-password', {
        ...(currentPassword && { currentPassword }),
        newPassword,
        ...(code && { code }),
      })
      applySession(data)
    },
    [applySession],
  )

  /**
   * Saves the signed-in person's own name / phone / theme; the new details show everywhere at once.
   * `quiet`: nothing other screens show changed (the theme), so don't reload their data.
   */
  const updateProfile = useCallback(async (changes, { quiet = false } = {}) => {
    const { data } = await api.patch('/users/me', changes)
    setSession((current) => (current.user ? { ...current, user: { ...current.user, ...data.user } } : current))
    if (!quiet) queryClient.invalidateQueries() // lists and profiles that show their name
    return data.user
  }, [])

  /** Updates fields of the signed-in user on this screen only (the server already saved them). */
  const patchUser = useCallback((fields) => {
    setSession((current) => (current.user ? { ...current, user: { ...current.user, ...fields } } : current))
  }, [])

  /** Ends every session of this account (other phones and browsers too), then this one. */
  const logoutEverywhere = useCallback(async () => {
    await api.post('/auth/logout-all')
    clearSession()
  }, [clearSession])

  const value = useMemo(
    () => ({
      ...session,
      can: (permission) => session.permissions.has(permission),
      canAny: (permissions) => permissions.some((permission) => session.permissions.has(permission)),
      /**
       * Same rule as the API: you may assign or edit a role only if you already hold all of its
       * permissions and your scope is at least as wide. Used to lock what can't be granted.
       * The Developer role: only a Developer gives it, takes it away or manages its holders.
       */
      canGrant: (role) =>
        Boolean(role) &&
        (role.slug !== 'developer' || session.user?.role?.slug === 'developer') &&
        role.permissions.every((permission) => session.permissions.has(permission)) &&
        SCOPE_RANK[role.scope] <= SCOPE_RANK[session.user?.role?.scope ?? 'own'],
      login,
      loginWithCode,
      logout,
      logoutEverywhere,
      changePassword,
      updateProfile,
      patchUser,
    }),
    [session, login, loginWithCode, logout, logoutEverywhere, changePassword, updateProfile, patchUser],
  )

  return <AuthContext value={value}>{children}</AuthContext>
}
