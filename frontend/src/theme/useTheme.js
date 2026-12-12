import { useContext } from 'react'
import { ThemeContext } from './ThemeContext'

/**
 * The colour theme: `{ theme, setTheme }`. `theme` is the choice ("system" included);
 * `setTheme(id, origin?)` switches, spreading from `origin` ({ x, y }) as a circle.
 */
export function useTheme() {
  const value = useContext(ThemeContext)
  if (!value) throw new Error('useTheme must be used inside <ThemeProvider>')
  return value
}
