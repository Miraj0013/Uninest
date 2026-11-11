import { apiDownload, apiRequest, apiUpload } from './client.js'

/** Calls to Laravel's DocumentController. A document is Laravel's DocumentResource. */

const documentPath = (id) => `/api/documents/${encodeURIComponent(String(id))}`

/** One page of your documents, newest first: { data: [document], links, meta: { current_page, last_page, ... } }. */
export function listDocuments(page = 1, { signal } = {}) {
  return apiRequest(`/api/documents?page=${encodeURIComponent(String(page))}`, { signal })
}

export async function getDocument(id, { signal } = {}) {
  return (await apiRequest(documentPath(id), { signal })).data
}

/** Upload a PDF (multipart "file" + optional "title"). Resolves with the new document (201). */
export async function uploadDocument(file, title, { onProgress, signal } = {}) {
  const form = new FormData()
  form.append('file', file)
  if (title && title.trim() !== '') form.append('title', title.trim())
  return (await apiUpload('/api/documents', form, { onProgress, signal })).data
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
