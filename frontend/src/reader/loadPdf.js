/**
 * PDF.js is large, so it is loaded only when a reader opens (Vite puts it in its own chunk),
 * together with its worker, which parses the PDF off the main thread.
 * Tests replace this module (jsdom can't draw PDFs).
 */
let libraryPromise = null

export function loadPdfjs() {
  libraryPromise ??= Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')])
    .then(([pdfjs, worker]) => {
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default
      return pdfjs
    })
  return libraryPromise
}

/** Open PDF bytes. Resolves with { pdfjs, pdf } (pdf.numPages, pdf.getPage(n), pdf.destroy()). */
export async function openPdf(bytes) {
  const pdfjs = await loadPdfjs()
  const pdf = await pdfjs.getDocument({ data: bytes }).promise
  return { pdfjs, pdf }
}
