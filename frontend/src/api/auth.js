import { ApiError, apiRequest, ensureCsrfCookie } from './client.js'

/**
 * Account calls (Laravel AuthController). register/login first fetch a fresh CSRF
 * cookie, as Sanctum requires; the session cookie is then set by Laravel.
 * A user is { id, name, email, email_verified_at, created_at, updated_at }.
 */

/** The logged-in user, or null when not logged in (401). Other errors are thrown. */
export async function getCurrentUser({ signal } = {}) {
  try {
    return await apiRequest('/api/user', { signal, notifyUnauthorized: false })
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return null
    }
    throw error
  }
}

/** Laravel only accepts lowercase emails at registration; login is case-insensitive. */
export function normalizeEmail(email) {
  return email.trim().toLowerCase()
}

export async function register({ name, email, password, passwordConfirmation }) {
  await ensureCsrfCookie()
  return apiRequest('/api/auth/register', {
    method: 'POST',
    body: { name: name.trim(), email: normalizeEmail(email), password, password_confirmation: passwordConfirmation },
    notifyUnauthorized: false,
  })
}

export async function login({ email, password, remember = false }) {
  await ensureCsrfCookie()
  return apiRequest('/api/auth/login', {
    method: 'POST',
    body: { email: normalizeEmail(email), password, remember },
    notifyUnauthorized: false,
  })
}

/** Ends the session. A 401 means it had already ended, which is fine. */
export async function logout() {
  try {
    await apiRequest('/api/auth/logout', { method: 'POST', notifyUnauthorized: false })
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) {
      throw error
    }
  }
}

/** Emails a reset link if the account exists. Resolves with Laravel's (always identical) message. */
export async function forgotPassword(email) {
  await ensureCsrfCookie()
  return apiRequest('/api/auth/forgot-password', { method: 'POST', body: { email: normalizeEmail(email) }, notifyUnauthorized: false })
}

/** Sets a new password with the token from the emailed link. */
export async function resetPassword({ token, email, password, passwordConfirmation }) {
  await ensureCsrfCookie()
  return apiRequest('/api/auth/reset-password', {
    method: 'POST',
    body: { token, email: normalizeEmail(email), password, password_confirmation: passwordConfirmation },
    notifyUnauthorized: false,
  })
}
