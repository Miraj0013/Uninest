import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, apiRequest, onUnauthorized, readCookie, toApiError } from './client.js'
import { clearCookies, fakeServer, json, setCookie } from '../test/fakeServer.js'

beforeEach(() => clearCookies())
afterEach(() => {
  onUnauthorized(null)
  vi.unstubAllGlobals()
})

describe('cookies and CSRF', () => {
  it('sends cookies and asks for JSON, without a CSRF header on GET', async () => {
    setCookie('XSRF-TOKEN', 'abc')
    const { calls } = fakeServer({ 'GET /api/user': () => json(200, { id: 1 }) })

    await expect(apiRequest('/api/user')).resolves.toEqual({ id: 1 })

    expect(calls[0].url).toBe('http://localhost:8000/api/user')
    expect(calls[0].init.credentials).toBe('include')
    expect(calls[0].headers.Accept).toBe('application/json')
    expect(calls[0].headers['X-XSRF-TOKEN']).toBeUndefined()
  })

  it('copies the URL-decoded XSRF-TOKEN cookie into X-XSRF-TOKEN on POST', async () => {
    setCookie('XSRF-TOKEN', encodeURIComponent('eyJpdiI6=='))
    const { calls } = fakeServer({ 'POST /api/auth/logout': () => new Response(null, { status: 204 }) })

    await expect(apiRequest('/api/auth/logout', { method: 'POST' })).resolves.toBeNull()

    expect(calls).toHaveLength(1)
    expect(calls[0].headers['X-XSRF-TOKEN']).toBe('eyJpdiI6==')
    expect(calls[0].init.credentials).toBe('include')
  })

  it('fetches the CSRF cookie first when it is missing', async () => {
    const { calls } = fakeServer({ 'DELETE /api/questions/3': () => new Response(null, { status: 204 }) })

    await apiRequest('/api/questions/3', { method: 'DELETE' })

    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /sanctum/csrf-cookie', 'DELETE /api/questions/3'])
    expect(calls[0].init.credentials).toBe('include')
    expect(calls[1].headers['X-XSRF-TOKEN']).toBe('token-1=')
  })

  it('sends JSON bodies as JSON and FormData untouched (browser sets the multipart boundary)', async () => {
    setCookie('XSRF-TOKEN', 't')
    const { calls } = fakeServer({ 'POST /api/x': () => json(201, {}) })
    const form = new FormData()
    form.append('title', 'Notes')

    await apiRequest('/api/x', { method: 'POST', body: { question: 'Why?' } })
    await apiRequest('/api/x', { method: 'POST', body: form })

    expect(calls[0].headers['Content-Type']).toBe('application/json')
    expect(calls[0].init.body).toBe('{"question":"Why?"}')
    expect(calls[1].headers['Content-Type']).toBeUndefined()
    expect(calls[1].init.body).toBe(form)
  })
})

describe('419: stale CSRF token', () => {
  it('fetches a new CSRF cookie and retries once with the new token', async () => {
    setCookie('XSRF-TOKEN', 'stale')
    let attempts = 0
    const { calls } = fakeServer({
      'POST /api/questions': () => (++attempts === 1 ? json(419, { message: 'CSRF token mismatch.' }) : json(202, { data: { id: 7 } })),
    })

    await expect(apiRequest('/api/questions', { method: 'POST', body: { question: 'Q' } })).resolves.toEqual({ data: { id: 7 } })

    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /api/questions', 'GET /sanctum/csrf-cookie', 'POST /api/questions'])
    expect(calls[0].headers['X-XSRF-TOKEN']).toBe('stale')
    expect(calls[2].headers['X-XSRF-TOKEN']).toBe('token-1=')
    expect(calls[2].init.body).toBe('{"question":"Q"}')
  })

  it('reports a second 419 instead of retrying forever', async () => {
    setCookie('XSRF-TOKEN', 'stale')
    const { calls } = fakeServer({ 'POST /api/questions': () => json(419, { message: 'CSRF token mismatch.' }) })

    const error = await apiRequest('/api/questions', { method: 'POST', body: {} }).catch((e) => e)

    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(419)
    expect(calls.filter((c) => c.path === '/api/questions')).toHaveLength(2)
  })

  it('does not retry GET requests on 419', async () => {
    const { calls } = fakeServer({ 'GET /api/user': () => json(419, {}) })

    const error = await apiRequest('/api/user').catch((e) => e)

    expect(error.status).toBe(419)
    expect(error.message).toBe('Your session expired. Please try again.')
    expect(calls).toHaveLength(1)
  })

  it('retries uploads with the same FormData', async () => {
    setCookie('XSRF-TOKEN', 'stale')
    const bodies = []
    fakeServer({
      'POST /api/documents': (call) => {
        bodies.push(call.init.body)
        return bodies.length === 1 ? json(419, {}) : json(201, { data: { id: 1 } })
      },
    })
    const form = new FormData()
    form.append('file', new Blob(['%PDF-1.4']), 'a.pdf')

    await apiRequest('/api/documents', { method: 'POST', body: form })

    expect(bodies).toEqual([form, form])
  })
})

