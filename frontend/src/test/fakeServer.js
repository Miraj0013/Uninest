import { vi } from 'vitest'

/**
 * A fake Laravel for tests: replaces window.fetch with a function that answers from
 * `routes` ({ 'POST /api/auth/login': (request) => response }) and records every call.
 * GET /sanctum/csrf-cookie sets a new XSRF-TOKEN cookie, like Laravel does.
 *
 * Request budget: a test that makes more than MAX_REQUESTS calls is stuck in a loop
 * (e.g. retrying 419 forever). The fake then refuses further calls, which ends the loop,
 * and src/test/setup.js fails that test with a clear message. A plain timeout can't catch
 * such a loop: instantly-resolving fake requests never give the timer a chance to fire.
 */
export const MAX_REQUESTS = 25

let loopReport = null

/** Record a request loop (also used by fakeXhr.js); the first report wins. */
export function reportLoop(message) {
  loopReport ??= message
}

/** Returns (and clears) the request-loop report of the current test, if any. */
export function takeLoopReport() {
  const report = loopReport
  loopReport = null
  return report
}
export function json(status, body, headers = {}) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

export function setCookie(name, value) {
  document.cookie = `${name}=${value}; path=/`
}

export function clearCookies() {
  for (const part of document.cookie.split('; ')) {
    const name = part.split('=')[0]
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`
  }
}

export function fakeServer(routes = {}) {
  let csrfCount = 0
  const calls = []
  const fetchMock = vi.fn(async (url, init = {}) => {
    const method = init.method || 'GET'
    const path = new URL(url).pathname
    const call = { method, path, url, init, headers: init.headers || {} }
    calls.push(call)
    if (calls.length > MAX_REQUESTS) {
      const recent = calls.slice(-4).map((c) => `${c.method} ${c.path}`).join(', ')
      loopReport ??= `More than ${MAX_REQUESTS} requests in one test: probably an endless retry loop (last: ${recent}).`
      throw new Error(loopReport)
    }
    if (path === '/sanctum/csrf-cookie' && !routes['GET /sanctum/csrf-cookie']) {
      csrfCount += 1
      setCookie('XSRF-TOKEN', encodeURIComponent(`token-${csrfCount}=`)) // Laravel's value is URL-encoded
      return new Response(null, { status: 204 })
    }
    const handler = routes[`${method} ${path}`]
    if (!handler) throw new Error(`Unexpected request: ${method} ${path}`)
    return handler(call)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}
