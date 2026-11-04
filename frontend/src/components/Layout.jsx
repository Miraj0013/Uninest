import { useState } from 'react'
import { useAuth } from '../auth/AuthContext.jsx'
import ErrorMessage from './ErrorMessage.jsx'
import HealthBanner from './HealthBanner.jsx'

/** Header with the user's name and a logout button, the health banner, then the page. */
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
        <span className="brand">UniNest</span>
        {user && (
          <span className="account">
            <span className="muted">{user.email}</span>
            <button type="button" className="secondary" onClick={handleLogout} disabled={busy}>Log out</button>
          </span>
        )}
      </header>
      <HealthBanner />
      <ErrorMessage message={error} />
      <div className="page">{children}</div>
    </>
  )
}
