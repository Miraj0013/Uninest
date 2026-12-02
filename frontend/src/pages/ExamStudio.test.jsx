import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { homeRoutes, makeExam, page } from '../test/app.js'
import { clearCookies, fakeServer, json, setCookie } from '../test/fakeServer.js'
import { renderApp } from '../test/renderApp.jsx'
import { AUTOSAVE_MS } from './AttemptPage.jsx'
import { mcqPayload } from './ExamEditorPage.jsx'

const user = { id: 1, name: 'Ada', email: 'ada@example.test' }
const healthy = () => json(200, { status: 'ok', service: 'uninest-backend', database: 'ok', ai_service: 'ok' })
const serve = (routes) => fakeServer({ 'GET /api/user': () => json(200, user), 'GET /api/health': healthy, ...homeRoutes, ...routes })
const body = (call) => JSON.parse(call.init.body)

const questions = [
  { id: 11, position: 1, type: 'mcq', prompt: '2 + 2 = ?', options: ['3', '4'], marks: 2, selected_option: null, text_answer: null },
  { id: 12, position: 2, type: 'cq', prompt: 'Explain recursion.', options: null, marks: 5, selected_option: null, text_answer: null },
]
function attempt(overrides = {}) {
  const now = Date.now()
  return {
    id: 30, status: 'in_progress', score: 0, max_score: 7, started_at: new Date(now).toISOString(),
    deadline_at: new Date(now + 10 * 60_000).toISOString(), submitted_at: null, server_time: new Date(now).toISOString(),
    exam: { id: 7, title: 'Mixed quiz', format: 'mixed', duration_minutes: 10 }, questions, ...overrides,
  }
}
const reviewed = attempt({
  status: 'submitted', score: 2, submitted_at: new Date(Date.now() + 90_000).toISOString(),
  questions: [
    { ...questions[0], selected_option: 1, correct_option: 1, awarded_marks: 2, explanation: 'Basic addition.', model_answer: null, feedback: null },
    { ...questions[1], text_answer: 'A function calling itself', correct_option: null, awarded_marks: null, explanation: null, model_answer: 'Self-reference with a base case.', feedback: null },
  ],
})

