import { useAuth } from '../auth/AuthContext.jsx'

/** Placeholder until Milestone 9b adds documents and 9c adds questions. */
export default function HomePage() {
  const { user } = useAuth()
  return (
    <main className="card">
      <h1>Welcome, {user.name}</h1>
      <p className="muted">Your documents and questions will appear here.</p>
    </main>
  )
}
