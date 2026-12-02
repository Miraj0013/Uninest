import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notificationRoutes, page } from '../test/app.js'
import { catalogRoutes, documentsPage, makeDocument } from '../test/documents.js'
import { clearCookies, fakeServer, json, setCookie } from '../test/fakeServer.js'
import { renderApp } from '../test/renderApp.jsx'

// jsdom can't draw PDFs: a two-page fake stands in for PDF.js.
vi.mock('../reader/loadPdf.js', () => {
  const page = (n) => ({
    getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
    render: () => ({ promise: Promise.resolve(), cancel() {} }),
    streamTextContent: () => null,
    getTextContent: async () => ({ items: [{ str: `Text of page ${n}.` }, { str: 'Second line' }] }),
  })
  class TextLayer {
    render() { return Promise.resolve() }
    cancel() {}
  }
  return { openPdf: async () => ({ pdfjs: { TextLayer }, pdf: { numPages: 2, getPage: async (n) => page(n), destroy() {} } }) }
})

const user = { id: 1, name: 'Ada', email: 'ada@example.test' }
const healthy = () => json(200, { status: 'ok', service: 'uninest-backend', database: 'ok', ai_service: 'ok' })
const serve = (routes) => fakeServer({ 'GET /api/user': () => json(200, user), 'GET /api/health': healthy, ...catalogRoutes, ...notificationRoutes, ...routes })
const body = (call) => JSON.parse(call.init.body)

beforeEach(() => {
  clearCookies()
  setCookie('XSRF-TOKEN', 't')
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({})
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('library', () => {
  it('shows shared materials by course and type, each opening in the reader', async () => {
    const { calls } = serve({
      'GET /api/documents': () => documentsPage([makeDocument({ id: 4, title: 'Heaps', material_type: 'slides', is_owner: false, uploader: { name: 'Bob' } })]),
    })
    renderApp('/library')
    const card = (await screen.findByText('Heaps')).closest('tr')
    expect(within(card).getByRole('link', { name: 'Read Heaps' }).getAttribute('href')).toBe('/materials/4')
    expect(within(card).getByText('Bob')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /CSE 2101/ }))
    await screen.findByRole('heading', { name: 'Data Structures' })
    fireEvent.click(screen.getByRole('button', { name: 'Section 2' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Slides' }))
    await screen.findByRole('tab', { name: 'Slides', selected: true })

    const last = new URL(calls.filter((c) => c.path === '/api/documents').at(-1).url).searchParams
    expect([last.get('scope'), last.get('course_id'), last.get('section_id'), last.get('material_type')]).toEqual(['shared', '1', '12', 'slides'])
  })
})

describe('reader', () => {
  const doc = makeDocument({ id: 4, title: 'Heaps', is_owner: false, uploader: { name: 'Bob' } })
  const pdfFile = () => new Response('%PDF-1.4 fake', { status: 200, headers: { 'Content-Type': 'application/pdf' } })
  const queued = (id, question) => ({ id, status: 'queued', question, documents: [{ document_id: 4, title: 'Heaps', original_name: 'heaps.pdf', deleted: false }],
    answer: null, refused: false, refusal_reason: null, citations: [], invalid_citations: [], sources: [], sources_redacted: false,
    truncated: false, created_at: new Date().toISOString() })

  it('opens the PDF and asks about selected text, limited to this material', async () => {
    let asked = null
    const { calls } = serve({
      'GET /api/documents/4': () => json(200, { data: doc }),
      'GET /api/documents/4/file': pdfFile,
      'GET /api/questions': () => page(asked ? [asked] : []),
      'POST /api/questions': (call) => { asked = queued(50, body(call).question); return json(202, { data: asked }) },
      'GET /api/questions/50': () => json(200, { data: asked }),
    })
    renderApp('/materials/4')
    expect(await screen.findByRole('heading', { name: 'Heaps' })).toBeTruthy()
    const page2 = await vi.waitFor(() => {
      const element = document.querySelector('[data-page="2"]')
      if (!element) throw new Error('not drawn yet')
      return element
    })
    expect(screen.getByText('Page 1 of 2')).toBeTruthy()

    // Select text inside page 2.
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => '  A heap is a\ncomplete binary tree ', anchorNode: page2, removeAllRanges() {} })
    fireEvent.mouseUp(screen.getByLabelText('Document pages'))
    expect(await screen.findByText('Page 2:')).toBeTruthy()
    expect(screen.getByRole('toolbar', { name: 'Selected text' })).toBeTruthy() // the popover next to the selection
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Selected text' })).getByRole('button', { name: 'Explain' }))

    expect(await screen.findByRole('heading', { name: /Explain this passage/ })).toBeTruthy()
    const post = calls.find((c) => c.method === 'POST' && c.path === '/api/questions')
    expect(body(post)).toEqual({ document_ids: [4], question: 'Explain this passage from page 2: "A heap is a complete binary tree"' })
    expect(calls.some((c) => c.path === '/api/questions' && new URL(c.url).searchParams.get('document_id') === '4')).toBe(true)
  })

  it('"Notes on page N" quotes the start of that page so the search finds it', async () => {
    let asked = null
    const { calls } = serve({
      'GET /api/documents/4': () => json(200, { data: doc }),
      'GET /api/documents/4/file': pdfFile,
      'GET /api/questions': () => page([]),
      'POST /api/questions': (call) => { asked = queued(51, body(call).question); return json(202, { data: asked }) },
      'GET /api/questions/51': () => json(200, { data: asked }),
    })
    renderApp('/materials/4')
    await screen.findByText('Page 1 of 2')
    fireEvent.click(screen.getByRole('button', { name: '📝 Notes on page 1' }))
    await screen.findByRole('heading', { name: /Make short study notes/ })
    expect(body(calls.find((c) => c.method === 'POST')).question)
      .toBe('Make short study notes on the main points of page 1, which begins: "Text of page 1. Second line…"')
  })

  it('finds text on every page and jumps there; the page box moves too', async () => {
    serve({
      'GET /api/documents/4': () => json(200, { data: doc }),
      'GET /api/documents/4/file': pdfFile,
      'GET /api/questions': () => page([]),
    })
    const scrolled = []
    Element.prototype.scrollIntoView = function () { scrolled.push(this.dataset?.page) } // jsdom has no scrolling
    renderApp('/materials/4')
    await screen.findByText('Page 1 of 2')

    fireEvent.click(screen.getByRole('button', { name: 'Find' }))
    fireEvent.change(screen.getByLabelText('Find in this document'), { target: { value: 'page 2' } })
    fireEvent.submit(screen.getByLabelText('Find in this document').closest('form'))
    expect(await screen.findByText('1 match')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Page 2/ }))
    expect(await screen.findByText('Page 2 of 2')).toBeTruthy()
    expect(scrolled).toContain('2')

    fireEvent.change(screen.getByLabelText('Page number'), { target: { value: '1' } })
    fireEvent.submit(screen.getByLabelText('Page number').closest('form'))
    expect(await screen.findByText('Page 1 of 2')).toBeTruthy()
    delete Element.prototype.scrollIntoView
  })

  it('explains a material that is gone or private', async () => {
    serve({ 'GET /api/documents/9': () => json(404, { message: 'Not found.' }), 'GET /api/documents/9/file': () => json(404, { message: 'Not found.' }) })
    renderApp('/materials/9')
    expect(await screen.findByText(/This material is not available/)).toBeTruthy()
  })
})
