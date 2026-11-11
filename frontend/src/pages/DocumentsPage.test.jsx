import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOCUMENTS_POLL_MS, nextDocumentsDelay } from './DocumentsPage.jsx'
import { useSelection } from '../selection/SelectionContext.jsx'
import { clearCookies, fakeServer, json, setCookie } from '../test/fakeServer.js'
import { catalogRoutes, documentsPage, makeDocument } from '../test/documents.js'
import { renderApp } from '../test/renderApp.jsx'

const user = { id: 1, name: 'Ada', email: 'ada@example.test' }
const healthy = () => json(200, { status: 'ok', service: 'uninest-backend', database: 'ok', ai_service: 'ok' })
const pageOf = (call) => Number(new URL(call.url).searchParams.get('page'))

beforeEach(() => {
  clearCookies()
  setCookie('XSRF-TOKEN', 't')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Shows the selection and can select a document, like 9c's checkboxes will. */
function SelectionProbe({ document }) {
  const { count, toggle, isSelected } = useSelection()
  return (
    <div>
      <span>selected: {count}{isSelected(document.id) ? ` (incl. ${document.id})` : ''}</span>
      <button type="button" onClick={() => toggle(document)}>probe-select</button>
    </div>
  )
}

function serve(routes) {
  return fakeServer({ 'GET /api/user': () => json(200, user), 'GET /api/health': healthy, ...catalogRoutes, ...routes })
}

const row = (name) => screen.getByText(name).closest('li')

describe('listing and pagination', () => {
  it('lists documents with their status and details', async () => {
    serve({
      'GET /api/documents': () => documentsPage([
        makeDocument({ id: 1, title: 'Biology week 1', original_name: 'bio.pdf', page_count: 12, pages_without_text: [3] }),
        makeDocument({ id: 2, original_name: 'chem.pdf', status: 'indexing' }),
        makeDocument({ id: 3, original_name: 'scan.pdf', status: 'failed', index_error_message: 'The PDF has no extractable text (it may be scanned).' }),
      ]),
    })

    renderApp('/')

    expect(await screen.findByText('Biology week 1')).toBeTruthy()
    expect(within(row('Biology week 1')).getByText('Ready')).toBeTruthy()
    expect(within(row('Biology week 1')).getByText(/12 pages · no text on page 3/)).toBeTruthy()
    expect(within(row('Biology week 1')).getByText(/bio\.pdf/)).toBeTruthy()
    expect(within(row('chem.pdf')).getByText('Indexing…')).toBeTruthy()
    expect(within(row('scan.pdf')).getByText('The PDF has no extractable text (it may be scanned).')).toBeTruthy()
    expect(screen.queryByRole('navigation', { name: 'Document pages' })).toBeNull() // one page only
  })

  it('says when there are no documents yet', async () => {
    serve({ 'GET /api/documents': () => documentsPage([], { total: 0 }) })

    renderApp('/')

    expect(await screen.findByText("You haven't uploaded anything yet. Upload a PDF to share it or keep it for yourself.")).toBeTruthy()
  })

  it('loads the page from the URL and moves with Previous / Next', async () => {
    const { calls } = serve({
      'GET /api/documents': (call) => {
        const page = pageOf(call)
        return documentsPage([makeDocument({ id: page, original_name: `page-${page}.pdf` })], { page, lastPage: 3, total: 41 })
      },
    })

    renderApp('/?page=2')

    expect(await screen.findByText('page-2.pdf')).toBeTruthy()
    expect(screen.getByText('Page 2 of 3')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByText('page-3.pdf')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Next' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    expect(await screen.findByText('page-2.pdf')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    expect(await screen.findByText('page-1.pdf')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Previous' }).disabled).toBe(true)
    expect(calls.filter((c) => c.path === '/api/documents').map(pageOf)).toEqual([2, 3, 2, 1])
  })

  it('jumps to the last page when the requested page no longer exists', async () => {
    serve({
      'GET /api/documents': (call) => (pageOf(call) === 5
        ? documentsPage([], { page: 5, lastPage: 2, total: 21 })
        : documentsPage([makeDocument({ original_name: 'last.pdf' })], { page: 2, lastPage: 2, total: 21 })),
    })

    renderApp('/?page=5')

    expect(await screen.findByText('last.pdf')).toBeTruthy()
    expect(screen.getByText('Page 2 of 2')).toBeTruthy()
  })

  it('shows a loading error and keeps trying', async () => {
    let attempt = 0
    serve({ 'GET /api/documents': () => (++attempt === 1 ? json(503, { message: 'Service Unavailable' }) : documentsPage([makeDocument({ original_name: 'back.pdf' })])) })
    vi.useFakeTimers()

    renderApp('/')
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByText('Could not load materials: Service Unavailable')).toBeTruthy()

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(screen.getByText('back.pdf')).toBeTruthy()
  })
})