beforeEach(() => {
  clearCookies()
  setCookie('XSRF-TOKEN', 't')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('browsing and starting', () => {
  it('lists exams with their format, time and your result', async () => {
    serve({ 'GET /api/exams': () => page([makeExam(), makeExam({ id: 8, title: 'DB written', format: 'cq', my_attempt: { id: 3, status: 'graded', score: 8, max_score: 10 } })]) })
    renderApp('/exams')
    const card = (await screen.findByText('Sorting quiz')).closest('tr')
    expect(within(card).getByText('MCQ only')).toBeTruthy()
    expect(within(card).getByText('10 min')).toBeTruthy()
    expect(within(screen.getByText('DB written').closest('tr')).getByText('Your score 8/10')).toBeTruthy()
  })

  it('starts after a warning about the timer and opens the attempt', async () => {
    const { calls } = serve({
      'GET /api/exams/7': () => json(200, { data: makeExam() }),
      'GET /api/exams/7/leaderboard': () => json(200, { data: [{ rank: 1, user: { id: 5, name: 'Cara' }, is_me: false, is_author: false, score: 4, max_score: 4, marking_pending: false, seconds: 95 }] }),
      'POST /api/exams/7/attempts': () => json(201, { data: attempt() }),
      'GET /api/attempts/30': () => json(200, { data: attempt() }),
    })
    renderApp('/exams/7')
    fireEvent.click(await screen.findByRole('tab', { name: /Leaderboard/ }))
    expect(await screen.findByText('Cara')).toBeTruthy()
    expect(screen.getByText('1:35')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start exam' }))
    expect(screen.getByRole('alertdialog').textContent).toContain('one attempt')
    fireEvent.click(screen.getByRole('button', { name: 'Begin now' }))

    expect(await screen.findByText('2 + 2 = ?')).toBeTruthy()
    expect(screen.getByRole('timer').textContent).toMatch(/(10:00|9:5\d)/)
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1)
  })

  it('a finished attempt sends you to its review instead of starting again', async () => {
    serve({
      'GET /api/exams/7': () => json(200, { data: makeExam() }),
      'GET /api/exams/7/leaderboard': () => json(200, { data: [] }),
      'POST /api/exams/7/attempts': () => json(409, { message: 'You have already taken this exam.', attempt_id: 30 }),
      'GET /api/attempts/30': () => json(200, { data: reviewed }),
    })
    renderApp('/exams/7')
    fireEvent.click(await screen.findByRole('button', { name: 'Start exam' }))
    fireEvent.click(screen.getByRole('button', { name: 'Begin now' }))
    expect(await screen.findByRole('heading', { name: 'Your result' })).toBeTruthy()
  })
})

describe('taking an exam', () => {
  it('autosaves answers, submits and shows the review', async () => {
    const { calls } = serve({
      'GET /api/attempts/30': () => json(200, { data: attempt() }),
      'PUT /api/attempts/30/answers': () => json(200, { data: attempt() }),
      'POST /api/attempts/30/submit': () => json(200, { data: reviewed }),
    })
    renderApp('/attempts/30')
    fireEvent.click(await screen.findByLabelText(/4$/))
    fireEvent.click(screen.getByRole('button', { name: 'Question 2' })) // one question at a time
    fireEvent.change(screen.getByLabelText('Your answer to question 2'), { target: { value: 'A function calling itself' } })
    expect(screen.getByText(/2\/2 answered/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Question 1, answered' })).toBeTruthy()

    await vi.waitFor(() => expect(screen.getByText('✓ Saved')).toBeTruthy(), { timeout: AUTOSAVE_MS + 2000 })
    expect(body(calls.find((c) => c.method === 'PUT')).answers).toEqual([
      { question_id: 11, selected_option: 1, text_answer: '' },
      { question_id: 12, selected_option: null, text_answer: 'A function calling itself' },
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Submit exam' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, submit' }))
    expect(await screen.findByRole('heading', { name: 'Your result' })).toBeTruthy()
    expect(screen.getByText('Awaiting marking')).toBeTruthy()
    expect(screen.getByText(/correct answer/)).toBeTruthy()
    expect(screen.getByText('Self-reference with a base case.')).toBeTruthy()
    expect(screen.getByText(/Basic addition\./)).toBeTruthy()
  }, 8000)

  it('submits by itself when the time is up', async () => {
    const late = attempt({ deadline_at: new Date(Date.now() + 1500).toISOString() })
    const { calls } = serve({
      'GET /api/attempts/30': () => json(200, { data: late }),
      'POST /api/attempts/30/submit': () => json(200, { data: reviewed }),
    })
    renderApp('/attempts/30')
    await screen.findByText('2 + 2 = ?')
    expect(await screen.findByRole('heading', { name: 'Your result' }, { timeout: 4000 })).toBeTruthy()
    expect(calls.filter((c) => c.path === '/api/attempts/30/submit')).toHaveLength(1)
  }, 8000)
})

describe('creating an exam', () => {
  it('builds a mixed exam and sends it to Laravel', async () => {
    const { calls } = serve({
      'POST /api/exams': () => json(201, { data: makeExam({ id: 40, title: 'Week 3 quiz', is_owner: true }) }),
      'GET /api/exams/40': () => json(200, { data: makeExam({ id: 40, title: 'Week 3 quiz', is_owner: true }) }),
      'GET /api/exams/40/leaderboard': () => json(200, { data: [] }),
    })
    renderApp('/exams/new')
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Week 3 quiz' } })
    fireEvent.click(screen.getByRole('radio', { name: /MCQ \+ CQ/ }))
    fireEvent.change(screen.getByLabelText('Time limit (minutes)'), { target: { value: '15' } })

    const q1 = screen.getByRole('region', { name: 'Question 1' })
    fireEvent.change(within(q1).getByLabelText('Question'), { target: { value: 'Capital of Bangladesh?' } })
    fireEvent.change(within(q1).getByLabelText('Question 1 option A'), { target: { value: 'Khulna' } })
    fireEvent.change(within(q1).getByLabelText('Question 1 option B'), { target: { value: 'Dhaka' } })
    fireEvent.click(within(q1).getByLabelText('Option B is correct'))
    fireEvent.click(screen.getByRole('button', { name: '＋ Add CQ' }))
    const q2 = screen.getByRole('region', { name: 'Question 2' })
    fireEvent.change(within(q2).getByLabelText('Question'), { target: { value: 'Explain recursion.' } })

    fireEvent.click(screen.getByRole('button', { name: 'Publish exam' }))
    expect(await screen.findByRole('heading', { name: 'Week 3 quiz' })).toBeTruthy()
    expect(body(calls.find((c) => c.method === 'POST' && c.path === '/api/exams'))).toMatchObject({
      title: 'Week 3 quiz', format: 'mixed', duration_minutes: 15, visibility: 'public',
      questions: [
        { type: 'mcq', prompt: 'Capital of Bangladesh?', options: ['Khulna', 'Dhaka'], correct_option: 1, marks: 1 },
        { type: 'cq', prompt: 'Explain recursion.', model_answer: null, marks: 5 },
      ],
    })
  })

  it('shows Laravel validation errors next to the question', async () => {
    serve({ 'POST /api/exams': () => json(422, { message: 'invalid', errors: { 'questions.0.correct_option': ['Choose the correct option.'] } }) })
    renderApp('/exams/new')
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Quiz' } })
    fireEvent.click(screen.getByRole('button', { name: 'Publish exam' }))
    expect(await screen.findByText('Choose the correct option.')).toBeTruthy()
    expect(screen.getByText('Please fix the highlighted fields.')).toBeTruthy()
  })

  it('mcqPayload drops empty options and keeps the right answer', () => {
    expect(mcqPayload({ options: ['a', ' ', 'c', ''], correct_option: 2 })).toEqual({ options: ['a', 'c'], correct_option: 1 })
    expect(mcqPayload({ options: ['a', '', 'c'], correct_option: 1 })).toEqual({ options: ['a', 'c'], correct_option: null })
  })
})

