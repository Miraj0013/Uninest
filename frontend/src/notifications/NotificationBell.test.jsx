import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { homeRoutes } from '../test/app.js'
import { clearCookies, fakeServer, json, setCookie } from '../test/fakeServer.js'
import { renderApp } from '../test/renderApp.jsx'

const user = { id: 1, name: 'Ada', email: 'ada@example.test' }
const healthy = () => json(200, { status: 'ok', service: 'uninest-backend', database: 'ok', ai_service: 'ok' })
const item = { id: 'n1', kind: 'post_comment', title: 'Bob commented on your post "Graphs"', url: '/posts/4#comment-8', read: false, created_at: new Date().toISOString() }

beforeEach(() => {
  clearCookies()
  setCookie('XSRF-TOKEN', 't')
})
afterEach(() => vi.unstubAllGlobals())

it('shows the unread count, marks an item read and opens it', async () => {
  let read = false
  const { calls } = fakeServer({
    'GET /api/user': () => json(200, user), 'GET /api/health': healthy, ...homeRoutes,
    'GET /api/notifications': () => json(200, { data: [{ ...item, read }], unread_count: read ? 0 : 1 }),
    'POST /api/notifications/n1/read': () => { read = true; return json(200, { unread_count: 0 }) },
    'GET /api/posts/4': () => json(200, { data: { id: 4, title: 'Graphs', body: 'x', author: null, is_owner: true, course: null, score: 0, my_vote: 0, comments_count: 0, comments: [], created_at: '', updated_at: '' } }),
  })
  renderApp('/')

  const bell = await screen.findByRole('button', { name: 'Notifications, 1 unread' }, { timeout: 7000 })
  fireEvent.click(bell)
  fireEvent.click(screen.getByText(item.title))

  expect(await screen.findByRole('heading', { name: 'Graphs' }, { timeout: 3000 })).toBeTruthy()
  expect(calls.some((c) => c.method === 'POST' && c.path === '/api/notifications/n1/read')).toBe(true)
  expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy()
}, 10_000) // renders the whole app and then a second page: slow when every test file runs in parallel

it('marks everything as read', async () => {
  let read = false
  const { calls } = fakeServer({
    'GET /api/user': () => json(200, user), 'GET /api/health': healthy, ...homeRoutes,
    'GET /api/notifications': () => json(200, { data: [{ ...item, read }], unread_count: read ? 0 : 1 }),
    'POST /api/notifications/read-all': () => { read = true; return json(200, { unread_count: 0 }) },
  })
  renderApp('/')
  fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }, { timeout: 7000 }))
  fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }))
  expect(await screen.findByRole('button', { name: 'Notifications' }, { timeout: 3000 })).toBeTruthy()
  expect(calls.some((c) => c.path === '/api/notifications/read-all')).toBe(true)
}, 10_000)
