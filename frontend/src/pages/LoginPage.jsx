import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext.jsx'
import ErrorMessage from '../components/ErrorMessage.jsx'
import FormField from '../components/FormField.jsx'

export default function LoginPage() {
  const { login, startupError } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [form, setForm] = useState({ email: '', password: '', remember: false })
  const [error, setError] = useState(null)
  const [submitting, setSubmitting] = useState(false)

  const update = (field) => (event) =>
    setForm({ ...form, [field]: event.target.type === 'checkbox' ? event.target.checked : event.target.value })

  async function submit(event) {
    event.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      await login(form)
      navigate(location.state?.from || '/', { replace: true })
    } catch (apiError) {
      setError(apiError)
      setSubmitting(false)
    }
  }

  // Laravel puts "wrong credentials" and "too many attempts" on the email field.
  const emailError = error?.fieldError?.('email')
  return (
    <main className="card narrow">
      <h1>Log in</h1>
      <ErrorMessage message={startupError} />
      <form onSubmit={submit} noValidate>
        <FormField id="email" label="Email" type="email" autoComplete="email" required
          value={form.email} onChange={update('email')} error={emailError} />
        <FormField id="password" label="Password" type="password" autoComplete="current-password" required
          value={form.password} onChange={update('password')} error={error?.fieldError?.('password')} />
        <label className="checkbox">
          <input type="checkbox" checked={form.remember} onChange={update('remember')} /> Remember me
        </label>
        <ErrorMessage message={error && !emailError && !error.fieldError?.('password') ? error.message : null} />
        <button type="submit" disabled={submitting}>{submitting ? 'Logging in…' : 'Log in'}</button>
      </form>
      <p><Link to="/forgot-password">Forgot your password?</Link></p>
      <p>No account yet? <Link to="/register">Create one</Link></p>
    </main>
  )
}
