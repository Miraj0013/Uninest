import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from './AuthContext.jsx'

/** Pages that need a logged-in user. Others are sent to /login and come back afterwards. */
export function RequireAuth({ children }) {
  const { user, loading } = useAuth()
  const location = useLocation()

  if (loading) {
    return <p className="muted" role="status">Loading…</p>
  }
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  }
  return children
}

/** Login and register pages: a logged-in user goes straight to the app. */
export function GuestOnly({ children }) {
  const { user, loading } = useAuth()

  if (loading) {
    return <p className="muted" role="status">Loading…</p>
  }
  if (user) {
    return <Navigate to="/" replace />
  }
  return children
}
