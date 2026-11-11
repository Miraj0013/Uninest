import { apiRequest } from './client.js'

/**
 * Calls to Laravel's QuestionController. A question is Laravel's QuestionResource:
 * { id, status: queued | answering | answered | refused | failed, question, documents, answer,
 *   refused, refusal_reason, citations, invalid_citations, sources, sources_redacted, truncated,
 *   support_verified, citation_note, error_code, error_message, created_at, answered_at, ... }
 */

const questionPath = (id) => `/api/questions/${encodeURIComponent(String(id))}`

/** Ask about 1–20 documents you may use. Resolves with the queued question (202). */
export async function askQuestion({ documentIds, question }) {
  return (await apiRequest('/api/questions', { method: 'POST', body: { document_ids: documentIds, question } })).data
}

export async function getQuestion(id, { signal } = {}) {
  return (await apiRequest(questionPath(id), { signal })).data
}

/** Your questions, newest first: { data, links, meta } (20 per page). */
export function listQuestions(page = 1, { signal } = {}) {
  return apiRequest(`/api/questions?page=${encodeURIComponent(String(page))}`, { signal })
}
