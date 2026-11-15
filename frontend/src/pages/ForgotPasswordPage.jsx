import { useState } from 'react'
import { Link } from 'react-router-dom'
import { forgotPassword } from '../api/auth.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import FormField from '../components/FormField.jsx'

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const [error, setError] = useState(null)
  const [sent, setSent] = useState(null)
  const [submitting, setSubmitting] = useState(false)

  async function submit(event) {
    event.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      setSent((await forgotPassword(email)).message)
    } catch (apiError) {
      setError(apiError)
    } finally {
      setSubmitting(false)
    }
  }

  const emailError = error?.fieldError?.('email')
  return (
    <main className="card narrow">
      <h1>Reset your password</h1>
      {sent ? <p role="status">{sent}</p> : (
        <form onSubmit={submit} noValidate>
          <p className="muted">Enter your account's email and we'll send you a link to choose a new password.</p>
          <FormField id="email" label="Email" type="email" autoComplete="email" required
            value={email} onChange={(event) => setEmail(event.target.value)} error={emailError} />
          <ErrorMessage message={error && !emailError ? error.message : null} />
          <button type="submit" disabled={submitting}>{submitting ? 'Sending…' : 'Send reset link'}</button>
        </form>
      )}
      <p><Link to="/login">Back to log in</Link></p>
    </main>
  )
}