describe('401: not logged in', () => {
  it('tells the registered handler and throws', async () => {
    const handler = vi.fn()
    onUnauthorized(handler)
    fakeServer({ 'GET /api/documents': () => json(401, { message: 'Unauthenticated.' }) })

    const error = await apiRequest('/api/documents').catch((e) => e)

    expect(error.status).toBe(401)
    expect(error.message).toBe('Unauthenticated.')
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('can be told not to notify (e.g. the startup "who am I" check)', async () => {
    const handler = vi.fn()
    onUnauthorized(handler)
    fakeServer({ 'GET /api/user': () => json(401, { message: 'Unauthenticated.' }) })

    await apiRequest('/api/user', { notifyUnauthorized: false }).catch(() => {})

    expect(handler).not.toHaveBeenCalled()
  })
})

describe('error parsing', () => {
  it('keeps Laravel validation errors per field', async () => {
    setCookie('XSRF-TOKEN', 't')
    fakeServer({
      'POST /api/auth/register': () => json(422, {
        message: 'The email has already been taken. (and 1 more error)',
        errors: { email: ['The email has already been taken.'], password: ['The password field must be at least 8 characters.'] },
      }),
    })

    const error = await apiRequest('/api/auth/register', { method: 'POST', body: {} }).catch((e) => e)

    expect(error.status).toBe(422)
    expect(error.fieldError('email')).toBe('The email has already been taken.')
    expect(error.fieldError('password')).toBe('The password field must be at least 8 characters.')
    expect(error.fieldError('name')).toBeUndefined()
  })

  it('keeps extra fields of the body (e.g. a duplicate upload)', () => {
    const error = toApiError(409, { message: 'You have already uploaded this file.', existing_document_id: 12 })

    expect(error.message).toBe('You have already uploaded this file.')
    expect(error.data.existing_document_id).toBe(12)
  })

  it('uses a readable message when the body has none or is not JSON', async () => {
    fakeServer({
      'GET /api/a': () => new Response('<html>Server Error</html>', { status: 500, headers: { 'Content-Type': 'text/html' } }),
      'GET /api/b': () => json(429, { message: '' }),
      'GET /api/c': () => new Response('{broken', { status: 503, headers: { 'Content-Type': 'application/json' } }),
      'GET /api/d': () => json(404, { message: 'Not found.' }),
    })

    expect((await apiRequest('/api/a').catch((e) => e)).message).toBe('The server had a problem. Please try again.')
    expect((await apiRequest('/api/b').catch((e) => e)).message).toBe('Too many requests. Please wait a moment and try again.')
    expect((await apiRequest('/api/c').catch((e) => e)).status).toBe(503)
    expect((await apiRequest('/api/d').catch((e) => e)).message).toBe('Not found.')
  })

  it('reports an unreachable server as status 0', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))

    const error = await apiRequest('/api/user').catch((e) => e)

    expect(error).toBeInstanceOf(ApiError)
    expect(error.status).toBe(0)
    expect(error.message).toBe('Cannot reach the UniNest server. Is it running?')
  })

  it('lets an aborted request through unchanged', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('aborted', 'AbortError') }))

    const error = await apiRequest('/api/user').catch((e) => e)

    expect(error.name).toBe('AbortError')
  })

  it('normalises single-string errors to lists', () => {
    expect(toApiError(422, { errors: { email: 'Bad.' } }).fieldError('email')).toBe('Bad.')
  })
})

describe('readCookie', () => {
  it('finds a cookie among others and decodes it', () => {
    setCookie('other', 'x')
    setCookie('XSRF-TOKEN', encodeURIComponent('a=b+c'))

    expect(readCookie('XSRF-TOKEN')).toBe('a=b+c')
    expect(readCookie('missing')).toBeNull()
  })
})

describe('test safety net', () => {
  it('the fake server stops a request loop instead of letting a test hang', async () => {
    fakeServer({ 'GET /api/x': () => json(200, {}) })

    const outcomes = []
    for (let i = 0; i < 30; i += 1) {
      outcomes.push(await apiRequest('/api/x').then(() => 'ok', (error) => `refused (${error.status})`))
    }

    expect(outcomes.slice(0, 25).every((o) => o === 'ok')).toBe(true)
    expect(outcomes.slice(25)).toEqual(Array(5).fill('refused (0)'))  // calls 26..30 refused
    const { takeLoopReport } = await import('../test/fakeServer.js')
    expect(takeLoopReport()).toMatch(/More than 25 requests in one test/)  // taken here so this test passes
  })
})
