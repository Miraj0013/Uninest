import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listDocuments } from '../api/documents.js'
import { clearCookies, fakeServer, json, setCookie } from '../test/fakeServer.js'
import { catalogRoutes, documentsPage, makeDocument } from '../test/documents.js'
import { renderApp } from '../test/renderApp.jsx'

const user = { id: 1, name: 'Ada', email: 'ada@example.test' }
const healthy = () => json(200, { status: 'ok', service: 'uninest-backend', database: 'ok', ai_service: 'ok' })
const query = (call) => Object.fromEntries(new URL(call.url).searchParams)

const course = { id: 1, code: 'CSE 2101', title: 'Data Structures' }
const bobsSlides = makeDocument({
  id: 7, title: 'BST slides', original_name: 'bst.pdf', course, section: { id: 11, name: 'A' },
  teacher: { id: 101, name: 'Dr. Farhana Rahman' }, topic: 'Binary search trees', material_type: 'slides',
  uploader: { name: 'Bob Barua' }, is_owner: false, status: 'failed', index_error_message: 'x',
})
const orphan = makeDocument({ id: 8, title: 'Old notes', uploader: null, is_owner: false })
const mine = makeDocument({ id: 9, title: 'My shared notes', is_owner: true, visibility: 'shared' })

beforeEach(() => {
  clearCookies()
  setCookie('XSRF-TOKEN', 't')
})
afterEach(() => vi.unstubAllGlobals())

function serve(documents = (call) => documentsPage([bobsSlides, orphan, mine], { page: Number(query(call).page), lastPage: 3, total: 41 })) {
  return fakeServer({ 'GET /api/user': () => json(200, user), 'GET /api/health': healthy, ...catalogRoutes, 'GET /api/documents': documents })
}

const row = (name) => screen.getByText(name).closest('li')
const listCalls = (calls) => calls.filter((c) => c.path === '/api/documents').map(query)

