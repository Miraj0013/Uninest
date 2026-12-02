import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext.jsx'
import ErrorMessage from '../components/ErrorMessage.jsx'
import FormField from '../components/FormField.jsx'
import { useI18n } from '../i18n/I18nContext.jsx'

const MIN_PASSWORD = 8 // same rule as Laravel (Password::min(8))

export default function RegisterPage() {
  const { t } = useI18n()
  const { register } = useAuth()
  const navigate = useNavigate()
  const [form, setForm] = useState({ name: '', email: '', password: '', passwordConfirmation: '' })
  const [error, setError] = useState(null)
  const [localErrors, setLocalErrors] = useState({})
  const [submitting, setSubmitting] = useState(false)

  const update = (field) => (event) => setForm({ ...form, [field]: event.target.value })

  async function submit(event) {
    event.preventDefault()
    // Quick checks so obvious mistakes don't need a round trip; Laravel still validates everything.
    const problems = {}
    if (form.password.length < MIN_PASSWORD) problems.password = `The password must be at least ${MIN_PASSWORD} characters.`
    if (form.password !== form.passwordConfirmation) problems.passwordConfirmation = 'The passwords do not match.'
    setLocalErrors(problems)
    if (Object.keys(problems).length > 0) return

    setSubmitting(true)
    setError(null)
    try {
      await register(form)
      navigate('/', { replace: true })
    } catch (apiError) {
      setError(apiError)
      setSubmitting(false)
    }
  }

  const fieldError = (field) => localErrors[field] ?? error?.fieldError?.(field)
  const hasFieldErrors = error && Object.keys(error.errors ?? {}).length > 0
  return (
    <main className="auth-wrap"><div className="card narrow">
      <h1>{t('Create an account')}</h1>
      <form onSubmit={submit} noValidate>
        <FormField id="name" label={t('Name')} autoComplete="name" required
          value={form.name} onChange={update('name')} error={fieldError('name')} />
        <FormField id="email" label={t('Email')} type="email" autoComplete="email" required
          value={form.email} onChange={update('email')} error={fieldError('email')} />
        <FormField id="password" label={t('Password (at least 8 characters)')} type="password" autoComplete="new-password" required
          value={form.password} onChange={update('password')} error={fieldError('password')} />
        <FormField id="passwordConfirmation" label={t('Repeat password')} type="password" autoComplete="new-password" required
          value={form.passwordConfirmation} onChange={update('passwordConfirmation')} error={fieldError('passwordConfirmation')} />
        <ErrorMessage message={error && !hasFieldErrors ? error.message : null} />
        <button type="submit" disabled={submitting}>{submitting ? t('Creating account…') : t('Create account')}</button>
      </form>
      <p>{t('Already registered?')} <Link to="/login">{t('Log in')}</Link></p>
    </div></main>
  )
}
