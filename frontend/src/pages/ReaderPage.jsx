
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { downloadDocument, getDocument } from '../api/documents.js'
import { getHealth } from '../api/health.js'
import { catalogLine, displayName } from '../documents/status.js'
import { saveFile } from '../documents/saveFile.js'
import { useI18n } from '../i18n/I18nContext.jsx'
import { openPdf } from '../reader/loadPdf.js'
import PdfViewer from '../reader/PdfViewer.jsx'
import ReaderAssistant from '../reader/ReaderAssistant.jsx'
import ReaderSidebar from '../reader/ReaderSidebar.jsx'
import Icon from '../components/Icon.jsx'

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2]
const narrow = () => typeof window !== 'undefined' && window.matchMedia?.('(max-width: 64rem)').matches

/** /materials/:id — a full-screen PDF reader with thumbnails, search, zoom and the study assistant. */
export default function ReaderPage() {
  const { t, num } = useI18n()
  const { id } = useParams()
  const [meta, setMeta] = useState(null)
  const [file, setFile] = useState(null)
  const [doc, setDoc] = useState(null)
  const [error, setError] = useState(null)
  const [page, setPage] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [zoom, setZoom] = useState('width')
  const [side, setSide] = useState(narrow() ? null : 'thumbs')
  const [aiEnabled, setAiEnabled] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [selection, setSelection] = useState({ text: '', page: null })
  const viewer = useRef(null)
  const assistant = useRef(null)
  const shell = useRef(null)
  const texts = useRef(new Map())

  // Check whether the backend has AI features enabled.
  useEffect(() => {
    const controller = new AbortController()

    getHealth({ signal: controller.signal })
      .then((health) => {
        const enabled = health !== null && health.ai_service !== 'disabled'
        setAiEnabled(enabled)
        setAiOpen(enabled)
      })
      .catch((error) => {
        if (error?.name !== 'AbortError') {
          setAiEnabled(false)
          setAiOpen(false)
        }
      })

    return () => controller.abort()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setMeta(null)
    setFile(null)
    setDoc(null)
    setError(null)
    texts.current = new Map()

    Promise.all([
      getDocument(id, { signal: controller.signal }),
      downloadDocument(id, { signal: controller.signal }),
    ])
      .then(async ([document, { blob, filename }]) => {
        setMeta(document)
        setFile({
          bytes: await blob.arrayBuffer(),
          filename: filename || document.original_name,
        })
      })
      .catch((e) => e?.name !== 'AbortError' && setError(e))

    return () => controller.abort()
  }, [id])

  useEffect(() => {
    if (!file) return undefined

    let cancelled = false
    let opened = null

    openPdf(file.bytes.slice(0))
      .then(async ({ pdfjs, pdf }) => {
        opened = pdf
        const first = (await pdf.getPage(1)).getViewport({ scale: 1 })

        if (!cancelled) {
          setDoc({
            pdfjs,
            pdf,
            base: { width: first.width, height: first.height },
          })
        }
      })
      .catch((e) => !cancelled && setError({ message: e?.message ?? '' }))

    return () => {
      cancelled = true
      opened?.destroy?.()
    }
  }, [file])

  useEffect(() => setPageInput(String(page)), [page])

  const getPageText = useCallback(async (n) => {
    if (!doc) return ''

    if (!texts.current.has(n)) {
      const content = await (await doc.pdf.getPage(n)).getTextContent()
      texts.current.set(
        n,
        content.items.map((item) => item.str ?? '').join(' ').replace(/\s+/g, ' ').trim()
      )
    }

    return texts.current.get(n)
  }, [doc])

  const goTo = (n) => {
    const target = Math.min(Math.max(1, n), doc?.pdf.numPages ?? 1)
    viewer.current?.goToPage(target)
    setPage(target)
  }

  const zoomStep = (dir) => {
    const current = typeof zoom === 'number' ? zoom : 1
    const index = ZOOMS.findIndex((z) => z >= current - 0.001)

    setZoom(
      ZOOMS[
        Math.min(
          ZOOMS.length - 1,
          Math.max(0, (index === -1 ? ZOOMS.length - 1 : index) + dir)
        )
      ]
    )
  }

  const clearSelection = () => {
    window.getSelection?.()?.removeAllRanges()
    setSelection({ text: '', page: null })
  }

  const popover = (kind) => {
    if (kind === 'copy') {
      navigator.clipboard?.writeText(selection.text).catch(() => {})
      return
    }

    if (!aiEnabled) return

    setAiOpen(true)

    if (kind === 'ask') {
      setTimeout(() => assistant.current?.focus(), 0)
      return
    }

    setTimeout(() => assistant.current?.run(kind), 0)
  }

  if (error && !doc) {
    return (
      <main className="page">
        <div className="container narrow">
          <p className="error" role="alert">
            {error.status === 404
              ? t('reader.gone')
              : t('reader.load_error', {
                  message: error.message || t('reader.open_failed'),
                })}
          </p>
          <Link to="/library">{t('reader.back')}</Link>
        </div>
      </main>
    )
  }

  const total = doc?.pdf.numPages ?? 0

  return (
    <main className="reader" ref={shell}>
      <div className="reader-bar">
        <div className="reader-title">
          <Link className="icon-btn" to="/library" aria-label={t('reader.back')}>
            <Icon name="back" />
          </Link>

          <span
            className={`file-icon ${meta?.material_type ?? ''}`}
            aria-hidden="true"
            style={{ width: 26, height: 32, fontSize: '0.52rem' }}
          >
            PDF
          </span>

          <div style={{ minWidth: 0 }}>
            <h1 style={{ fontSize: '0.98rem', margin: 0 }}>
              <strong>{meta ? displayName(meta) : t('reader.opening')}</strong>
            </h1>

            {meta && (
              <span className="sub">
                {[
                  catalogLine(meta),
                  meta.is_owner
                    ? t('reader.yours')
                    : t('reader.shared_by', {
                        name: meta.uploader?.name ?? t('common.former_student'),
                      }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            )}
          </div>
        </div>

        <div className="reader-nav">
          <button
            type="button"
            className="icon-btn"
            onClick={() => goTo(page - 1)}
            disabled={!doc || page <= 1}
            aria-label={t('reader.prev')}
          >
            <Icon name="left" />
          </button>

          <form
            className="page-input"
            onSubmit={(e) => {
              e.preventDefault()
              goTo(Number(pageInput) || page)
            }}
          >
            <label htmlFor="page-number" className="visually-hidden">
              {t('reader.page_number')}
            </label>
            <input
              id="page-number"
              inputMode="numeric"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value.replace(/[^0-9]/g, ''))}
              disabled={!doc}
            />
            <span>/ {num(total || '–')}</span>
          </form>

          <span className="visually-hidden" role="status">
            {doc ? t('reader.page_of', { page, total }) : ''}
          </span>

          <button
            type="button"
            className="icon-btn"
            onClick={() => goTo(page + 1)}
            disabled={!doc || page >= total}
            aria-label={t('reader.next')}
          >
            <Icon name="right" />
          </button>

          <span className="tool-sep" />

          <button
            type="button"
            className="icon-btn"
            onClick={() => zoomStep(-1)}
            disabled={!doc}
            aria-label={t('reader.zoom_out')}
          >
            <Icon name="minus" />
          </button>

          <label htmlFor="zoom" className="visually-hidden">
            {t('reader.zoom')}
          </label>

          <select
            id="zoom"
            className="zoom-select"
            value={String(zoom)}
            onChange={(e) =>
              setZoom(
                e.target.value === 'width' || e.target.value === 'page'
                  ? e.target.value
                  : Number(e.target.value)
              )
            }
          >
            <option value="width">{t('reader.fit_width')}</option>
            <option value="page">{t('reader.fit_page')}</option>
            {ZOOMS.map((z) => (
              <option key={z} value={String(z)}>
                {num(Math.round(z * 100))}%
              </option>
            ))}
          </select>

          <button
            type="button"
            className="icon-btn"
            onClick={() => zoomStep(1)}
            disabled={!doc}
            aria-label={t('reader.zoom_in')}
          >
            <Icon name="plus" />
          </button>
        </div>

        <div className="reader-tools">
          <button
            type="button"
            className={`icon-btn${side === 'thumbs' ? ' active' : ''}`}
            onClick={() => setSide(side === 'thumbs' ? null : 'thumbs')}
            aria-pressed={side === 'thumbs'}
            aria-label={t('reader.thumbnails')}
            title={t('reader.thumbnails')}
          >
            <Icon name="grid" />
          </button>

          <button
            type="button"
            className={`icon-btn${side === 'find' ? ' active' : ''}`}
            onClick={() => setSide(side === 'find' ? null : 'find')}
            aria-pressed={side === 'find'}
            aria-label={t('reader.find')}
            title={t('reader.find')}
          >
            <Icon name="search" />
          </button>

          <button
            type="button"
            className="icon-btn"
            disabled={!file}
            onClick={() =>
              saveFile(new Blob([file.bytes], { type: 'application/pdf' }), file.filename)
            }
            aria-label={t('reader.download')}
            title={t('reader.download')}
          >
            <Icon name="download" />
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() =>
              document.fullscreenElement
                ? document.exitFullscreen?.()
                : shell.current?.requestFullscreen?.()
            }
            aria-label={t('reader.fullscreen')}
            title={t('reader.fullscreen')}
          >
            <Icon name="expand" />
          </button>

          {aiEnabled && (
            <>
              <span className="tool-sep" />
              <button
                type="button"
                className={aiOpen ? 'sm' : 'secondary sm'}
                onClick={() => setAiOpen(!aiOpen)}
                aria-pressed={aiOpen}
              >
                <Icon name="sparkle" size={16} />
                {aiOpen ? t('reader.hide_ai') : t('reader.show_ai')}
              </button>
            </>
          )}
        </div>
      </div>

      <div className="reader-body">
        {side ? (
          <ReaderSidebar
            doc={doc}
            tab={side}
            onTab={setSide}
            current={page}
            onGo={goTo}
            getPageText={getPageText}
          />
        ) : (
          <span />
        )}

        <PdfViewer
          ref={viewer}
          doc={doc}
          zoom={zoom}
          onPageChange={setPage}
          onSelect={setSelection}
        >
          {selection.text && selection.x !== undefined && (
            <div
              className="sel-pop"
              style={{ left: selection.x, top: selection.y }}
              onMouseDown={(e) => e.preventDefault()}
              role="toolbar"
              aria-label={t('reader.selection_tools')}
            >
              {aiEnabled && (
                <>
                  <button type="button" onClick={() => popover('explain')}>
                    {t('ai.explain')}
                  </button>
                  <button type="button" onClick={() => popover('solve')}>
                    {t('ai.solve')}
                  </button>
                  <button type="button" onClick={() => popover('terms')}>
                    {t('ai.terms')}
                  </button>
                  <button type="button" onClick={() => popover('ask')}>
                    {t('ai.ask')}
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => popover('copy')}
                aria-label={t('reader.copy')}
              >
                <Icon name="copy" size={15} />
              </button>
            </div>
          )}
        </PdfViewer>

        {aiEnabled && aiOpen && meta ? (
          <ReaderAssistant
            ref={assistant}
            documentId={id}
            selection={selection}
            currentPage={page}
            getPageText={getPageText}
            onOpenPage={(source) => goTo(source.page_number)}
            onClearSelection={clearSelection}
            onClose={() => setAiOpen(false)}
          />
        ) : (
          <span />
        )}
      </div>

      {meta && ['queued', 'indexing'].includes(meta.status) && (
        <p className="notice" style={{ margin: 0 }}>
          {t('reader.indexing')}
        </p>
      )}
    </main>
  )
}
