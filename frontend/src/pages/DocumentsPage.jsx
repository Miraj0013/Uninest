import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { listDocuments } from '../api/documents.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import Pagination from '../components/Pagination.jsx'
import DocumentRow from '../documents/DocumentRow.jsx'
import { isPending } from '../documents/status.js'
import UploadForm from '../documents/UploadForm.jsx'
import { usePolling } from '../hooks/usePolling.js'
import { useSelection } from '../selection/SelectionContext.jsx'

/** Refresh the page every 3 s while a document on it is being indexed. */
export const DOCUMENTS_POLL_MS = 3_000
/** After a failed refresh (server down, ...), try again after 10 s. */
export const DOCUMENTS_RETRY_MS = 10_000

export function nextDocumentsDelay({ data, error }) {
  if (error) return error.status === 401 ? null : DOCUMENTS_RETRY_MS
  return data?.data?.some(isPending) ? DOCUMENTS_POLL_MS : null
}

export default function DocumentsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const page = Math.max(1, Number.parseInt(searchParams.get('page') ?? '1', 10) || 1)
  const [highlightId, setHighlightId] = useState(null)
  const selection = useSelection()

  const { data, error, loading, refresh } = usePolling(
    (signal) => listDocuments(page, { signal }),
    { key: page, nextDelay: nextDocumentsDelay },
  )

  const goToPage = useCallback((target) => {
    setSearchParams(target > 1 ? { page: String(target) } : {})
  }, [setSearchParams])

  // A page past the end (after deleting its last document, or an old link): show the last page.
  useEffect(() => {
    const meta = data?.meta
    if (meta && meta.current_page > meta.last_page && meta.last_page >= 1) goToPage(meta.last_page)
  }, [data, goToPage])

  function handleUploaded(document) {
    setHighlightId(document.id)
    if (page === 1) refresh()
    else goToPage(1) // newest first: the new document is on page 1
  }

  function handleRemoved(id) {
    selection.remove(id)
    refresh()
  }

  const documents = data?.data ?? []
  return (
    <main>
      <h1>Your documents</h1>
      <UploadForm onUploaded={handleUploaded} />

      <section className="card" aria-labelledby="list-heading">
        <h2 id="list-heading">Documents</h2>
        <ErrorMessage message={error ? `Could not load your documents: ${error.message}` : null} />
        {loading && data === undefined && <p className="muted" role="status">Loading…</p>}
        {data && documents.length === 0 && data.meta?.total === 0 && (
          <p className="muted">No documents yet. Upload a PDF to get started.</p>
        )}
        <ul className="doc-list">
          {documents.map((document) => (
            <DocumentRow key={document.id} document={document} highlighted={document.id === highlightId}
              onChanged={refresh} onRemoved={handleRemoved} />
          ))}
        </ul>
        <Pagination meta={data?.meta} onPage={goToPage} label="Document pages" />
      </section>
    </main>
  )
}
