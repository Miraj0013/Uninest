import { json } from './fakeServer.js'

/** A document exactly as Laravel's DocumentResource returns it. */
export function makeDocument(overrides = {}) {
  const id = overrides.id ?? 1
  return {
    id,
    title: null,
    original_name: `lecture-${id}.pdf`,
    mime_type: 'application/pdf',
    size_bytes: 150_000,
    status: 'ready',
    reindex_state: null,
    page_count: 12,
    chunk_count: 30,
    pages_without_text: [],
    index_error_code: null,
    index_error_message: null,
    index_error_at: null,
    indexed_at: '2026-11-04T10:00:00+00:00',
    created_at: '2026-11-04T09:59:00+00:00',
    updated_at: '2026-11-04T10:00:00+00:00',
    ...overrides,
  }
}

/** A GET /api/documents answer (Laravel paginator: data, links, meta). */
export function documentsPage(documents, { page = 1, lastPage = 1, total = documents.length } = {}) {
  return json(200, {
    data: documents,
    links: { first: null, last: null, prev: null, next: null },
    meta: { current_page: page, last_page: lastPage, per_page: 20, total, from: documents.length ? 1 : null, to: documents.length || null },
  })
}

export const emptyDocuments = () => documentsPage([], { total: 0 })
