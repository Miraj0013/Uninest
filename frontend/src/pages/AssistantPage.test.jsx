import { act, fireEvent, screen, within } from '@testing-library/react'
import { useEffect } from 'react'
import { useAuth } from '../auth/AuthContext.jsx'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSelection } from '../selection/SelectionContext.jsx'
import { clearCookies, fakeServer, json, setCookie } from '../test/fakeServer.js'
import { catalogRoutes, documentsPage, makeDocument } from '../test/documents.js'
import { renderApp } from '../test/renderApp.jsx'

const user = { id: 1, name: 'Ada', email: 'ada@example.test' }
const healthy = () => json(200, { status: 'ok', service: 'uninest-backend', database: 'ok', ai_service: 'ok' })
const bio = { id: 7, title: 'Biology week 1', original_name: 'bio.pdf' }
const chem = { id: 8, title: null, original_name: 'chem.pdf' }

/** A QuestionResource as Laravel returns it. */
function question(overrides = {}) {
  return {
    id: 50, status: 'queued', question: 'What does mitosis produce?', top_k: null,
    documents: [{ document_id: 7, title: 'Biology week 1', original_name: 'bio.pdf', deleted: false }],
    answer: null, refused: false, refusal_reason: null, citations: [], invalid_citations: [], sources: [],
    sources_redacted: false, truncated: false, support_verified: false,
    citation_note: 'Citations are checked as source references only.', llm_seconds: null,
    error_code: null, error_message: null, created_at: new Date().toISOString(), answered_at: null, updated_at: null,
    ...overrides,
  }
}
const answered = (overrides = {}) => question({
  status: 'answered', answer: 'Mitosis produces two identical cells [S1].',
  citations: [{ label: 'S1', source_deleted: false, document_id: 7, title: 'Biology week 1', original_name: 'bio.pdf', page_number: 3, chunk_index: 0, score: 0.8 }],
  sources: [{ label: 'S1', rank: 1, document_id: 7, title: 'Biology week 1', original_name: 'bio.pdf', page_number: 3, chunk_index: 0, score: 0.8, above_min_score: true, text: 'Mitosis produces two identical daughter cells.' }],
  ...overrides,
})
const historyPage = (items) => json(200, { data: items, links: {}, meta: { current_page: 1, last_page: 1, per_page: 20, total: items.length } })

/**
 * Selects documents the way the checkboxes do. It waits for the logged-in user and one tick,
 * because SelectionProvider (rightly) clears the selection whenever the user changes.
 */
