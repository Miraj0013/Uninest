import { json } from './fakeServer.js'
import { catalogRoutes } from './documents.js'

/** A Laravel-style page of results. */
export const page = (data, { total = data.length, lastPage = 1, current = 1 } = {}) =>
  json(200, { data, meta: { current_page: current, last_page: lastPage, total } })

/** The bell polls on every logged-in page. */
export const notificationRoutes = { 'GET /api/notifications': () => json(200, { data: [], unread_count: 0 }) }

/** A GET /api/me/summary answer (12 weeks of activity, nothing done yet unless overridden). */
export function summary(overrides = {}) {
  const today = new Date()
  const activity = Array.from({ length: 84 }, (_, i) => {
    const day = new Date(today)
    day.setDate(today.getDate() - (83 - i))
    return { date: day.toISOString().slice(0, 10), count: 0 }
  })
  return {
    name: 'Ada', member_since: '2026-11-01T00:00:00+00:00',
    uploads: { total: 0, shared: 0, ready: 0 }, exams: { created: 0, taken: 0, average_percent: null },
    community: { posts: 0, comments: 0, votes_received: 0 }, questions_asked: 0, activity, recent_attempts: [],
    ...overrides,
  }
}

/** Everything the home dashboard (and the feed / exam pages) loads, empty. */
export const homeRoutes = {
  'GET /api/posts': () => page([]),
  'GET /api/exams': () => page([]),
  'GET /api/documents': () => page([]),
  'GET /api/me/summary': () => json(200, { data: summary() }),
  ...notificationRoutes,
  ...catalogRoutes,
}

export function makePost(overrides = {}) {
  return {
    id: 1, title: 'How I study graphs', body: 'BFS first, then DFS.', truncated: false,
    author: { id: 2, name: 'Bob Khan' }, is_owner: false, course: null, score: 3, my_vote: 0, comments_count: 1,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...overrides,
  }
}

export function makeExam(overrides = {}) {
  return {
    id: 7, title: 'Sorting quiz', description: 'Five questions.', course: null, format: 'mcq', visibility: 'public', source: 'user',
    duration_minutes: 10, published: true, author: { id: 2, name: 'Bob Khan' }, is_owner: false,
    question_count: 2, total_marks: 4, attempts_count: 0, my_attempt: null, created_at: new Date().toISOString(), ...overrides,
  }
}
