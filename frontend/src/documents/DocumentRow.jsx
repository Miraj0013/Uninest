import { useEffect, useRef, useState } from 'react'
import { deleteDocument, downloadDocument, reindexDocument } from '../api/documents.js'
import { canReindex, catalogLine, displayName, formatBytes, materialTypeLabel, reindexLabel, statusInfo } from './status.js'
import { saveFile } from './saveFile.js'
import { useSelection } from '../selection/SelectionContext.jsx'

/**
 * One material with its catalog details, uploader or visibility, status and actions.
 * Download is offered for every listed material (Laravel only lists what you may see);
 * re-index and delete only for your own (`is_owner`), as Laravel only allows those.
 * `onChanged` asks the page to reload the list;
 * `onRemoved(id)` tells it the document is gone (deleted here, or already gone: 404).
 */
export default function DocumentRow({ document, highlighted = false, onChanged, onRemoved }) {
  const [busy, setBusy] = useState(null) // 'download' | 'reindex' | 'delete'
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState(null)
  const deleteRef = useRef(null)
  const cancelRef = useRef(null)
  const wasConfirming = useRef(false)
  const status = statusInfo(document)

  // Keyboard and screen-reader users: move focus into the confirmation when it opens
  // (Cancel, the safe choice) and back to the Delete button when it closes.
  useEffect(() => {
    if (confirming) cancelRef.current?.focus()
    else if (wasConfirming.current) deleteRef.current?.focus()
    wasConfirming.current = confirming
  }, [confirming])
  const name = displayName(document)
  const owner = Boolean(document.is_owner)
  const selection = useSelection()
  const selected = selection.isSelected(document.id)
  // Only indexed documents can be asked about (Laravel refuses others with 409). A ready
  // document that is being re-indexed still answers from its previous index.
  const askable = document.status === 'ready'
  const [limitHit, setLimitHit] = useState(false)
  const toggleSelected = () => setLimitHit(!selection.toggle(document))
  const catalog = catalogLine(document)
  const type = materialTypeLabel(document.material_type)

  async function act(kind, action) {
    setBusy(kind)
    setError(null)
    try {
      await action()
    } catch (apiError) {
      // A 404 on reindex/delete means the document is gone (deleted in another tab). A 404 on
      // download can also mean "the document exists but its PDF file is missing": show that.
      if (apiError?.status === 404 && kind !== 'download') {
        onRemoved?.(document.id)
        return
      }
      setError(apiError.message)
      if (apiError?.status === 409) onChanged?.() // someone else started it: show the current state
    } finally {
      setBusy(null)
    }
  }

  const download = () => act('download', async () => {
    const { blob, filename } = await downloadDocument(document.id)
    saveFile(blob, filename || document.original_name || 'document.pdf')
  })

  const reindex = () => act('reindex', async () => {
    await reindexDocument(document.id)
    onChanged?.()
  })

  const remove = () => act('delete', async () => {
    await deleteDocument(document.id)
    setConfirming(false)
    onRemoved?.(document.id)
  })

  return (
    <li className={`doc-row${highlighted ? ' highlight' : ''}`}>
      <div className="doc-select">
        <input type="checkbox" id={`select-${document.id}`} checked={selected} disabled={!askable && !selected}
          onChange={toggleSelected} aria-describedby={askable ? undefined : `select-${document.id}-why`} />
        <label htmlFor={`select-${document.id}`} className="visually-hidden">Select “{name}” for the AI assistant</label>
      </div>
      <div className="doc-main">
        <span className="doc-name">{name}</span>
        {document.title && <span className="muted"> · {document.original_name}</span>}
        {catalog && <div className="small">{catalog}</div>}
        {(document.topic || type) && (
          <div className="small">
            {type && <span className="chip">{type}</span>}
            {document.topic && <span> {document.topic}</span>}
          </div>
        )}
        <div className="muted small">
          {formatBytes(document.size_bytes)}
          {owner
            ? <> · <span className={`badge ${document.visibility === 'private' ? 'idle' : 'ok'}`}>{document.visibility === 'private' ? 'Private' : 'Shared'}</span></>
            : <> · Shared by {document.uploader?.name ?? 'a former student'}</>}
        </div>
        <div>
          <span className={`badge ${status.tone}`}>{status.label}</span>
          {status.detail && <span className="small"> {status.detail}</span>}
        </div>
      </div>

      <div className="actions">
        {owner && canReindex(document) && (
          <button type="button" className="secondary" onClick={reindex} disabled={busy !== null}>
            {busy === 'reindex' ? 'Starting…' : reindexLabel(document)}
          </button>
        )}
        <button type="button" className="secondary" onClick={download} disabled={busy !== null}>
          {busy === 'download' ? 'Downloading…' : 'Download'}
        </button>
        {owner && !confirming && (
          <button ref={deleteRef} type="button" className="secondary danger" onClick={() => setConfirming(true)} disabled={busy !== null}>
            Delete
          </button>
        )}
      </div>

      {confirming && (
        <div className="confirm" role="alertdialog" aria-label={`Delete ${name}?`}>
          <p>
            Delete “{name}”? The PDF and its search index will be deleted. This can’t be undone.
          </p>
          <p className="small">
            Questions you already asked about it stay in your history: their answers are kept as written and may still
            quote this document, but its passages, page references and citation details are removed. Questions about it
            that are still waiting for an answer will fail.
          </p>
          <div className="actions">
            <button type="button" className="danger" onClick={remove} disabled={busy !== null}>
              {busy === 'delete' ? 'Deleting…' : 'Yes, delete'}
            </button>
            <button ref={cancelRef} type="button" className="secondary" onClick={() => setConfirming(false)} disabled={busy !== null}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {!askable && <span id={`select-${document.id}-why`} className="visually-hidden">Not available for questions until indexing has finished.</span>}
      {limitHit && <p className="error small" role="alert">You can select at most 20 materials for one question.</p>}
      {error && <p className="error small" role="alert">{error}</p>}
    </li>
  )
}
