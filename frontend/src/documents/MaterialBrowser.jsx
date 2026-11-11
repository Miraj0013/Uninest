import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { listDocuments } from '../api/documents.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import Pagination from '../components/Pagination.jsx'
import { usePolling } from '../hooks/usePolling.js'
import SelectionBar from '../selection/SelectionBar.jsx'
import { useSelection } from '../selection/SelectionContext.jsx'
import DocumentRow from './DocumentRow.jsx'
import { hasFilters, readQuery, writeQuery } from './filters.js'
import MaterialFilters from './MaterialFilters.jsx'
import { isPending } from './status.js'

/** Refresh the page every 3 s while a document on it is being indexed. */
export const DOCUMENTS_POLL_MS = 3_000
/** After a failed refresh (server down, ...), try again after 10 s. */
export const DOCUMENTS_RETRY_MS = 10_000

export function nextDocumentsDelay({ data, error }) {
  if (error) return error.status === 401 ? null : DOCUMENTS_RETRY_MS
  return data?.data?.some(isPending) ? DOCUMENTS_POLL_MS : null
}

/**
 * Filters + paginated list of materials, shared by "My materials" (scope "mine") and
 * "Explore materials" (scope "shared"). Filters and page live in the URL. `renderUpload`
 * (optional) receives `onUploaded` so a new upload shows up highlighted on page 1.
 */
export default function MaterialBrowser({ scope, catalog, listHeading, emptyText, renderUpload = null }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const { page, filters } = readQuery(searchParams)
  const [highlightId, setHighlightId] = useState(null)
  const selection = useSelection()
  const queryKey = `${scope}?${searchParams.toString()}`

  const { data, error, loading, refresh } = usePolling(
    (signal) => listDocuments({ scope, page, ...filters }, { signal }),
    { key: queryKey, nextDelay: nextDocumentsDelay },
  )

  const goToPage = useCallback((target) => {
    setSearchParams(writeQuery(readQuery(searchParams).filters, target))
  }, [searchParams, setSearchParams])
  const applyFilters = (next) => setSearchParams(writeQuery(next, 1))

  // A page past the end (after deleting its last document, or an old link): show the last page.
  useEffect(() => {
    const meta = data?.meta
    if (meta && meta.current_page > meta.last_page && meta.last_page >= 1) goToPage(meta.last_page)
  }, [data, goToPage])

  function handleUploaded(document) {
    setHighlightId(document.id)
    if (page === 1 && !hasFilters(filters)) refresh()
    else setSearchParams({}) // newest first, no filters: the new document is on page 1
  }

  function handleRemoved(id) {
    selection.remove(id)
    refresh()
  }

  const documents = data?.data ?? []
  const total = data?.meta?.total
  const filtered = hasFilters(filters)
  return (
    <>
      {renderUpload?.({ onUploaded: handleUploaded })}
      <section className="card" aria-labelledby="list-heading">
        <h2 id="list-heading">{listHeading}</h2>
        <MaterialFilters filters={filters} onChange={applyFilters} catalog={catalog} />
        <SelectionBar />
        <ErrorMessage message={error ? `Could not load materials: ${error.message}` : null} />
        {loading && data === undefined && <p className="muted" role="status">Loading…</p>}
        {data && (
          <p className="muted small" role="status" aria-live="polite">
            {total === 0
              ? (filtered ? 'No materials match these filters.' : emptyText)
              : `${total} ${total === 1 ? 'material' : 'materials'}${filtered ? ' match these filters' : ''}`}
          </p>
        )}
        <ul className="doc-list">
          {documents.map((document) => (
            <DocumentRow key={document.id} document={document} highlighted={document.id === highlightId}
              onChanged={refresh} onRemoved={handleRemoved} />
          ))}
        </ul>
        <Pagination meta={data?.meta} onPage={goToPage} label={`${listHeading} pages`} />
      </section>
    </>
  )
}
