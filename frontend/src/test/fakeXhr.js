import { vi } from 'vitest'
import { MAX_REQUESTS, reportLoop } from './fakeServer.js'

/**
 * A fake XMLHttpRequest for upload tests (apiUpload). `respond(request)` decides the answer:
 * { status, body, progress: [0.5, 1], hang: true }. `hang` keeps the request open (to test Cancel).
 * Requests are recorded with method, url, headers, body and withCredentials.
 */
export function fakeXhr(respond) {
  const requests = []

  class FakeXMLHttpRequest {
    constructor() {
      this.upload = {}
      this.headers = {}
      this.status = 0
      this.responseText = ''
      this.responseHeaders = {}
      this.withCredentials = false
    }

    open(method, url) {
      this.method = method
      this.url = url
    }

    setRequestHeader(name, value) {
      this.headers[name] = value
    }

    getResponseHeader(name) {
      return this.responseHeaders[name.toLowerCase()] ?? null
    }

    abort() {
      this.aborted = true
      queueMicrotask(() => this.onabort?.())
    }

    send(body) {
      const request = { method: this.method, url: this.url, headers: this.headers, body, withCredentials: this.withCredentials, xhr: this }
      requests.push(request)
      if (requests.length > MAX_REQUESTS) {
        reportLoop(`More than ${MAX_REQUESTS} uploads in one test: probably an endless retry loop.`)
        queueMicrotask(() => this.onerror?.())
        return
      }
      const answer = respond(request)
      if (answer.hang) return
      queueMicrotask(() => {
        if (this.aborted) return
        for (const fraction of answer.progress ?? []) {
          this.upload.onprogress?.({ lengthComputable: true, loaded: fraction * 100, total: 100 })
        }
        if (answer.networkError) {
          this.onerror?.()
          return
        }
        this.status = answer.status
        this.responseText = answer.body === undefined ? '' : JSON.stringify(answer.body)
        this.responseHeaders = { 'content-type': 'application/json' }
        this.onload?.()
      })
    }
  }

  vi.stubGlobal('XMLHttpRequest', FakeXMLHttpRequest)
  return { requests }
}
