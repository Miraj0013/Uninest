/**
 * Light / dark / system theme. The choice is a per-browser convenience, so it lives in
 * localStorage (never anything about the account). index.html applies it before React
 * starts, so the page doesn't flash in the wrong colours.
 */
export const THEMES = ['system', 'light', 'dark']
const KEY = 'uninest-theme'

export function getTheme() {
  try {
    const value = localStorage.getItem(KEY)
    return THEMES.includes(value) ? value : 'system'
  } catch {
    return 'system' // private mode or blocked storage: follow the system
  }
}

export function setTheme(theme) {
  const value = THEMES.includes(theme) ? theme : 'system'
  try {
    if (value === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, value)
  } catch {
    // not remembered, but still applied for this page
  }
  applyTheme(value)
  return value
}

/** "system" removes the attribute, so the CSS follows prefers-color-scheme. */
export function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-theme', theme)
  else document.documentElement.removeAttribute('data-theme')
}