describe('Explore materials', () => {
  it('lists shared materials with course, section, teacher, topic, type and uploader', async () => {
    const { calls } = serve()

    renderApp('/explore')

    expect(await screen.findByText('BST slides')).toBeTruthy()
    const bob = within(row('BST slides'))
    expect(bob.getByText('CSE 2101 Data Structures · Section A · Dr. Farhana Rahman')).toBeTruthy()
    expect(bob.getByText('Slides')).toBeTruthy()
    expect(bob.getByText(/Binary search trees/)).toBeTruthy()
    expect(bob.getByText(/Shared by Bob Barua/)).toBeTruthy()
    expect(within(row('Old notes')).getByText(/Shared by a former student/)).toBeTruthy()
    expect(screen.getByText('41 materials')).toBeTruthy()
    expect(listCalls(calls)[0]).toEqual({ scope: 'shared', page: '1' })
  })

  it("offers download for everyone's materials but re-index and delete only for your own", async () => {
    serve()
    renderApp('/explore')
    await screen.findByText('BST slides')

    const bob = within(row('BST slides'))
    expect(bob.getByRole('button', { name: 'Download' })).toBeTruthy()
    expect(bob.queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(bob.queryByRole('button', { name: /indexing/ })).toBeNull()  // even though it failed
    const own = within(row('My shared notes'))
    expect(own.getByRole('button', { name: 'Delete' })).toBeTruthy()
    expect(own.getByText('Shared')).toBeTruthy()
  })

  it('filters through Laravel, keeps filters in the URL and while paging', async () => {
    const { calls } = serve()
    renderApp('/explore')
    await screen.findByText('BST slides')

    fireEvent.change(screen.getByLabelText('Course'), { target: { value: '1' } })
    await vi.waitFor(() => expect(listCalls(calls).at(-1)).toEqual({ scope: 'shared', course_id: '1', page: '1' }))

    // Sections of the chosen course only, with their teachers.
    const sections = within(screen.getByLabelText('Section')).getAllByRole('option').map((o) => o.textContent)
    expect(sections).toEqual(['All sections', 'Section A (Dr. Farhana Rahman)', 'Section B (Md. Tanvir Hasan)'])
    fireEvent.change(screen.getByLabelText('Section'), { target: { value: '12' } })
    fireEvent.change(await screen.findByLabelText('Material type'), { target: { value: 'handout' } })
    fireEvent.change(screen.getByLabelText('Teacher'), { target: { value: '102' } })
    fireEvent.change(screen.getByLabelText('Search title or topic'), { target: { value: ' heaps ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await vi.waitFor(() => expect(listCalls(calls).at(-1)).toEqual({
      scope: 'shared', course_id: '1', section_id: '12', teacher_id: '102', material_type: 'handout', search: 'heaps', page: '1',
    }))

    fireEvent.click(await screen.findByRole('button', { name: 'Next' }))
    await vi.waitFor(() => expect(listCalls(calls).at(-1)).toMatchObject({ course_id: '1', search: 'heaps', page: '2' }))

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    await vi.waitFor(() => expect(listCalls(calls).at(-1)).toEqual({ scope: 'shared', page: '1' }))
  })

  it('choosing another course clears the section', async () => {
    const { calls } = serve()
    renderApp('/explore?course_id=1&section_id=11')
    await screen.findByText('BST slides')
    expect(listCalls(calls)[0]).toMatchObject({ course_id: '1', section_id: '11' })

    fireEvent.change(screen.getByLabelText('Course'), { target: { value: '2' } })

    await vi.waitFor(() => expect(listCalls(calls).at(-1)).toEqual({ scope: 'shared', course_id: '2', page: '1' }))
  })

  it('shows empty states and errors', async () => {
    let answer = documentsPage([], { total: 0 })
    serve(() => answer)
    renderApp('/explore')
    expect(await screen.findByText('No materials have been shared yet. Upload one from My materials to be the first.')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Material type'), { target: { value: 'slides' } })
    expect(await screen.findByText('No materials match these filters.')).toBeTruthy()

    answer = json(503, { message: 'Service Unavailable' })
    fireEvent.change(screen.getByLabelText('Material type'), { target: { value: 'handout' } })
    expect(await screen.findByText('Could not load materials: Service Unavailable')).toBeTruthy()
  })

  it('shows a catalog error but still lists materials', async () => {
    fakeServer({
      'GET /api/user': () => json(200, user), 'GET /api/health': healthy,
      'GET /api/courses': () => json(500, {}), 'GET /api/teachers': () => json(500, {}),
      'GET /api/documents': () => documentsPage([bobsSlides]),
    })
    renderApp('/explore')

    expect(await screen.findByText('BST slides')).toBeTruthy()
    expect(await screen.findByText(/Courses and teachers could not be loaded/)).toBeTruthy()
  })

  it('navigates between My materials and Explore materials', async () => {
    serve()
    renderApp('/')
    await screen.findByRole('heading', { name: 'My materials' })
    const nav = screen.getByRole('navigation', { name: 'Main' })
    expect(within(nav).getByRole('link', { name: 'My materials' }).getAttribute('aria-current')).toBe('page')

    fireEvent.click(within(nav).getByRole('link', { name: 'Explore materials' }))

    expect(await screen.findByRole('heading', { name: 'Explore materials' })).toBeTruthy()
    expect(within(nav).getByRole('link', { name: 'Explore materials' }).getAttribute('aria-current')).toBe('page')
  })
})

describe('listDocuments', () => {
  it('passes scope, filters and page to Laravel and leaves out empty values', async () => {
    const { calls } = fakeServer({ 'GET /api/documents': () => documentsPage([]) })

    await listDocuments({ scope: 'shared', page: 2, course_id: '1', section_id: '', search: '  bst ', material_type: undefined })

    expect(query(calls[0])).toEqual({ scope: 'shared', course_id: '1', search: 'bst', page: '2' })
  })
})
