/**
 * The one place that talks to the Laravel API.
 *
 * How the SPA authenticates (Laravel Sanctum "SPA authentication"):
 * - Every request sends cookies (`credentials: 'include'`). The session cookie is
 *   HttpOnly: JavaScript never sees it, and nothing is kept in localStorage.
 * - Requests that change something (POST/PUT/PATCH/DELETE) must prove they come from
 *   this app: we copy the value of the readable `XSRF-TOKEN` cookie into the
 *   `X-XSRF-TOKEN` header. GET /sanctum/csrf-cookie creates that cookie.
 * - 419 means the CSRF token is stale (e.g. the session expired): we fetch a fresh
 *   cookie and retry the request ONCE.
 * - 401 means "not logged in": the AuthProvider is told, so the app shows the login page.
 *
 * Always use "localhost" (not 127.0.0.1) for both the SPA and the API, or the
 * browser won't share the cookies between them.
 */

export const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:8000').replace(/\/+$/, '')

const CHANGES_SOMETHING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

const DEFAULT_MESSAGES = {
  0: 'Cannot reach the UniNest server. Is it running?',
  401: 'Please log in.',
  403: 'You are not allowed to do that.',
  404: 'Not found.',
  413: 'The file is too large.',
  419: 'Your session expired. Please try again.',
  429: 'Too many requests. Please wait a moment and try again.',
}

/**
 * A failed API call. `status` is the HTTP status (0 = the server could not be reached),
 * `errors` the validation messages per field ({ email: ['...'] }), `data` the full JSON
 * body (some responses carry extra fields, e.g. existing_document_id).
 */
export class ApiError extends Error {
  constructor(status, message, { errors = {}, data = null } = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.errors = errors
    this.data = data
  }

  /** First validation message for a field, or undefined. */
  fieldError(field) {
    return this.errors[field]?.[0]
  }
}

let unauthorizedHandler = null

/** Register what to do when any request answers 401 (the AuthProvider clears the user). */
export function onUnauthorized(handler) {
  unauthorizedHandler = handler
}

/** Read a cookie by name (decoded), or null. */
export function readCookie(name) {
  for (const part of document.cookie ? document.cookie.split('; ') : []) {
    const index = part.indexOf('=')
    if (part.slice(0, index) === name) {
      try {
        return decodeURIComponent(part.slice(index + 1))
      } catch {
        return null
      }
    }
  }
  return null
}

/** Ask Laravel for a fresh XSRF-TOKEN cookie (and a session). */
export async function ensureCsrfCookie() {
  let response
  try {
    response = await fetch(`${API_URL}/sanctum/csrf-cookie`, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    })
  } catch {
    throw new ApiError(0, DEFAULT_MESSAGES[0])
  }
  if (!response.ok) {
    throw new ApiError(response.status, 'Could not start a secure session. Please reload the page.')
  }
}

/**
 * Call the API. Returns the parsed JSON body (null for empty responses such as 204).
 * Throws ApiError for any non-2xx answer or network failure; an aborted request
 * (AbortController) rethrows the browser's AbortError unchanged.
 *
 * @param {string} path  e.g. '/api/user'
 * @param {{method?: string, body?: object|FormData, signal?: AbortSignal,
 *          notifyUnauthorized?: boolean, retryOn419?: boolean}} [options]
 */
export async function apiRequest(path, options = {}) {
  const { method = 'GET', body, signal, notifyUnauthorized = true, retryOn419 = true } = options
  const headers = { Accept: 'application/json' }
  let payload

  if (body instanceof FormData) {
    payload = body // the browser sets the multipart Content-Type with its boundary
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }

  if (CHANGES_SOMETHING.has(method)) {
    if (!readCookie('XSRF-TOKEN')) {
      await ensureCsrfCookie()
    }
    const token = readCookie('XSRF-TOKEN')
    if (token) {
      headers['X-XSRF-TOKEN'] = token
    }
  }

  let response
  try {
    response = await fetch(`${API_URL}${path}`, { method, headers, body: payload, credentials: 'include', signal })
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw error
    }
    throw new ApiError(0, DEFAULT_MESSAGES[0])
  }

  if (response.status === 419 && retryOn419 && CHANGES_SOMETHING.has(method)) {
    await ensureCsrfCookie()
    return apiRequest(path, { ...options, retryOn419: false }) // only once: a second 419 is reported
  }

  const data = await readBody(response)
  if (response.ok) {
    return data
  }

  const error = toApiError(response.status, data)
  if (response.status === 401 && notifyUnauthorized && unauthorizedHandler) {
    unauthorizedHandler()
  }
  throw error
}

async function readBody(response) {
  if (response.status === 204) {
    return null
  }
  const type = response.headers.get('Content-Type') || ''
  if (!type.includes('application/json')) {
    return null
  }
  try {
    return await response.json()
  } catch {
    return null
  }
}

/** Turn Laravel's error JSON ({ message, errors }) into an ApiError with a readable message. */
export function toApiError(status, data) {
  const errors = {}
  if (data && typeof data.errors === 'object' && data.errors !== null) {
    for (const [field, messages] of Object.entries(data.errors)) {
      errors[field] = (Array.isArray(messages) ? messages : [messages]).map(String)
    }
  }
  const serverMessage = typeof data?.message === 'string' && data.message.trim() !== '' ? data.message : null
  const message = serverMessage
    ?? DEFAULT_MESSAGES[status]
    ?? (status >= 500 ? 'The server had a problem. Please try again.' : `Request failed (${status}).`)

  return new ApiError(status, message, { errors, data })
}
