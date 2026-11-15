import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { downloadDocument, getDocument } from '../api/documents.js'
import { catalogLine, displayName, materialTypeLabel } from '../documents/status.js'
import { saveFile } from '../documents/saveFile.js'
import PdfViewer from '../reader/PdfViewer.jsx'
import ReaderAssistant from '../reader/ReaderAssistant.jsx'

/** /materials/:id — read a material and study it with the assistant next to it. */
export default function ReaderPage() {
  const { id } = useParams()
  const [doc, setDoc] = useState(null)
  const [file, setFile] = useState(null) // { bytes, filename }
  const [error, setError] = useState(null)
  const [selection, setSelection] = useState({ text: '', page: null })
  const [page, setPage] = useState(1)
  const [panelOpen, setPanelOpen] = useState(true)
  const viewer = useRef(null)

  useEffect(() => {
    const controller = new AbortController()
    setDoc(null)
    setFile(null)
    setError(null)
    Promise.all([getDocument(id, { signal: controller.signal }), downloadDocument(id, { signal: controller.signal })])
      .then(async ([document, { blob, filename }]) => {
        setDoc(document)
        setFile({ bytes: await blob.arrayBuffer(), filename: filename || document.original_name })
      })
      .catch((e) => e?.name !== 'AbortError' && setError(e))
    return () => controller.abort()
  }, [id])

  if (error) {
    return (
      <main className="narrow-main">
        <p className="error" role="alert">{error.status === 404 ? 'This material is not available (it may have been deleted or made private).' : `Could not open the material: ${error.message}`}</p>
        <Link to="/library">Back to the library</Link>
      </main>
    )
  }

  return (
    <div className="reader">
      <div className="reader-head">
        <div>
          <p className="small"><Link to="/library">← Library</Link></p>
          <h1>{doc ? displayName(doc) : 'Opening…'}</h1>
          {doc && (
            <p className="small muted">
              {[catalogLine(doc), materialTypeLabel(doc.material_type), doc.topic, doc.is_owner ? 'uploaded by you' : `shared by ${doc.uploader?.name ?? 'a former student'}`].filter(Boolean).join(' · ')}
            </p>
          )}
        </div>
        <div className="actions">
          {file && <button type="button" className="secondary" onClick={() => saveFile(new Blob([file.bytes], { type: 'application/pdf' }), file.filename)}>Download</button>}
          <button type="button" className="secondary" onClick={() => setPanelOpen(!panelOpen)} aria-expanded={panelOpen}>
            {panelOpen ? 'Hide assistant' : 'Show assistant'}
          </button>
        </div>
      </div>
      {doc && doc.status !== 'ready' && <p className="notice">This material is still being indexed; the assistant can answer once it is ready.</p>}
      <div className={`reader-body${panelOpen ? '' : ' full'}`}>
        {file ? <PdfViewer ref={viewer} bytes={file.bytes} onSelect={setSelection} onPageChange={setPage} />
          : <div className="pdf-viewer"><p className="muted pdf-message" role="status"><span className="spinner" aria-hidden="true" /> Loading…</p></div>}
        {panelOpen && doc && (
          <ReaderAssistant documentId={id} selection={selection} currentPage={page}
            getPageText={(n) => viewer.current?.getPageText(n) ?? ''}
            onOpenPage={(source) => viewer.current?.goToPage(source.page_number)}
            onClearSelection={() => { window.getSelection?.()?.removeAllRanges(); setSelection({ text: '', page: null }) }} />
        )}
      </div>
    </div>
  )
}
