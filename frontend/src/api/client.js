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

export const API_URL = (import.meta.env.VITE_API_URL ?? (import.meta.env.PROD ? '' : 'http://localhost:8000')).replace(/\/+$/, '')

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
  const headers = await baseHeaders(method)
  let payload

  if (body instanceof FormData) {
    payload = body // the browser sets the multipart Content-Type with its boundary
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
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
  throw failure(response.status, data, notifyUnauthorized)
}

/**
 * Upload a FormData body with POST and report progress (0..1) through `onProgress`.
 * Uses XMLHttpRequest because fetch() can't report upload progress. Same rules as
 * apiRequest: cookies, CSRF header, one retry on 419, 401 handling, ApiError.
 * Cancelling through `signal` rejects with an AbortError.
 */
export async function apiUpload(path, formData, options = {}) {
  const { onProgress, signal, notifyUnauthorized = true, retryOn419 = true } = options
  const headers = await baseHeaders('POST')

  const { status, data } = await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${API_URL}${path}`)
    xhr.withCredentials = true
    for (const [name, value] of Object.entries(headers)) {
      xhr.setRequestHeader(name, value)
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total)
    }
    xhr.onload = () => resolve({ status: xhr.status, data: parseJson(xhr.getResponseHeader('Content-Type'), xhr.responseText) })
    xhr.onerror = () => reject(new ApiError(0, UPLOAD_FAILED_MESSAGE))
    xhr.onabort = () => reject(new DOMException('The upload was cancelled.', 'AbortError'))
    if (signal) {
      if (signal.aborted) {
        reject(new DOMException('The upload was cancelled.', 'AbortError'))
        return
      }
      signal.addEventListener('abort', () => xhr.abort(), { once: true })
    }
    xhr.send(formData)
  })

  if (status === 419 && retryOn419) {
    await ensureCsrfCookie()
    return apiUpload(path, formData, { ...options, retryOn419: false })
  }
  if (status >= 200 && status < 300) {
    return data
  }
  throw failure(status, data, notifyUnauthorized)
}

/** Shown when an upload never got an answer: a file over PHP's limit can end the connection early. */
export const UPLOAD_FAILED_MESSAGE = 'Upload failed: the file may be too large, or the server is unreachable.'

/**
 * Download a file (GET). Returns { blob, filename }; filename comes from the
 * Content-Disposition header (Laravel lets the SPA read it through CORS), or null.
 */
export async function apiDownload(path, options = {}) {
  const { signal, notifyUnauthorized = true } = options
  let response
  try {
    response = await fetch(`${API_URL}${path}`, {
      headers: { Accept: 'application/pdf, application/json' },
      credentials: 'include',
      signal,
    })
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw error
    }
    throw new ApiError(0, DEFAULT_MESSAGES[0])
  }
  if (!response.ok) {
    throw failure(response.status, await readBody(response), notifyUnauthorized)
  }
  return {
    blob: await response.blob(),
    filename: filenameFromContentDisposition(response.headers.get('Content-Disposition')),
  }
}

/**
 * The file name from a Content-Disposition header, preferring the UTF-8 form
 * (filename*=utf-8''Gr%C3%B6%C3%9Fe.pdf) over the plain one. Folders and control
 * characters are removed. Returns null when there is no usable name.
 */
export function filenameFromContentDisposition(header) {
  if (!header) return null
  const encoded = /filename\*\s*=\s*([\w-]+)''([^;]+)/i.exec(header)
  if (encoded) {
    try {
      const name = cleanFilename(decodeURIComponent(encoded[2].trim().replace(/^"(.*)"$/, '$1')))
      if (name) return name
    } catch {
      // fall back to the plain filename below
    }
  }
  const plain = /(?:^|;)\s*filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(header)
  if (plain) {
    return cleanFilename(plain[1] !== undefined ? plain[1].replace(/\\(.)/g, '$1') : plain[2].trim())
  }
  return null
}

function cleanFilename(name) {
  const base = name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return base === '' || base === '.' || base === '..' ? null : base
}

/** Accept header plus, for requests that change something, the CSRF header. */
async function baseHeaders(method) {
  const headers = { Accept: 'application/json' }
  if (CHANGES_SOMETHING.has(method)) {
    if (!readCookie('XSRF-TOKEN')) {
      await ensureCsrfCookie()
    }
    const token = readCookie('XSRF-TOKEN')
    if (token) {
      headers['X-XSRF-TOKEN'] = token
    }
  }
  return headers
}

/** Build the ApiError for a failed response, telling the AuthProvider about a 401. */
function failure(status, data, notifyUnauthorized) {
  const error = toApiError(status, data)
  if (status === 401 && notifyUnauthorized && unauthorizedHandler) {
    unauthorizedHandler()
  }
  return error
}

async function readBody(response) {
  if (response.status === 204) {
    return null
  }
  return parseJson(response.headers.get('Content-Type'), await response.text())
}

function parseJson(contentType, text) {
  if (!(contentType || '').includes('application/json') || !text) {
    return null
  }
  try {
    return JSON.parse(text)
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
