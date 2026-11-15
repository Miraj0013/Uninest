import { useState } from 'react'
import { getTheme, setTheme } from './theme.js'

const NEXT = { system: 'light', light: 'dark', dark: 'system' }
const LABEL = { system: 'System theme', light: 'Light theme', dark: 'Dark theme' }
const ICON = { system: '◐', light: '☀', dark: '☾' }

/** One button that cycles System → Light → Dark. */
export default function ThemeToggle() {
  const [theme, setCurrent] = useState(getTheme)
  const next = NEXT[theme]
  return (
    <button type="button" className="icon-button" onClick={() => setCurrent(setTheme(next))}
      aria-label={`${LABEL[theme]} (switch to ${LABEL[next].toLowerCase()})`} title={`${LABEL[theme]}: click for ${LABEL[next].toLowerCase()}`}>
      <span aria-hidden="true">{ICON[theme]}</span>
    </button>
  )
}
