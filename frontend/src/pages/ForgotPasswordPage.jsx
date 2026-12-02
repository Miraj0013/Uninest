import { useState } from 'react'
import { Link } from 'react-router-dom'
import { forgotPassword } from '../api/auth.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import FormField from '../components/FormField.jsx'
import { useI18n } from '../i18n/I18nContext.jsx'

export default function ForgotPasswordPage() {
  const { t } = useI18n()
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
    <main className="auth-wrap"><div className="card narrow">
      <h1>{t('Reset your password')}</h1>
      {sent ? <p role="status">{sent}</p> : (
        <form onSubmit={submit} noValidate>
          <p className="muted">{t('Enter your account\'s email and we\'ll send you a link to choose a new password.')}</p>
          <FormField id="email" label={t('Email')} type="email" autoComplete="email" required
            value={email} onChange={(event) => setEmail(event.target.value)} error={emailError} />
          <ErrorMessage message={error && !emailError ? error.message : null} />
          <button type="submit" disabled={submitting}>{submitting ? t('Sending…') : t('Send reset link')}</button>
        </form>
      )}
      <p><Link to="/login">{t('Back to log in')}</Link></p>
    </div></main>
  )
}
