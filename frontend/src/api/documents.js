import { apiDownload, apiRequest, apiUpload } from './client.js'

/** Calls to Laravel's DocumentController. A document is Laravel's DocumentResource. */

const documentPath = (id) => `/api/documents/${encodeURIComponent(String(id))}`

/**
 * One page of materials, newest first: { data: [document], links, meta: { current_page, last_page, total, ... } }.
 * `scope`: 'mine' (your uploads; Laravel's default) or 'shared' (every shared material).
 * Filters are passed to Laravel as they are (it does the filtering): course_id, section_id,
 * teacher_id, material_type, search. Empty values are left out.
 */
export function listDocuments({ scope, page = 1, ...filters } = {}, { signal } = {}) {
  const query = new URLSearchParams()
  if (scope) query.set('scope', scope)
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') query.set(key, String(value).trim())
  }
  query.set('page', String(page))
  const text = query.toString()
  return apiRequest(`/api/documents${text ? `?${text}` : ''}`, { signal })
}

export async function getDocument(id, { signal } = {}) {
  return (await apiRequest(documentPath(id), { signal })).data
}

/** Optional upload fields, as Laravel names them. */
const UPLOAD_FIELDS = ['title', 'course_id', 'new_course_code', 'new_course_title', 'section_id', 'section_number', 'topic', 'material_type', 'visibility']

/**
 * Upload a PDF (multipart "file" + optional details: title, course_id, section_id, topic,
 * material_type, visibility). Laravel fills in the section's teacher.
 * Resolves with { document, duplicatesInCourse } (201); duplicatesInCourse lists the IDs of
 * other students' shared copies of the same file in that course (a warning, not an error).
 */
export async function uploadDocument(file, details = {}, { onProgress, signal } = {}) {
  const form = new FormData()
  form.append('file', file)
  for (const field of UPLOAD_FIELDS) {
    const value = details[field]
    if (value !== undefined && value !== null && String(value).trim() !== '') form.append(field, String(value).trim())
  }
  const body = await apiUpload('/api/documents', form, { onProgress, signal })
  return { document: body.data, duplicatesInCourse: body.meta?.duplicates_in_course ?? [] }
}

/** Start (or retry) indexing. Resolves with the document (202). */
export async function reindexDocument(id) {
  return (await apiRequest(`${documentPath(id)}/reindex`, { method: 'POST' })).data
}

export function deleteDocument(id) {
  return apiRequest(documentPath(id), { method: 'DELETE' })
}

/** The stored PDF: { blob, filename }. */
export function downloadDocument(id, { signal } = {}) {
  return apiDownload(`${documentPath(id)}/file`, { signal })
}
