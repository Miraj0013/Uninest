import { json } from './fakeServer.js'
import { catalogRoutes } from './documents.js'

/** A Laravel-style page of results. */
export const page = (data, { total = data.length, lastPage = 1, current = 1 } = {}) =>
  json(200, { data, meta: { current_page: current, last_page: lastPage, total } })

/** The bell polls on every logged-in page. */
export const notificationRoutes = { 'GET /api/notifications': () => json(200, { data: [], unread_count: 0 }) }

/** Everything the home page (feed + exam sidebar) loads, empty. */
export const homeRoutes = {
  'GET /api/posts': () => page([]),
  'GET /api/exams': () => page([]),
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
