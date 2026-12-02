import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildThread } from '../api/feed.js'
import { homeRoutes, makePost, page } from '../test/app.js'
import { clearCookies, fakeServer, json, setCookie } from '../test/fakeServer.js'
import { renderApp } from '../test/renderApp.jsx'

const user = { id: 1, name: 'Ada', email: 'ada@example.test' }
const healthy = () => json(200, { status: 'ok', service: 'uninest-backend', database: 'ok', ai_service: 'ok' })
const serve = (routes) => fakeServer({ 'GET /api/user': () => json(200, user), 'GET /api/health': healthy, ...homeRoutes, ...routes })
const body = (call) => JSON.parse(call.init.body)

beforeEach(() => {
  clearCookies()
  setCookie('XSRF-TOKEN', 't')
})
afterEach(() => vi.unstubAllGlobals())

describe('feed', () => {
  it('lists posts and votes on them', async () => {
    const { calls } = serve({
      'GET /api/posts': () => page([makePost(), makePost({ id: 2, title: 'My own post', is_owner: true, score: 0 })]),
      'POST /api/posts/1/vote': () => json(200, { data: { score: 4, my_vote: 1 } }),
    })
    renderApp('/discuss')

    const card = (await screen.findByText('How I study graphs')).closest('li')
    expect(within(card).getByText('Bob Khan', { exact: false })).toBeTruthy()
    fireEvent.click(within(card).getByRole('button', { name: 'Upvote' }))
    expect(await within(card).findByLabelText('Score 4')).toBeTruthy()
    expect(body(calls.find((c) => c.path === '/api/posts/1/vote'))).toEqual({ value: 1 })
    expect(within(card).getByRole('button', { name: 'Upvote' }).getAttribute('aria-pressed')).toBe('true')

    const own = screen.getByText('My own post').closest('li')
    expect(within(own).getByRole('button', { name: 'Upvote' }).disabled).toBe(true)
  })

  it('sorts, searches and filters through the URL', async () => {
    const { calls } = serve({})
    renderApp('/discuss')
    await screen.findByText('No posts yet. Start the conversation!')

    fireEvent.click(screen.getByRole('tab', { name: 'Top rated' }))
    await screen.findByText('No posts yet. Start the conversation!')
    fireEvent.change(screen.getByLabelText('Search posts'), { target: { value: 'graphs' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    expect(await screen.findByText('No posts match your search.')).toBeTruthy()

    const last = new URL(calls.filter((c) => c.path === '/api/posts').at(-1).url)
    expect(last.searchParams.get('sort')).toBe('top')
    expect(last.searchParams.get('search')).toBe('graphs')
  })

  it('writes a post and opens it', async () => {
    const created = makePost({ id: 9, title: 'Study group', body: 'Saturday 10:00', is_owner: true, comments_count: 0 })
    const { calls } = serve({
      'POST /api/posts': () => json(201, { data: created }),
      'GET /api/posts/9': () => json(200, { data: { ...created, comments: [] } }),
    })
    renderApp('/discuss')
    fireEvent.click(await screen.findByRole('button', { name: '✎ Write a post' }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Study group' } })
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Saturday 10:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }))

    expect(await screen.findByRole('heading', { name: 'Study group' })).toBeTruthy()
    expect(body(calls.find((c) => c.method === 'POST' && c.path === '/api/posts'))).toEqual({ title: 'Study group', body: 'Saturday 10:00', course_id: null })
    expect(screen.getByText('No comments yet. Be the first to reply.')).toBeTruthy()
  })
})

describe('a post and its discussion', () => {
  const comments = [
    { id: 1, parent_id: null, body: 'Great tips', author: { id: 3, name: 'Cara' }, is_owner: false, created_at: new Date().toISOString() },
    { id: 2, parent_id: 1, body: 'Agreed!', author: { id: 1, name: 'Ada' }, is_owner: true, created_at: new Date().toISOString() },
  ]

  it('shows the thread and posts a reply under the right comment', async () => {
    const { calls } = serve({
      'GET /api/posts/1': () => json(200, { data: { ...makePost({ comments_count: 2 }), comments } }),
      'POST /api/posts/1/comments': () => json(201, { data: { id: 3, parent_id: 1, body: 'Me too', author: { id: 1, name: 'Ada' }, is_owner: true, created_at: new Date().toISOString() } }),
    })
    renderApp('/posts/1')

    const root = (await screen.findByText('Great tips')).closest('li')
    expect(within(root).getByText('Agreed!')).toBeTruthy() // nested under its parent
    fireEvent.click(within(root).getAllByRole('button', { name: 'Reply' })[0])
    const form = screen.getByLabelText('Your reply').closest('form')
    fireEvent.change(within(form).getByLabelText('Your reply'), { target: { value: 'Me too' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Reply' }))

    expect(await within(root).findByText('Me too', { selector: 'p.comment-body' })).toBeTruthy() // the posted comment, not the text box
    expect(body(calls.find((c) => c.method === 'POST'))).toEqual({ body: 'Me too', parent_id: 1 })
    expect(screen.getByRole('heading', { name: '3 comments' })).toBeTruthy()
  })

  it('says so when the post is gone', async () => {
    serve({ 'GET /api/posts/5': () => json(404, { message: 'Not found.' }) })
    renderApp('/posts/5')
    expect(await screen.findByText('This post no longer exists.')).toBeTruthy()
  })
})

it('buildThread nests replies and keeps orphans visible', () => {
  const thread = buildThread([
    { id: 1, parent_id: null }, { id: 2, parent_id: 1 }, { id: 3, parent_id: 2 }, { id: 4, parent_id: 99 },
  ])
  expect(thread.map((c) => c.id)).toEqual([1, 4])
  expect(thread[0].replies[0].replies[0].id).toBe(3)
})
