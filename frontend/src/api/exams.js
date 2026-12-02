import { apiRequest } from './client.js'

/**
 * Exam Studio (Laravel ExamController / ExamAttemptController).
 * An exam: { id, title, description, course, format: mcq|cq|mixed, visibility: public|private, source,
 *   duration_minutes, published, author, is_owner, question_count, total_marks, attempts_count,
 *   my_attempt: {id, status, score, max_score, ...} | null, questions? (author only) }.
 * An attempt: { id, status: in_progress|submitted|graded, score, max_score, started_at, deadline_at,
 *   submitted_at, server_time, exam, questions: [...] } — questions carry correct answers only after submitting.
 */
const id = (value) => encodeURIComponent(String(value))

export function listExams({ scope = 'public', page = 1, format, search } = {}, { signal } = {}) {
  const params = new URLSearchParams({ scope, page: String(page) })
  if (format) params.set('format', format)
  if (search?.trim()) params.set('search', search.trim())
  return apiRequest(`/api/exams?${params}`, { signal })
}

export async function getExam(examId, { signal } = {}) {
  return (await apiRequest(`/api/exams/${id(examId)}`, { signal })).data
}

export async function saveExam(examId, exam) {
  const path = examId ? `/api/exams/${id(examId)}` : '/api/exams'
  return (await apiRequest(path, { method: examId ? 'PUT' : 'POST', body: exam })).data
}

export function deleteExam(examId) {
  return apiRequest(`/api/exams/${id(examId)}`, { method: 'DELETE' })
}

export async function getLeaderboard(examId, { signal } = {}) {
  return (await apiRequest(`/api/exams/${id(examId)}/leaderboard`, { signal })).data
}

/** Start or resume your attempt. A finished attempt answers 409 with `attempt_id` (ApiError.data). */
export async function startAttempt(examId) {
  return (await apiRequest(`/api/exams/${id(examId)}/attempts`, { method: 'POST' })).data
}

export async function getAttempt(attemptId, { signal } = {}) {
  return (await apiRequest(`/api/attempts/${id(attemptId)}`, { signal })).data
}

export async function saveAnswers(attemptId, answers) {
  return (await apiRequest(`/api/attempts/${id(attemptId)}/answers`, { method: 'PUT', body: { answers } })).data
}

export async function submitAttempt(attemptId, answers) {
  return (await apiRequest(`/api/attempts/${id(attemptId)}/submit`, { method: 'POST', body: { answers } })).data
}

export async function listMyAttempts({ signal } = {}) {
  return (await apiRequest('/api/attempts', { signal })).data
}

export const FORMAT_LABELS = { mcq: 'MCQ only', cq: 'CQ only', mixed: 'MCQ + CQ' }
/** Translation keys for the formats (i18n). */
export const FORMAT_KEYS = { mcq: 'format.mcq', cq: 'format.cq', mixed: 'format.mixed' }
