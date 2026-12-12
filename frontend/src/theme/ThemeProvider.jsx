import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../auth/useAuth'
import { readStoredTheme, storeTheme, switchTheme, watchSystemTheme } from './applyTheme'
import { DEFAULT_THEME, isThemeId } from './themes'
import { ThemeContext } from './ThemeContext'

/**
 * Holds the colour theme. The choice is kept on this device (so it shows before sign-in, see
 * index.html) and on the person's account (so it follows them to other devices).
 */
export function ThemeProvider({ children }) {
  const { user, updateProfile } = useAuth()
  const [theme, setThemeState] = useState(() => readStoredTheme() ?? DEFAULT_THEME)
  const savedTheme = user?.theme

  // Signed in with a theme saved on the account (e.g. chosen on another device): use it.
  useEffect(() => {
    if (!isThemeId(savedTheme) || savedTheme === readStoredTheme()) return
    storeTheme(savedTheme)
    switchTheme(savedTheme, { update: () => setThemeState(savedTheme) })
  }, [savedTheme])

  // "Match system": follow the device when it switches between light and dark.
  useEffect(() => {
    if (theme !== 'system') return undefined
    return watchSystemTheme(() => switchTheme('system'))
  }, [theme])

  const setTheme = useCallback(
    (next, origin) => {
      if (!isThemeId(next)) return
      storeTheme(next)
      switchTheme(next, { origin, update: () => setThemeState(next) })
      if (user && next !== user.theme) {
        updateProfile({ theme: next }, { quiet: true }).catch(() => {
          // Not saved to the account (offline?): it still applies on this device.
        })
      }
    },
    [user, updateProfile],
  )

  const value = useMemo(() => ({ theme, setTheme }), [theme, setTheme])
  return <ThemeContext value={value}>{children}</ThemeContext>
}
