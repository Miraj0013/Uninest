import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiDownload, apiUpload, filenameFromContentDisposition, onUnauthorized, UPLOAD_FAILED_MESSAGE } from './client.js'
import { clearCookies, fakeServer, json, setCookie } from '../test/fakeServer.js'
import { fakeXhr } from '../test/fakeXhr.js'

beforeEach(() => clearCookies())
afterEach(() => {
  onUnauthorized(null)
  vi.unstubAllGlobals()
})

const pdfForm = () => {
  const form = new FormData()
  form.append('file', new Blob(['%PDF-1.4'], { type: 'application/pdf' }), 'notes.pdf')
  return form
}

describe('apiUpload (XMLHttpRequest)', () => {
  it('posts the FormData with cookies, JSON accept and the CSRF header, reporting progress', async () => {
    setCookie('XSRF-TOKEN', encodeURIComponent('tok=='))
    const { requests } = fakeXhr(() => ({ status: 201, body: { data: { id: 9 } }, progress: [0.25, 1] }))
    const form = pdfForm()
    const progress = []

    await expect(apiUpload('/api/documents', form, { onProgress: (f) => progress.push(f) })).resolves.toEqual({ data: { id: 9 } })

    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ method: 'POST', url: 'http://localhost:8000/api/documents', withCredentials: true, body: form })
    expect(requests[0].headers).toEqual({ Accept: 'application/json', 'X-XSRF-TOKEN': 'tok==' })
    expect(progress).toEqual([0.25, 1])
  })

  it('fetches the CSRF cookie first when it is missing', async () => {
    const { calls } = fakeServer({})
    const { requests } = fakeXhr(() => ({ status: 201, body: { data: {} } }))

    await apiUpload('/api/documents', pdfForm())

    expect(calls.map((c) => c.path)).toEqual(['/sanctum/csrf-cookie'])
    expect(requests[0].headers['X-XSRF-TOKEN']).toBe('token-1=')
  })

  it('retries once on 419 with a fresh token and the same FormData', async () => {
    setCookie('XSRF-TOKEN', 'stale')
    fakeServer({})
    let attempt = 0
    const { requests } = fakeXhr(() => (++attempt === 1 ? { status: 419, body: { message: 'CSRF token mismatch.' } } : { status: 201, body: { data: { id: 1 } } }))
    const form = pdfForm()

    await apiUpload('/api/documents', form)

    expect(requests.map((r) => r.headers['X-XSRF-TOKEN'])).toEqual(['stale', 'token-1='])
    expect(requests[1].body).toBe(form)
  })

  it('reports a second 419 instead of looping', async () => {
    setCookie('XSRF-TOKEN', 'stale')
    fakeServer({})
    const { requests } = fakeXhr(() => ({ status: 419, body: {} }))

    await expect(apiUpload('/api/documents', pdfForm())).rejects.toMatchObject({ status: 419 })
    expect(requests).toHaveLength(2)
  })

  it('turns errors into ApiError (422 fields, 409 data) and reports 401', async () => {
    setCookie('XSRF-TOKEN', 't')
    const handler = vi.fn()
    onUnauthorized(handler)
    const answers = [
      { status: 422, body: { message: 'The file is not a valid PDF file.', errors: { file: ['The file is not a valid PDF file.'] } } },
      { status: 409, body: { message: 'You have already uploaded this file.', existing_document_id: 4 } },
      { status: 401, body: { message: 'Unauthenticated.' } },
    ]
    fakeXhr(() => answers.shift())

    const invalid = await apiUpload('/api/documents', pdfForm()).catch((e) => e)
    const duplicate = await apiUpload('/api/documents', pdfForm()).catch((e) => e)
    const unauthenticated = await apiUpload('/api/documents', pdfForm()).catch((e) => e)

    expect(invalid.fieldError('file')).toBe('The file is not a valid PDF file.')
    expect(duplicate.data.existing_document_id).toBe(4)
    expect(unauthenticated.status).toBe(401)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('explains a connection that broke off (e.g. a file over PHP\'s limit)', async () => {
    setCookie('XSRF-TOKEN', 't')
    fakeXhr(() => ({ networkError: true }))

    const error = await apiUpload('/api/documents', pdfForm()).catch((e) => e)

    expect(error.status).toBe(0)
    expect(error.message).toBe(UPLOAD_FAILED_MESSAGE)
  })

  it('cancels through an AbortSignal', async () => {
    setCookie('XSRF-TOKEN', 't')
    const { requests } = fakeXhr(() => ({ hang: true }))
    const controller = new AbortController()

    const pending = apiUpload('/api/documents', pdfForm(), { signal: controller.signal }).catch((e) => e)
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    controller.abort()

    expect((await pending).name).toBe('AbortError')
    expect(requests[0].xhr.aborted).toBe(true)
  })
})

describe('apiDownload', () => {
  it('returns the PDF as a Blob with the file name from Content-Disposition, sending cookies', async () => {
    const { calls } = fakeServer({
      'GET /api/documents/3/file': () => new Response('%PDF-1.4 data', { // a string: Node's Response can't read jsdom Blobs
        status: 200,
        headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': "attachment; filename=\"Gr__e.pdf\"; filename*=utf-8''Gr%C3%B6%C3%9Fe%20%C3%9Cbung.pdf" },
      }),
    })

    const { blob, filename } = await apiDownload('/api/documents/3/file')

    expect(filename).toBe('Größe Übung.pdf')
    expect(await blob.text()).toBe('%PDF-1.4 data')
    expect(calls[0].init.credentials).toBe('include')
    expect(calls[0].headers['X-XSRF-TOKEN']).toBeUndefined()
  })

  it('returns a JSON error (e.g. the file is missing) as ApiError instead of a file', async () => {
    fakeServer({ 'GET /api/documents/3/file': () => json(404, { message: 'The file for this document is missing.' }) })

    const error = await apiDownload('/api/documents/3/file').catch((e) => e)

    expect(error.status).toBe(404)
    expect(error.message).toBe('The file for this document is missing.')
  })

  it('reports 401 to the auth handler', async () => {
    const handler = vi.fn()
    onUnauthorized(handler)
    fakeServer({ 'GET /api/documents/3/file': () => json(401, { message: 'Unauthenticated.' }) })

    await apiDownload('/api/documents/3/file').catch(() => {})

    expect(handler).toHaveBeenCalledTimes(1)
  })
})

describe('filenameFromContentDisposition', () => {
  it.each([
    ['attachment; filename=lecture.pdf', 'lecture.pdf'],
    ['attachment; filename="week 1.pdf"', 'week 1.pdf'],
    ['attachment; filename="say \\"hi\\".pdf"', 'say "hi".pdf'],
    ["attachment; filename=\"100_ _final_ notes.pdf\"; filename*=utf-8''100%25%20%22final%22%20notes.pdf", '100% "final" notes.pdf'],
    ["attachment; filename*=UTF-8''%E0%A6%B0%E0%A6%B8%E0%A6%BE%E0%A6%AF%E0%A6%BC%E0%A6%A8.pdf", 'রসায়ন.pdf'],
    ["attachment; filename*=utf-8''..%2F..%2Fetc%2Fpasswd", 'passwd'],
    ["attachment; filename*=utf-8''%E0%A4%A; filename=fallback.pdf", 'fallback.pdf'],
    ['attachment', null],
    [null, null],
  ])('%s → %s', (header, expected) => {
    expect(filenameFromContentDisposition(header)).toBe(expected)
  })
})