describe('polling', () => {
  it('nextDocumentsDelay polls only while something is pending, retries errors, stops on 401', () => {
    const page = (docs) => ({ data: { data: docs } })
    expect(nextDocumentsDelay(page([makeDocument({ status: 'queued' })]))).toBe(DOCUMENTS_POLL_MS)
    expect(nextDocumentsDelay(page([makeDocument({ status: 'ready', reindex_state: 'indexing' })]))).toBe(DOCUMENTS_POLL_MS)
    expect(nextDocumentsDelay(page([makeDocument({ status: 'ready' }), makeDocument({ status: 'failed' })]))).toBeNull()
    expect(nextDocumentsDelay({ error: { status: 0 } })).toBe(10_000)
    expect(nextDocumentsDelay({ error: { status: 401 } })).toBeNull()
  })

  it('refreshes every 3 s while a document is indexing, then goes idle', async () => {
    const states = ['queued', 'indexing', 'ready']
    let calls = 0
    serve({ 'GET /api/documents': () => documentsPage([makeDocument({ original_name: 'bio.pdf', status: states[Math.min(calls++, 2)] })]) })
    vi.useFakeTimers()

    renderApp('/')
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByText('Waiting to be indexed')).toBeTruthy()

    await act(async () => { await vi.advanceTimersByTimeAsync(DOCUMENTS_POLL_MS) })
    expect(screen.getByText('Indexing…')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(DOCUMENTS_POLL_MS) })
    expect(screen.getByText('Ready')).toBeTruthy()

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(calls).toBe(3) // idle once nothing is pending
  })
})

describe('re-indexing', () => {
  it('offers "Retry indexing" for a failed document and refreshes after 202', async () => {
    let failed = true
    const { calls } = serve({
      'GET /api/documents': () => documentsPage([makeDocument({ id: 4, original_name: 'scan.pdf', ...(failed ? { status: 'failed', index_error_message: 'Timeout.' } : { status: 'queued' }) })]),
      'POST /api/documents/4/reindex': () => { failed = false; return json(202, { data: makeDocument({ id: 4, status: 'queued' }) }) },
    })
    renderApp('/')
    await screen.findByText('scan.pdf')

    fireEvent.click(within(row('scan.pdf')).getByRole('button', { name: 'Retry indexing' }))

    expect(await screen.findByText('Waiting to be indexed')).toBeTruthy()
    expect(calls.find((c) => c.path === '/api/documents/4/reindex').headers['X-XSRF-TOKEN']).toBe('t')
    expect(within(row('scan.pdf')).queryByRole('button', { name: 'Retry indexing' })).toBeNull()
  })

  it('offers "Start indexing" for an uploaded document', async () => {
    serve({ 'GET /api/documents': () => documentsPage([makeDocument({ original_name: 'new.pdf', status: 'uploaded' })]) })

    renderApp('/')
    await screen.findByText('new.pdf')

    expect(within(row('new.pdf')).getByRole('button', { name: 'Start indexing' })).toBeTruthy()
  })

  it('offers a retry for a ready document whose last re-index failed, and it stays usable', async () => {
    let retried = false
    serve({
      'GET /api/documents': () => documentsPage([makeDocument({
        id: 6, original_name: 'bio.pdf', status: 'ready',
        ...(retried ? { reindex_state: 'queued', index_error_message: 'The AI service is not reachable right now.' } : { index_error_message: 'The AI service is not reachable right now.' }),
      })]),
      'POST /api/documents/6/reindex': () => { retried = true; return json(202, { data: makeDocument({ id: 6, reindex_state: 'queued' }) }) },
    })
    renderApp('/')
    await screen.findByText('bio.pdf')
    expect(within(row('bio.pdf')).getByText(/Last re-index failed: The AI service is not reachable right now\. Questions use the previous version\./)).toBeTruthy()

    fireEvent.click(within(row('bio.pdf')).getByRole('button', { name: 'Retry indexing' }))

    expect(await screen.findByText('Ready · re-indexing…')).toBeTruthy()
    expect(within(row('bio.pdf')).getByText('Questions use the previous version until it finishes.')).toBeTruthy()
    expect(within(row('bio.pdf')).queryByRole('button', { name: 'Retry indexing' })).toBeNull()
  })

  it('does not offer a retry for a healthy ready document', async () => {
    serve({ 'GET /api/documents': () => documentsPage([makeDocument({ original_name: 'ok.pdf' })]) })

    renderApp('/')
    await screen.findByText('ok.pdf')

    expect(within(row('ok.pdf')).queryByRole('button', { name: /indexing/ })).toBeNull()
  })

  it.each([
    [409, 'Indexing is already in progress.'],
    [503, 'Indexing could not be started. Please try again.'],
  ])('shows the %i message', async (status, message) => {
    serve({
      'GET /api/documents': () => documentsPage([makeDocument({ id: 4, original_name: 'scan.pdf', status: 'failed', index_error_message: 'x' })]),
      'POST /api/documents/4/reindex': () => json(status, { message }),
    })
    renderApp('/')
    await screen.findByText('scan.pdf')

    fireEvent.click(within(row('scan.pdf')).getByRole('button', { name: 'Retry indexing' }))

    expect(await screen.findByText(message)).toBeTruthy()
  })
})

