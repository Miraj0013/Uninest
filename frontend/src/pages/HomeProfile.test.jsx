import { screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { homeRoutes, makeExam, makePost, page, summary } from '../test/app.js'
import { makeDocument } from '../test/documents.js'
import { clearCookies, fakeServer, json } from '../test/fakeServer.js'
import { renderApp } from '../test/renderApp.jsx'

const user = { id: 1, name: 'Ada Lovelace', email: 'ada@example.test' }
const healthy = () => json(200, { status: 'ok', service: 'uninest-backend', database: 'ok', ai_service: 'ok' })
const busySummary = () => {
  const s = summary({
    uploads: { total: 3, shared: 2, ready: 3 }, exams: { created: 1, taken: 4, average_percent: 82 },
    community: { posts: 5, comments: 9, votes_received: 7 }, questions_asked: 6,
    recent_attempts: [{ id: 3, exam: { id: 7, title: 'Sorting quiz' }, score: 8, max_score: 10, status: 'graded', submitted_at: new Date().toISOString() }],
  })
  s.activity[83].count = 4
  return json(200, { data: s })
}

beforeEach(() => clearCookies())
afterEach(() => vi.unstubAllGlobals())

it('the dashboard greets you and shows numbers, materials, discussions and exams to try', async () => {
  fakeServer({
    'GET /api/user': () => json(200, user), 'GET /api/health': healthy, ...homeRoutes,
    'GET /api/me/summary': busySummary,
    'GET /api/documents': () => page([makeDocument({ id: 4, title: 'Heaps', is_owner: false }), makeDocument({ id: 5, title: 'Still indexing', status: 'indexing' })]),
    'GET /api/posts': () => page([makePost({ title: 'How I study graphs' })]),
    'GET /api/exams': () => page([makeExam(), makeExam({ id: 8, title: 'Done already', my_attempt: { id: 1, status: 'graded', score: 4, max_score: 4 } })]),
  })
  renderApp('/')

  expect(await screen.findByRole('heading', { name: /Ada$/ })).toBeTruthy()
  expect(await screen.findByText('82%')).toBeTruthy()
  const continuing = screen.getByRole('heading', { name: 'Continue studying' }).closest('section')
  expect(within(continuing).getByRole('link', { name: 'Heaps' }).getAttribute('href')).toBe('/materials/4')
  expect(within(continuing).getByRole('link', { name: 'Still indexing' }).getAttribute('href')).toBe('/materials/5')
  expect(screen.getByRole('link', { name: 'How I study graphs' })).toBeTruthy()
  const exams = screen.getByRole('heading', { name: 'Exams to try' }).closest('section')
  expect(within(exams).getByText('Sorting quiz')).toBeTruthy()
  expect(within(exams).queryByText('Done already')).toBeNull()
  expect(screen.getByRole('img', { name: '4 study activities in the last 84 days' })).toBeTruthy()
})

it('the profile page shows your numbers and recent exam results', async () => {
  fakeServer({ 'GET /api/user': () => json(200, user), 'GET /api/health': healthy, ...homeRoutes, 'GET /api/me/summary': busySummary })
  renderApp('/profile')

  expect(await screen.findByRole('heading', { name: 'Ada Lovelace' })).toBeTruthy()
  expect(await screen.findByText('2 shared · 3 ready to read')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Sorting quiz' }).getAttribute('href')).toBe('/attempts/3')
  expect(screen.getByText('82%')).toBeTruthy()
})
