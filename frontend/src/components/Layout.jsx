import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext.jsx'
import { LANGUAGES, useI18n } from '../i18n/I18nContext.jsx'
import NotificationBell from '../notifications/NotificationBell.jsx'
import ThemeToggle from '../theme/ThemeToggle.jsx'
import { initials } from '../utils/format.js'
import ErrorMessage from './ErrorMessage.jsx'
import HealthBanner from './HealthBanner.jsx'

/** Full-screen pages (reader, exam in progress) manage their own padding and height. */
const FLUSH = [/^\/materials\/\d+/, /^\/attempts\/\d+/]

/** Header (brand, navigation, language, theme, notifications, account menu), health banner, page. */
export default function Layout({ children }) {
  const { user, logout } = useAuth()
  const { t } = useI18n()
  const [error, setError] = useState(null)
  const location = useLocation()
  const flush = FLUSH.some((pattern) => pattern.test(location.pathname))

  async function handleLogout() {
    setError(null)
    try {
      await logout()
    } catch (apiError) {
      setError(apiError.message) // the user is logged out locally anyway
    }
  }

  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand"><span className="brand-mark" aria-hidden="true">U</span><span className="brand-text">UniNest</span></Link>
        {user ? (
          <nav className="mainnav" aria-label={t('nav.main')}>
            <NavLink to="/" end>{t('nav.home')}</NavLink>
            <NavLink to="/library">{t('nav.library')}</NavLink>
            <NavLink to="/exams">{t('nav.exams')}</NavLink>
            <NavLink to="/discuss">{t('nav.discuss')}</NavLink>
          </nav>
        ) : <span style={{ flex: 1 }} />}
        <div className="account">
          <LanguageSwitch />
          <ThemeToggle />
          {user && <NotificationBell />}
          {user && <AccountMenu user={user} onLogout={handleLogout} />}
        </div>
      </header>
      <HealthBanner />
      <ErrorMessage message={error} />
      <div className={flush ? 'page flush' : 'page'}>{children}</div>
    </>
  )
}

/** EN | বাং, like Codeforces' language switch. */
function LanguageSwitch() {
  const { lang, setLang, t } = useI18n()
  return (
    <div className="lang-switch" role="group" aria-label={t('nav.language')}>
      {LANGUAGES.map((l) => (
        <button key={l.code} type="button" aria-pressed={lang === l.code} lang={l.code} title={l.label} onClick={() => setLang(l.code)}>{l.short}</button>
      ))}
    </div>
  )
}

function AccountMenu({ user, onLogout }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  const location = useLocation()

  // Close after navigating — only on a real change of page, not when the menu first mounts
  // (that early run could close a menu opened a moment before).
  const lastPath = useRef(location.pathname)
  useEffect(() => {
    if (lastPath.current !== location.pathname) setOpen(false)
    lastPath.current = location.pathname
  }, [location.pathname])
  useEffect(() => {
    if (!open) return undefined
    const close = (event) => {
      if (event.type === 'keydown' ? event.key === 'Escape' : !ref.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])

  return (
    <div className="menu" ref={ref}>
      <button type="button" className="menu-trigger" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen(!open)} aria-label={t('nav.account')}>
        <span className="avatar" aria-hidden="true">{initials(user.name)}</span>
        <span className="account-name" title={user.email}>{user.name}</span>
      </button>
      {open && (
        <div className="menu-panel" role="menu">
          <div className="menu-head"><strong>{user.name}</strong><span className="small muted">{user.email}</span></div>
          <Link role="menuitem" className="menu-item" to="/profile">👤 {t('nav.profile')}</Link>
          <Link role="menuitem" className="menu-item" to="/uploads">📁 {t('nav.uploads')}</Link>
          <Link role="menuitem" className="menu-item" to="/exams?scope=mine">📝 {t('nav.my_exams')}</Link>
          <button type="button" role="menuitem" className="menu-item" onClick={onLogout}>↪ {t('nav.logout')}</button>
        </div>
      )}
    </div>
  )
}