describe('downloading', () => {
  it('saves the PDF under the name from Content-Disposition', async () => {
    serve({
      'GET /api/documents': () => documentsPage([makeDocument({ id: 8, title: 'Notes', original_name: 'notes.pdf' })]),
      'GET /api/documents/8/file': () => new Response('%PDF-1.4', {
        status: 200,
        headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': "attachment; filename=\"_bung.pdf\"; filename*=utf-8''%C3%9Cbung%201.pdf" },
      }),
    })
    const createObjectURL = vi.fn(() => 'blob:fake')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }))
    const clicked = []
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
      clicked.push({ href: this.getAttribute('href'), download: this.download })
    })
    renderApp('/')
    await screen.findByText('Notes')

    fireEvent.click(within(row('Notes')).getByRole('button', { name: 'Download' }))

    await vi.waitFor(() => expect(clicked).toEqual([{ href: 'blob:fake', download: 'Übung 1.pdf' }]))
    await vi.waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake'))
    click.mockRestore()
  })

  it('shows a missing file as a message, keeps the document selected and stays on the page', async () => {
    const notes = makeDocument({ id: 8, original_name: 'notes.pdf' })
    serve({
      'GET /api/documents': () => documentsPage([notes]),
      'GET /api/documents/8/file': () => json(404, { message: 'The file for this document is missing.' }),
    })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    renderApp('/', <SelectionProbe document={notes} />)
    await screen.findByText('notes.pdf')
    fireEvent.click(screen.getByRole('button', { name: 'probe-select' }))

    fireEvent.click(within(row('notes.pdf')).getByRole('button', { name: 'Download' }))

    expect(await within(row('notes.pdf')).findByText('The file for this document is missing.')).toBeTruthy()
    expect(screen.getByText('selected: 1 (incl. 8)')).toBeTruthy() // the document itself still exists
    expect(click).not.toHaveBeenCalled()
    click.mockRestore()
  })
})

