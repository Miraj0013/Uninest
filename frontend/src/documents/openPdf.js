import { downloadDocument } from '../api/documents.js'

/**
 * Open a stored PDF in a new tab at `page` (the browser's PDF viewer understands #page=N).
 * The tab is opened BEFORE the download so the browser does not treat it as an unwanted
 * pop-up; it is closed again if the download fails. The file comes through the normal
 * Laravel download endpoint, so the usual permission checks apply.
 */
export async function openPdfAtPage(documentId, page) {
  const tab = window.open('', '_blank')
  try {
    const { blob } = await downloadDocument(documentId)
    const url = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }))
    const target = `${url}#page=${Number(page) || 1}`
    if (tab) tab.location.href = target
    else window.location.assign(target)
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000)
  } catch (error) {
    tab?.close()
    throw error
  }
}
