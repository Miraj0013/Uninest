import MaterialBrowser from '../documents/MaterialBrowser.jsx'
import UploadForm from '../documents/UploadForm.jsx'
import { useCatalog } from '../hooks/useCatalog.js'
import { useI18n } from '../i18n/I18nContext.jsx'

export { DOCUMENTS_POLL_MS, DOCUMENTS_RETRY_MS, nextDocumentsDelay } from '../documents/MaterialBrowser.jsx'

/** "My uploads" (/uploads): the upload panel on the left, your materials on the right. */
export default function DocumentsPage() {
  const catalog = useCatalog()
  const { t } = useI18n()
  return (
    <main className="container">
      <div className="page-head">
        <div>
          <h1>{t('uploads.heading')}</h1>
          <p className="muted">{t('uploads.intro')}</p>
        </div>
      </div>
      <div className="uploads">
        <MaterialBrowser scope="mine" catalog={catalog} listHeading={t('uploads.list')}
          emptyText={t('uploads.empty')}
          renderUpload={({ onUploaded }) => <UploadForm catalog={catalog} onUploaded={onUploaded} onCatalogChanged={catalog.reload} />} />
      </div>
    </main>
  )
}
