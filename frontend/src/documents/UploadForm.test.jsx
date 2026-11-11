import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import UploadForm from './UploadForm.jsx'
import { MAX_UPLOAD_BYTES } from './status.js'
import { clearCookies, fakeServer, json, setCookie } from '../test/fakeServer.js'
import { fakeXhr } from '../test/fakeXhr.js'
import { makeDocument } from '../test/documents.js'

beforeEach(() => {
  clearCookies()
  setCookie('XSRF-TOKEN', 't')
})
afterEach(() => vi.unstubAllGlobals())

const pdf = (name = 'notes.pdf', size = 1000, type = 'application/pdf') => new File([new Uint8Array(size)], name, { type })

function fillAndSubmit({ file = pdf(), title } = {}) {
  fireEvent.change(screen.getByLabelText('PDF file (max 20 MB)'), { target: { files: file ? [file] : [] } })
  if (title !== undefined) fireEvent.change(screen.getByLabelText('Title (optional)'), { target: { value: title } })
  fireEvent.click(screen.getByRole('button', { name: 'Upload' }))
}

describe('UploadForm', () => {
  it('uploads file and title, shows progress, then processing, and reports the new document', async () => {
    const created = makeDocument({ id: 31, status: 'queued', title: 'Biology' })
    let finish
    const { requests } = fakeXhr((request) => {
      finish = () => request.xhr.onload?.()
      request.xhr.status = 201
      request.xhr.responseText = JSON.stringify({ data: created })
      request.xhr.responseHeaders = { 'content-type': 'application/json' }
      queueMicrotask(() => {
        request.xhr.upload.onprogress({ lengthComputable: true, loaded: 40, total: 100 })
      })
      return { hang: true }
    })
    const onUploaded = vi.fn()
    render(<UploadForm onUploaded={onUploaded} />)

    fillAndSubmit({ title: '  Biology ' })
    expect(await screen.findByText(/Uploading… 40%/)).toBeTruthy()

    act(() => requests[0].xhr.upload.onprogress({ lengthComputable: true, loaded: 100, total: 100 }))
    expect(screen.getByText('Processing…')).toBeTruthy()
    await act(async () => finish())

    expect(onUploaded).toHaveBeenCalledWith(created)
    const body = requests[0].body
    expect(body.get('file').name).toBe('notes.pdf')
    expect(body.get('title')).toBe('Biology')
    expect(requests[0].headers['X-XSRF-TOKEN']).toBe('t')
    expect(screen.queryByText('Processing…')).toBeNull()
    expect(screen.getByLabelText('Title (optional)').value).toBe('') // form reset
  })

  it('leaves out an empty title', async () => {
    const { requests } = fakeXhr(() => ({ status: 201, body: { data: makeDocument() } }))
    render(<UploadForm />)

    fillAndSubmit({ title: '   ' })
    await vi.waitFor(() => expect(requests).toHaveLength(1))

    expect(requests[0].body.has('title')).toBe(false)
  })

  it('stops obvious mistakes before sending anything', async () => {
    const { requests } = fakeXhr(() => ({ status: 201, body: { data: {} } }))
    render(<UploadForm />)

    fillAndSubmit({ file: null })
    expect(screen.getByText('Choose a PDF file.')).toBeTruthy()
    fillAndSubmit({ file: pdf('slides.pptx', 100, 'application/vnd.ms-powerpoint') })
    expect(screen.getByText('Only PDF files can be uploaded.')).toBeTruthy()
    fillAndSubmit({ file: pdf('big.pdf', MAX_UPLOAD_BYTES + 1) })
    expect(screen.getByText(/the limit is 20 MB/)).toBeTruthy()
    fillAndSubmit({ file: pdf('empty.pdf', 0) })
    expect(screen.getByText('The file is empty.')).toBeTruthy()
    fillAndSubmit({ title: 'x'.repeat(256) })
    expect(screen.getByText(/at most 255 characters/)).toBeTruthy()

    expect(requests).toHaveLength(0)
  })

  it('sends a ".pdf" whose content is not a PDF and shows Laravel\'s verdict under the file field', async () => {
    fakeXhr(() => ({ status: 422, body: { message: 'The file is not a valid PDF file.', errors: { file: ['The file is not a valid PDF file.'] } } }))
    render(<UploadForm />)

    fillAndSubmit({ file: pdf('renamed-photo.pdf', 500, 'text/plain') })

    expect(await screen.findByText('The file is not a valid PDF file.')).toBeTruthy()
    expect(screen.getByLabelText('PDF file (max 20 MB)').getAttribute('aria-invalid')).toBe('true')
  })

  it('sends a ".pdf" the browser gave no type to', async () => {
    const { requests } = fakeXhr(() => ({ status: 201, body: { data: makeDocument() } }))
    render(<UploadForm />)

    fillAndSubmit({ file: pdf('notes.pdf', 100, '') })

    await vi.waitFor(() => expect(requests).toHaveLength(1))
  })

  it('shows Laravel\'s title error under the title field', async () => {
    fakeXhr(() => ({ status: 422, body: { message: 'Bad title.', errors: { title: ['The title field must be a string.'] } } }))
    render(<UploadForm />)

    fillAndSubmit({ title: 'Week 1' })

    expect(await screen.findByText('The title field must be a string.')).toBeTruthy()
    expect(screen.getByLabelText('Title (optional)').getAttribute('aria-invalid')).toBe('true')
  })

  it('explains a duplicate with the existing document\'s name and state', async () => {
    fakeServer({ 'GET /api/documents/12': () => json(200, { data: makeDocument({ id: 12, title: 'Biology week 1', status: 'ready' }) }) })
    fakeXhr(() => ({ status: 409, body: { message: 'You have already uploaded this file.', existing_document_id: 12 } }))
    const onUploaded = vi.fn()
    render(<UploadForm onUploaded={onUploaded} />)

    fillAndSubmit()

    const notice = await screen.findByText(/You have already uploaded this file\./)
    expect(notice.textContent).toBe('You have already uploaded this file. It is “Biology week 1” (ready).')
    expect(onUploaded).not.toHaveBeenCalled()
  })

  it('still explains a duplicate when the existing document can\'t be loaded', async () => {
    fakeServer({ 'GET /api/documents/12': () => json(404, { message: 'Not found.' }) })
    fakeXhr(() => ({ status: 409, body: { message: 'You have already uploaded this file.', existing_document_id: 12 } }))
    render(<UploadForm />)

    fillAndSubmit()

    expect((await screen.findByRole('alert')).textContent).toBe('You have already uploaded this file.')
  })

  it.each([
    [{ status: 413, body: { message: 'The POST data is too large.' } }, 'File too large (max 20 MB).'],
    [{ status: 422, body: { message: 'The file failed to upload.', errors: { file: ['The file failed to upload.'] } } }, 'The file failed to upload.'],
    [{ networkError: true }, 'Upload failed: the file may be too large, or the server is unreachable.'],
    [{ status: 500, body: { message: 'The document could not be saved. Please try again.' } }, 'The document could not be saved. Please try again.'],
    [{ status: 503, body: { message: 'Service Unavailable' } }, 'Service Unavailable'],
  ])('shows %o as "%s"', async (answer, message) => {
    fakeXhr(() => answer)
    render(<UploadForm />)

    fillAndSubmit()

    expect(await screen.findByText(message)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Upload' }).disabled).toBe(false)
  })

  it('can cancel an upload', async () => {
    const { requests } = fakeXhr(() => ({ hang: true }))
    render(<UploadForm />)
    fillAndSubmit()
    await vi.waitFor(() => expect(requests).toHaveLength(1))

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(await screen.findByText('Upload cancelled.')).toBeTruthy()
    expect(requests[0].xhr.aborted).toBe(true)
  })
})
