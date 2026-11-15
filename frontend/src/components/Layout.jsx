import { useState } from 'react'
import { Link, NavLink } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext.jsx'
import NotificationBell from '../notifications/NotificationBell.jsx'
import ThemeToggle from '../theme/ThemeToggle.jsx'
import { initials } from '../utils/format.js'
import ErrorMessage from './ErrorMessage.jsx'
import HealthBanner from './HealthBanner.jsx'

/** Header (brand, main navigation, theme, notifications, account), the health banner, then the page. */
export default function Layout({ children }) {
  const { user, logout } = useAuth()
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  async function handleLogout() {
    setBusy(true)
    setError(null)
    try {
      await logout()
    } catch (apiError) {
      setError(apiError.message) // the user is logged out locally anyway
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand"><span className="brand-mark" aria-hidden="true">U</span>UniNest</Link>
        {user && (
          <nav className="mainnav" aria-label="Main">
            <NavLink to="/" end>Home</NavLink>
            <NavLink to="/library">Library</NavLink>
            <NavLink to="/exams">Exam Studio</NavLink>
            <NavLink to="/uploads">My uploads</NavLink>
          </nav>
        )}
        <span className="account">
          <ThemeToggle />
          {user && <NotificationBell />}
          {user && (
            <>
              <span className="avatar" aria-hidden="true">{initials(user.name)}</span>
              <span className="account-name" title={user.email}>{user.name}</span>
              <button type="button" className="secondary" onClick={handleLogout} disabled={busy}>Log out</button>
            </>
          )}
        </span>
      </header>
      <HealthBanner />
      <ErrorMessage message={error} />
      <div className="page">{children}</div>
    </>
  )
}
