import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { resetPassword } from '../api/auth.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import FormField from '../components/FormField.jsx'

/** Opened from the emailed link: /reset-password?token=…&email=… */
export default function ResetPasswordPage() {
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const [form, setForm] = useState({ email: params.get('email') ?? '', password: '', passwordConfirmation: '' })
  const [error, setError] = useState(null)
  const [done, setDone] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const update = (field) => (event) => setForm({ ...form, [field]: event.target.value })

  async function submit(event) {
    event.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      setDone((await resetPassword({ token, ...form })).message)
    } catch (apiError) {
      setError(apiError)
    } finally {
      setSubmitting(false)
    }
  }

  if (!token) {
    return (
      <main className="card narrow">
        <h1>Choose a new password</h1>
        <p className="error" role="alert">This link is incomplete. Open the link from the email again, or ask for a new one.</p>
        <p><Link to="/forgot-password">Ask for a new link</Link></p>
      </main>
    )
  }

  const emailError = error?.fieldError?.('email')
  const passwordError = error?.fieldError?.('password')
  return (
    <main className="card narrow">
      <h1>Choose a new password</h1>
      {done ? <p role="status">{done} <Link to="/login">Log in</Link></p> : (
        <form onSubmit={submit} noValidate>
          <FormField id="email" label="Email" type="email" autoComplete="email" required
            value={form.email} onChange={update('email')} error={emailError} />
          <FormField id="password" label="New password (at least 8 characters)" type="password" autoComplete="new-password" required
            value={form.password} onChange={update('password')} error={passwordError} />
          <FormField id="password-confirmation" label="Repeat new password" type="password" autoComplete="new-password" required
            value={form.passwordConfirmation} onChange={update('passwordConfirmation')} />
          <ErrorMessage message={error && !emailError && !passwordError ? error.message : null} />
          {emailError && <p><Link to="/forgot-password">Ask for a new link</Link></p>}
          <button type="submit" disabled={submitting}>{submitting ? 'Saving…' : 'Set new password'}</button>
        </form>
      )}
    </main>
  )
}
