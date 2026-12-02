import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import UploadForm from './UploadForm.jsx'
import { MAX_UPLOAD_BYTES } from './status.js'
import { clearCookies, fakeServer, json, setCookie } from '../test/fakeServer.js'
import { fakeXhr } from '../test/fakeXhr.js'
import { CATALOG, makeDocument } from '../test/documents.js'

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

describe('UploadForm: course, section, topic, type and visibility (10c)', () => {
  const created = makeDocument({ id: 40, course: { id: 1, code: 'CSE 2101', title: 'Data Structures' } })

  it('sends an existing course with a typed section number and shows that section\'s teacher', async () => {
    const { requests } = fakeXhr(() => ({ status: 201, body: { data: created, meta: { duplicates_in_course: [] } } }))
    render(<UploadForm catalog={CATALOG} />)
    expect(screen.getByLabelText('Section number').disabled).toBe(true)
    expect(screen.getByText('Choose a course first')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Course'), { target: { value: '1' } })
    fireEvent.change(screen.getByLabelText('Section number'), { target: { value: '2' } })
    expect(screen.getByText('Saved as Section 2 · Md. Tanvir Hasan')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Lecture / topic'), { target: { value: 'Heaps' } })
    fireEvent.change(screen.getByLabelText('Material type'), { target: { value: 'handout' } })
    fillAndSubmit()
    await vi.waitFor(() => expect(requests).toHaveLength(1))

    const body = requests[0].body
    expect([...body.keys()].sort()).toEqual(['course_id', 'file', 'material_type', 'section_number', 'topic', 'visibility'])
    expect([body.get('course_id'), body.get('section_number'), body.get('topic'), body.get('material_type'), body.get('visibility')])
      .toEqual(['1', '2', 'Heaps', 'handout', 'shared'])
    expect(body.has('teacher_id')).toBe(false)  // Laravel takes it from the section
  })

  it('adds a course that is not listed: code + title, then selects it and reloads the catalog', async () => {
    const added = makeDocument({ id: 41, course: { id: 9, code: 'CSE 4101', title: 'Computer Networks' } })
    const { requests } = fakeXhr(() => ({ status: 201, body: { data: added, meta: { duplicates_in_course: [] } } }))
    const onCatalogChanged = vi.fn()
    render(<UploadForm catalog={CATALOG} onCatalogChanged={onCatalogChanged} />)

    fireEvent.change(screen.getByLabelText('Course'), { target: { value: 'new' } })
    fireEvent.change(screen.getByLabelText('Course code'), { target: { value: 'cse4101' } })
    fireEvent.change(screen.getByLabelText('Course title'), { target: { value: 'Computer Networks' } })
    fireEvent.change(screen.getByLabelText('Section number'), { target: { value: '3' } })
    fillAndSubmit()
    await vi.waitFor(() => expect(onCatalogChanged).toHaveBeenCalled())

    const body = requests[0].body
    expect([body.get('new_course_code'), body.get('new_course_title'), body.get('section_number')]).toEqual(['cse4101', 'Computer Networks', '3'])
    expect(body.has('course_id')).toBe(false)
    expect(screen.queryByLabelText('Course code')).toBeNull() // the new course is now chosen from the list
  })

  it('is shared by default and can be made private', async () => {
    const { requests } = fakeXhr(() => ({ status: 201, body: { data: created } }))
    render(<UploadForm catalog={CATALOG} />)
    expect(screen.getByLabelText(/Shared: every UniNest student/).checked).toBe(true)

    fireEvent.click(screen.getByLabelText('Private: only you'))
    fillAndSubmit()
    await vi.waitFor(() => expect(requests).toHaveLength(1))

    expect(requests[0].body.get('visibility')).toBe('private')
  })

  it('shows Laravel\'s errors for a typed course and section', async () => {
    fakeXhr(() => ({ status: 422, body: { message: 'Invalid.', errors: {
      new_course_code: ['The new course code field format is invalid.'],
      section_number: ['The section number field must be at least 1.'],
    } } }))
    render(<UploadForm catalog={CATALOG} />)
    fireEvent.change(screen.getByLabelText('Course'), { target: { value: 'new' } })
    fireEvent.change(screen.getByLabelText('Course code'), { target: { value: 'Networks!!' } })
    fireEvent.change(screen.getByLabelText('Course title'), { target: { value: 'X' } })

    fillAndSubmit()

    expect(await screen.findByText('The new course code field format is invalid.')).toBeTruthy()
    expect(screen.getByText('The section number field must be at least 1.')).toBeTruthy()
    expect(screen.getByLabelText('Course code').getAttribute('aria-invalid')).toBe('true')
  })

  it('warns about other students\' copies in the course without blocking the upload', async () => {
    fakeXhr(() => ({ status: 201, body: { data: created, meta: { duplicates_in_course: [3, 5] } } }))
    const onUploaded = vi.fn()
    render(<UploadForm catalog={CATALOG} onUploaded={onUploaded} />)

    fillAndSubmit()

    expect(await screen.findByText('Uploaded. Note: 2 other students have already shared this same file in CSE 2101.')).toBeTruthy()
    expect(onUploaded).toHaveBeenCalledWith(created)
  })

  it('shows Laravel\'s errors under the course, section, topic and type fields', async () => {
    fakeXhr(() => ({ status: 422, body: { message: 'Invalid.', errors: {
      course_id: ['The selected course id is invalid.'],
      teacher_id: ['This teacher does not teach the selected section.'],
      topic: ['The topic field must not be greater than 255 characters.'],
      material_type: ['The selected material type is invalid.'],
    } } }))
    render(<UploadForm catalog={CATALOG} />)

    fillAndSubmit()

    expect(await screen.findByText('The selected course id is invalid.')).toBeTruthy()
    expect(screen.getByText('This teacher does not teach the selected section.')).toBeTruthy()  // under the section number
    expect(screen.getByLabelText('Section number').getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByLabelText('Lecture / topic').getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByLabelText('Material type').getAttribute('aria-invalid')).toBe('true')
  })

  it('still uploads when the catalog could not be loaded', async () => {
    const { requests } = fakeXhr(() => ({ status: 201, body: { data: created } }))
    render(<UploadForm catalog={{ courses: [], teachers: [], loading: false, error: new Error('down') }} />)
    expect(screen.getByText(/Courses could not be loaded: down/)).toBeTruthy()

    fillAndSubmit()

    await vi.waitFor(() => expect(requests).toHaveLength(1))
  })
})