function Preselect({ documents }) {
  const { toggle } = useSelection()
  const { user } = useAuth()
  useEffect(() => {
    if (!user) return undefined
    const timer = setTimeout(() => documents.forEach((d) => toggle(d)), 0)
    return () => clearTimeout(timer)
  }, [user]) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

beforeEach(() => {
  clearCookies()
  setCookie('XSRF-TOKEN', 't')
})
afterEach(() => vi.unstubAllGlobals())

function serve(routes) {
  return fakeServer({
    'GET /api/user': () => json(200, user), 'GET /api/health': healthy, ...catalogRoutes,
    'GET /api/questions': () => historyPage([]), ...routes,
  })
}

async function ask(text = 'What does mitosis produce?') {
  await screen.findByRole('heading', { name: 'Ask about your selected materials' })
  await new Promise((resolve) => setTimeout(resolve, 10))  // let Preselect (if any) land
  fireEvent.change(await screen.findByLabelText('Your question'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
}

describe('choosing materials', () => {
  it('only ready materials can be ticked, and the selection carries over to the assistant', async () => {
    serve({ 'GET /api/documents': () => documentsPage([
      makeDocument({ ...bio, is_owner: false, uploader: { name: 'Bob' } }),
      makeDocument({ id: 9, title: 'Still indexing', status: 'indexing' }),
      makeDocument({ id: 10, title: 'Broken scan', status: 'failed', index_error_message: 'No text.' }),
      makeDocument({ id: 11, title: 'Re-indexing', status: 'ready', reindex_state: 'indexing' }),
    ]) })
    renderApp('/explore')
    await screen.findByText('Biology week 1')

    expect(screen.getByLabelText('Select “Still indexing” for the AI assistant').disabled).toBe(true)
    expect(screen.getByLabelText('Select “Broken scan” for the AI assistant').disabled).toBe(true)
    expect(screen.getByLabelText('Select “Re-indexing” for the AI assistant').disabled).toBe(false)  // old index still answers
    fireEvent.click(screen.getByLabelText('Select “Biology week 1” for the AI assistant'))
    expect(screen.getByText('1 selected for the AI assistant')).toBeTruthy()

    fireEvent.click(screen.getByRole('link', { name: 'Ask about it' }))

    expect(await screen.findByRole('heading', { name: 'AI assistant' })).toBeTruthy()
    const chips = within(screen.getByRole('list', { name: 'Selected materials' }))
    expect(chips.getByText(/Biology week 1/)).toBeTruthy()
    fireEvent.click(chips.getByRole('button', { name: 'Remove Biology week 1' }))
    expect(screen.getByText(/No materials selected yet/)).toBeTruthy()
  })
})

describe('asking', () => {
  it('needs a selection before sending anything', async () => {
    const { calls } = serve({})
    renderApp('/assistant')

    await ask()

    expect(await screen.findByText('Select at least one material first.')).toBeTruthy()
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })

  it('needs a question before sending anything', async () => {
    const { calls } = serve({})
    renderApp('/assistant', <Preselect documents={[bio]} />)
    await screen.findByText(/Biology week 1/)

    await ask('   ')

    expect(await screen.findByText('Type a question first.')).toBeTruthy()
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })

  it('sends the question, follows it to the answer and shows citations, pages and passages', async () => {
    const states = [question({ status: 'answering' }), answered()]
    const { calls } = serve({
      'POST /api/questions': () => json(202, { data: question() }),
      'GET /api/questions/50': () => json(200, { data: states.length > 1 ? states.shift() : states[0] }),
    })
    renderApp('/assistant', <Preselect documents={[bio, chem]} />)

    await ask()

    expect(await screen.findByText(/Thinking/, {}, { timeout: 3000 })).toBeTruthy()
    expect(await screen.findByText(/Mitosis produces two identical cells/, {}, { timeout: 4000 })).toBeTruthy()
    const post = calls.find((c) => c.method === 'POST')
    expect(JSON.parse(post.init.body)).toEqual({ document_ids: [7, 8], question: 'What does mitosis produce?' })
    expect(post.headers['X-XSRF-TOKEN']).toBe('t')
    expect(screen.getByRole('link', { name: 'S1' }).getAttribute('href')).toBe('#q50-S1')
    const citations = screen.getByRole('heading', { name: 'Sources' }).nextElementSibling
    expect(citations.textContent).toBe('S1 Biology week 1, page 3')
    expect(screen.getByText('Mitosis produces two identical daughter cells.')).toBeTruthy()
    expect(screen.getByLabelText('Your question').value).toBe('')
  }, 10_000)

  it('sends only once when Ask is clicked twice', async () => {
    let posts = 0
    serve({
      'POST /api/questions': () => { posts += 1; return json(202, { data: question() }) },
      'GET /api/questions/50': () => json(200, { data: question() }),
    })
    renderApp('/assistant', <Preselect documents={[bio]} />)
    await screen.findByText(/Biology week 1/)
    fireEvent.change(await screen.findByLabelText('Your question'), { target: { value: 'Why?' } })

    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    fireEvent.click(screen.getByRole('button', { name: /Ask|Sending/ }))

    await screen.findByRole('heading', { name: 'What does mitosis produce?' })
    expect(posts).toBe(1)
  })

  it('removes materials that are not ready and explains', async () => {
    serve({ 'POST /api/questions': () => json(409, { message: 'Some documents are not ready yet.', not_ready_document_ids: [8] }) })
    renderApp('/assistant', <Preselect documents={[bio, chem]} />)

    await ask()

    expect(await screen.findByText(/One selected material is not ready yet and was removed/)).toBeTruthy()
    const chips = within(screen.getByRole('list', { name: 'Selected materials' }))
    expect(chips.queryByText(/chem\.pdf/)).toBeNull()
    expect(chips.getByText(/Biology week 1/)).toBeTruthy()
  })

  it('drops materials that are gone or no longer shared (404) without naming them', async () => {
    serve({
      'POST /api/questions': () => json(404, { message: 'Not found.' }),
      'GET /api/documents/7': () => json(200, { data: makeDocument(bio) }),
      'GET /api/documents/8': () => json(404, { message: 'Not found.' }),
    })
    renderApp('/assistant', <Preselect documents={[bio, chem]} />)

    await ask()

    expect(await screen.findByText('One selected material is no longer available and was removed from your selection. Check the list and ask again.')).toBeTruthy()
    expect(within(screen.getByRole('list', { name: 'Selected materials' })).queryByText(/chem\.pdf/)).toBeNull()
  })

  it.each([
    [409, { message: 'You already have 2 questions waiting. Please wait for an answer.' }, 'You already have 2 questions waiting. Please wait for an answer.'],
    [429, { message: 'Too Many Attempts.' }, 'Too Many Attempts.'],
    [503, { message: 'Busy, please try again.' }, 'Busy, please try again.'],
    [422, { message: 'x', errors: { question: ['The question field must not be greater than 1000 characters.'] } }, 'The question field must not be greater than 1000 characters.'],
  ])('shows a %i as "%s"', async (status, body, message) => {
    serve({ 'POST /api/questions': () => json(status, body) })
    renderApp('/assistant', <Preselect documents={[bio]} />)

    await ask()

    expect(await screen.findByText(message)).toBeTruthy()
    expect(screen.getByLabelText('Your question').value).toBe('What does mitosis produce?')  // kept for another try
  })

  it('shows a network failure', async () => {
    serve({ 'POST /api/questions': () => { throw new TypeError('Failed to fetch') } })
    renderApp('/assistant', <Preselect documents={[bio]} />)

    await ask()

    expect(await screen.findByText('Cannot reach the UniNest server. Is it running?')).toBeTruthy()
  })
})

describe('answers, refusals, failures and history', () => {
  it('shows a refusal with a hint', async () => {
    serve({ 'GET /api/questions/50': () => json(200, { data: question({ status: 'refused', refused: true, refusal_reason: 'no_relevant_sources', answer: "I don't know based on the provided documents." }) }) })
    renderApp('/assistant?question=50')

    expect(await screen.findByText("I don't know based on the provided documents.")).toBeTruthy()
    expect(screen.getByText(/Nothing in the selected materials was close enough/)).toBeTruthy()
  })

  it('does not claim the assistant saw passages it was never given', async () => {
    const weak = { label: null, rank: 1, document_id: 7, title: 'Biology week 1', original_name: 'bio.pdf', page_number: 2, chunk_index: 0, score: 0.1, above_min_score: false, text: 'Unrelated passage.' }
    serve({ 'GET /api/questions/50': () => json(200, { data: question({ status: 'refused', refused: true, refusal_reason: 'no_relevant_sources', answer: "I don't know based on the provided documents.", sources: [weak] }) }) })
    renderApp('/assistant?question=50')

    expect(await screen.findByText('Passages found in the selected materials (1)')).toBeTruthy()
    expect(screen.getByText('Not shown to the assistant')).toBeTruthy()
    expect(screen.queryByText(/assistant was given/)).toBeNull()
  })

  it('shows a failure and lets you ask again with the materials that are still available', async () => {
    serve({ 'GET /api/questions/50': () => json(200, { data: question({
      status: 'failed', error_code: 'llm_unavailable', error_message: 'The assistant is offline or busy. Please try again shortly.',
      documents: [{ document_id: 7, title: 'Biology week 1', original_name: 'bio.pdf', deleted: false },
        { document_id: null, title: null, original_name: null, deleted: true }],
    }) }) })
    renderApp('/assistant?question=50')

    fireEvent.click(await screen.findByRole('button', { name: 'Ask again' }))

    expect(screen.getByText('The assistant is offline or busy. Please try again shortly.')).toBeTruthy()
    expect(screen.getByLabelText('Your question').value).toBe('What does mitosis produce?')
    const chips = within(screen.getByRole('list', { name: 'Selected materials' }))
    expect(chips.getAllByRole('listitem')).toHaveLength(1)
    expect(chips.getByText(/Biology week 1/)).toBeTruthy()
  })

  it('shows removed sources without any of their details', async () => {
    serve({ 'GET /api/questions/50': () => json(200, { data: answered({
      documents: [{ document_id: null, title: null, original_name: null, deleted: true }],
      citations: [{ label: 'S1', source_deleted: true }], sources: [], sources_redacted: true,
    }) }) })
    renderApp('/assistant?question=50')

    expect(await screen.findByText('source no longer available')).toBeTruthy()
    expect(screen.getByText('a material that is no longer available')).toBeTruthy()
    expect(screen.getByText('Some sources are no longer available to you.')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'S1' })).toBeNull()
    expect(screen.queryByText(/Passages found in the selected materials/)).toBeNull()
  })

  it('never renders the answer as HTML and warns about invented citations', async () => {
    serve({ 'GET /api/questions/50': () => json(200, { data: answered({
      answer: '<img src=x onerror=alert(1)> cells [S1] [S9]', invalid_citations: ['S9'], truncated: true,
    }) }) })
    const { container } = renderApp('/assistant?question=50')

    expect(await screen.findByText(/<img src=x onerror=alert\(1\)> cells/)).toBeTruthy()
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByText(/also mentions S9, which was not among the passages/)).toBeTruthy()
    expect(screen.getByText(/cut off/)).toBeTruthy()
  })

  it('says when a question no longer exists', async () => {
    serve({ 'GET /api/questions/99': () => json(404, { message: 'Not found.' }) })
    renderApp('/assistant?question=99')

    expect(await screen.findByText('This question no longer exists.')).toBeTruthy()
  })

  it('lists earlier questions and opens one', async () => {
    serve({
      'GET /api/questions': () => historyPage([answered({ id: 51, question: 'Second question?' }), question({ id: 50, status: 'failed' })]),
      'GET /api/questions/51': () => json(200, { data: answered({ id: 51, question: 'Second question?' }) }),
    })
    renderApp('/assistant')

    const history = within(await screen.findByRole('region', { name: 'Your questions' }))
    expect(await history.findByText('Answered')).toBeTruthy()
    expect(history.getByText('Failed')).toBeTruthy()
    fireEvent.click(history.getByRole('button', { name: /Second question\?/ }))

    expect(await screen.findByRole('heading', { name: 'Second question?' })).toBeTruthy()
    expect(history.getByRole('button', { name: /Second question\?/ }).getAttribute('aria-current')).toBe('true')
  })

  it('has a navigation link', async () => {
    serve({ 'GET /api/documents': () => documentsPage([]) })
    renderApp('/')
    const nav = await screen.findByRole('navigation', { name: 'Main' })

    await act(async () => fireEvent.click(within(nav).getByRole('link', { name: 'AI assistant' })))

    expect(await screen.findByRole('heading', { name: 'AI assistant' })).toBeTruthy()
  })
})
