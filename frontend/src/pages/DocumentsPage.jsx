import MaterialBrowser from '../documents/MaterialBrowser.jsx'
import UploadForm from '../documents/UploadForm.jsx'
import { useCatalog } from '../hooks/useCatalog.js'

export { DOCUMENTS_POLL_MS, DOCUMENTS_RETRY_MS, nextDocumentsDelay } from '../documents/MaterialBrowser.jsx'

/** "My uploads" (/uploads): your own materials, shared or private, with the upload form. */
export default function DocumentsPage() {
  const catalog = useCatalog()
  return (
    <main>
      <h1>My uploads</h1>
      <p className="muted page-intro">Share slides, notes and handouts with your classmates, or keep them private. Open any ready material to read it with the study assistant.</p>
      <MaterialBrowser scope="mine" catalog={catalog} listHeading="Your uploads"
        emptyText="You haven't uploaded anything yet. Upload a PDF to share it or keep it for yourself."
        renderUpload={({ onUploaded }) => <UploadForm catalog={catalog} onUploaded={onUploaded} />} />
    </main>
  )
}
