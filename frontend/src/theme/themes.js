/**
 * The colour themes people can pick (Account → Appearance). Colours live in styles/themes.css;
 * `swatch` is only for the picker's preview. Keep ids in step with THEME_IDS in the backend
 * (src/constants/themes.js).
 */
export const THEMES = [
  { id: 'light', name: 'Light', mode: 'light', description: 'Clean and bright' },
  { id: 'paper', name: 'Paper', mode: 'light', description: 'Warm, easy on the eyes' },
  { id: 'dark', name: 'Dark', mode: 'dark', description: 'Charcoal with indigo' },
  { id: 'dim', name: 'Dim', mode: 'dark', description: 'Soft slate, low glare' },
  { id: 'midnight', name: 'Midnight', mode: 'dark', description: 'Deep navy, editor blue' },
  { id: 'black', name: 'Black', mode: 'dark', description: 'True black for OLED' },
]

export const SYSTEM_THEME = { id: 'system', name: 'Match system', mode: 'auto', description: 'Follows this device' }

export const DEFAULT_THEME = 'light'
export const THEME_STORAGE_KEY = 'vfi-theme'
export const THEME_IDS = [...THEMES.map((theme) => theme.id), SYSTEM_THEME.id]

export const isThemeId = (id) => THEME_IDS.includes(id)
