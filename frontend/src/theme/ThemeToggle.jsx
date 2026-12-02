import { useState } from 'react'
import { useI18n } from '../i18n/I18nContext.jsx'
import { getTheme, setTheme } from './theme.js'
import Icon from '../components/Icon.jsx'

const NEXT = { system: 'light', light: 'dark', dark: 'system' }
const ICON = { system: 'monitor', light: 'sun', dark: 'moon' }

/** One button that cycles System → Light → Dark. */
export default function ThemeToggle() {
  const { t } = useI18n()
  const [theme, setCurrent] = useState(getTheme)
  const next = NEXT[theme]
  const label = t('theme.label', { current: t(`theme.${theme}`), next: t(`theme.${next}`).toLowerCase() })
  return (
    <button type="button" className="icon-btn" onClick={() => setCurrent(setTheme(next))} aria-label={label} title={label}>
      <Icon name={ICON[theme]} />
    </button>
  )
}
