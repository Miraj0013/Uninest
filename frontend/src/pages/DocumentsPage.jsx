import MaterialBrowser from '../documents/MaterialBrowser.jsx'
import UploadForm from '../documents/UploadForm.jsx'
import { useCatalog } from '../hooks/useCatalog.js'

export { DOCUMENTS_POLL_MS, DOCUMENTS_RETRY_MS, nextDocumentsDelay } from '../documents/MaterialBrowser.jsx'

/** "My materials" (/): your own uploads, shared or private, with the upload form. */
export default function DocumentsPage() {
  const catalog = useCatalog()
  return (
    <main>
      <h1>My materials</h1>
      <MaterialBrowser scope="mine" catalog={catalog} listHeading="Your uploads"
        emptyText="You haven't uploaded anything yet. Upload a PDF to share it or keep it for yourself."
        renderUpload={({ onUploaded }) => <UploadForm catalog={catalog} onUploaded={onUploaded} />} />
    </main>
  )
}