describe('deleting', () => {
  const doc = makeDocument({ id: 9, title: 'Biology week 1', original_name: 'bio.pdf' })

  it('asks first, with an accurate description of what happens to question history', async () => {
    serve({ 'GET /api/documents': () => documentsPage([doc]) })
    renderApp('/')
    await screen.findByText('Biology week 1')

    fireEvent.click(within(row('Biology week 1')).getByRole('button', { name: 'Delete' }))

    const dialog = screen.getByRole('alertdialog', { name: 'Delete Biology week 1?' })
    expect(dialog.textContent).toContain('Delete “Biology week 1”? The PDF and its search index will be deleted. This can’t be undone.')
    expect(dialog.textContent).toContain(
      'Questions you already asked about it stay in your history: their answers are kept as written and may still '
      + 'quote this document, but its passages, page references and citation details are removed. Questions about it '
      + 'that are still waiting for an answer will fail.',
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('moves focus into the confirmation and back to Delete when it closes', async () => {
    serve({ 'GET /api/documents': () => documentsPage([doc]) })
    renderApp('/')
    await screen.findByText('Biology week 1')

    fireEvent.click(within(row('Biology week 1')).getByRole('button', { name: 'Delete' }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(document.activeElement).toBe(within(row('Biology week 1')).getByRole('button', { name: 'Delete' }))
  })

  it('deletes after confirming, refreshes the list and removes it from the selection', async () => {
    let deleted = false
    const { calls } = serve({
      'GET /api/documents': () => documentsPage(deleted ? [] : [doc], { total: deleted ? 0 : 1 }),
      'DELETE /api/documents/9': () => { deleted = true; return new Response(null, { status: 204 }) },
    })
    renderApp('/', <SelectionProbe document={doc} />)
    await screen.findByText('Biology week 1')
    fireEvent.click(screen.getByRole('button', { name: 'probe-select' }))
    expect(screen.getByText('selected: 1 (incl. 9)')).toBeTruthy()

    fireEvent.click(within(row('Biology week 1')).getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }))

    expect(await screen.findByText("You haven't uploaded anything yet. Upload a PDF to share it or keep it for yourself.")).toBeTruthy()
    expect(screen.getByText('selected: 0')).toBeTruthy()
    expect(calls.find((c) => c.method === 'DELETE').headers['X-XSRF-TOKEN']).toBe('t')
  })

  it('goes back a page when the last document of the last page is deleted', async () => {
    let deleted = false
    serve({
      'GET /api/documents': (call) => {
        const page = pageOf(call)
        if (page === 2) return deleted ? documentsPage([], { page: 2, lastPage: 1, total: 20 }) : documentsPage([doc], { page: 2, lastPage: 2, total: 21 })
        return documentsPage([makeDocument({ id: 1, original_name: 'first-page.pdf' })], { page: 1, lastPage: 1, total: 20 })
      },
      'DELETE /api/documents/9': () => { deleted = true; return new Response(null, { status: 204 }) },
    })
    renderApp('/?page=2')
    await screen.findByText('Biology week 1')

    fireEvent.click(within(row('Biology week 1')).getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }))

    expect(await screen.findByText('first-page.pdf')).toBeTruthy()
  })

  it('treats a 404 as already deleted (and unselects it)', async () => {
    let gone = false
    serve({
      'GET /api/documents': () => documentsPage(gone ? [] : [doc], { total: gone ? 0 : 1 }),
      'DELETE /api/documents/9': () => { gone = true; return json(404, { message: 'Not found.' }) },
    })
    renderApp('/', <SelectionProbe document={doc} />)
    await screen.findByText('Biology week 1')
    fireEvent.click(screen.getByRole('button', { name: 'probe-select' }))

    fireEvent.click(within(row('Biology week 1')).getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }))

    expect(await screen.findByText("You haven't uploaded anything yet. Upload a PDF to share it or keep it for yourself.")).toBeTruthy()
    expect(screen.getByText('selected: 0')).toBeTruthy()
  })

  it('shows a failed delete and keeps the document', async () => {
    serve({
      'GET /api/documents': () => documentsPage([doc]),
      'DELETE /api/documents/9': () => json(500, { message: 'The document could not be deleted. Nothing was removed.' }),
    })
    renderApp('/')
    await screen.findByText('Biology week 1')

    fireEvent.click(within(row('Biology week 1')).getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }))

    expect(await screen.findByText('The document could not be deleted. Nothing was removed.')).toBeTruthy()
    expect(screen.getByText('Biology week 1')).toBeTruthy()
  })
})

describe('session and upload on the page', () => {
  it('a 401 during an action shows the login page', async () => {
    serve({
      'GET /api/documents': () => documentsPage([failedDocument()]),
      'POST /api/documents/4/reindex': () => json(401, { message: 'Unauthenticated.' }),
    })
    renderApp('/')
    await screen.findByText('scan.pdf')

    fireEvent.click(within(row('scan.pdf')).getByRole('button', { name: 'Retry indexing' }))

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeTruthy()
  })

  it('after an upload, shows page 1 with the new document highlighted', async () => {
    let uploaded = false
    serve({
      'GET /api/documents': (call) => (uploaded && pageOf(call) === 1
        ? documentsPage([makeDocument({ id: 50, original_name: 'new.pdf', status: 'queued' })], { page: 1, lastPage: 2, total: 21 })
        : documentsPage([makeDocument({ id: 2, original_name: 'old.pdf' })], { page: pageOf(call), lastPage: 2, total: 20 })),
    })
    const { fakeXhr } = await import('../test/fakeXhr.js')
    fakeXhr(() => { uploaded = true; return { status: 201, body: { data: makeDocument({ id: 50, original_name: 'new.pdf', status: 'queued' }) } } })
    renderApp('/?page=2')
    await screen.findByText('old.pdf')

    fireEvent.change(screen.getByLabelText('PDF file (max 20 MB)'), { target: { files: [new File(['%PDF'], 'new.pdf', { type: 'application/pdf' })] } })
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }))

    expect(await screen.findByText('new.pdf')).toBeTruthy()
    expect(row('new.pdf').className).toContain('highlight')
    expect(screen.getByText('Page 1 of 2')).toBeTruthy()
  })
})

function failedDocument() {
  return makeDocument({ id: 4, original_name: 'scan.pdf', status: 'failed', index_error_message: 'x' })
}
