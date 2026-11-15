import { useEffect, useImperativeHandle, useRef, useState } from 'react'
import { openPdf } from './loadPdf.js'

const ZOOMS = [0.75, 1, 1.25, 1.5, 2]

/**
 * Renders a PDF page by page (canvas + a transparent PDF.js text layer, so text can be selected).
 * Pages are drawn only when they come near the screen. Reports:
 * - onSelect({ text, page }) when the user selects text in a page (text '' when the selection is cleared);
 * - onPageChange(page) for the page currently in view.
 * The parent can call ref.current.goToPage(n).
 */
export default function PdfViewer({ bytes, onSelect, onPageChange, ref }) {
  const [state, setState] = useState({ status: 'loading' })
  const [zoom, setZoom] = useState(1)
  const [width, setWidth] = useState(0)
  const scrollRef = useRef(null)
  const [current, setCurrent] = useState(1)

  useEffect(() => {
    let cancelled = false
    let opened = null
    setState({ status: 'loading' })
    openPdf(bytes.slice(0)) // PDF.js takes ownership of the buffer it is given
      .then(async ({ pdfjs, pdf }) => {
        opened = pdf
        const first = await pdf.getPage(1)
        const base = first.getViewport({ scale: 1 })
        if (!cancelled) setState({ status: 'ready', pdfjs, pdf, base: { width: base.width, height: base.height } })
      })
      .catch((error) => !cancelled && setState({ status: 'error', message: error?.message ?? 'This PDF could not be opened.' }))
    return () => {
      cancelled = true
      opened?.destroy?.()
    }
  }, [bytes])

  // Fit the page width to the viewer.
  useEffect(() => {
    const element = scrollRef.current
    if (!element) return undefined
    const measure = () => setWidth(element.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [state.status])

  useImperativeHandle(ref, () => ({
    goToPage(page) {
      scrollRef.current?.querySelector(`[data-page="${page}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    },
    /** The plain text of one page ('' if the PDF isn't open yet). */
    async getPageText(page) {
      if (state.status !== 'ready') return ''
      const content = await (await state.pdf.getPage(page)).getTextContent()
      return content.items.map((item) => item.str ?? '').join(' ').replace(/\s+/g, ' ').trim()
    },
  }), [state])

  // Which page is in view: the one crossing the upper third of the viewer.
  function handleScroll() {
    const element = scrollRef.current
    if (!element) return
    const line = element.getBoundingClientRect().top + element.clientHeight / 3
    for (const page of element.querySelectorAll('[data-page]')) {
      const box = page.getBoundingClientRect()
      if (box.top <= line && box.bottom >= line) {
        const number = Number(page.dataset.page)
        if (number !== current) {
          setCurrent(number)
          onPageChange?.(number)
        }
        break
      }
    }
  }

  function handleMouseUp() {
    const selection = window.getSelection?.()
    const text = selection?.toString().replace(/\s+/g, ' ').trim() ?? ''
    const node = selection?.anchorNode
    const pageElement = (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.('[data-page]')
    if (text && pageElement && scrollRef.current?.contains(pageElement)) onSelect?.({ text, page: Number(pageElement.dataset.page) })
    else if (!text) onSelect?.({ text: '', page: null })
  }

  const scale = state.status === 'ready' && width > 0 ? ((width - 32) / state.base.width) * zoom : 0
  return (
    <div className="pdf-viewer">
      <div className="pdf-toolbar">
        <span className="small">{state.status === 'ready' ? `Page ${current} of ${state.pdf.numPages}` : ' '}</span>
        <span className="actions">
          <button type="button" className="secondary small-btn" onClick={() => setZoom(ZOOMS[Math.max(0, ZOOMS.indexOf(zoom) - 1)])} disabled={zoom === ZOOMS[0]} aria-label="Zoom out">−</button>
          <span className="small">{Math.round(zoom * 100)}%</span>
          <button type="button" className="secondary small-btn" onClick={() => setZoom(ZOOMS[Math.min(ZOOMS.length - 1, ZOOMS.indexOf(zoom) + 1)])} disabled={zoom === ZOOMS[ZOOMS.length - 1]} aria-label="Zoom in">+</button>
        </span>
      </div>
      <div className="pdf-scroll" ref={scrollRef} onScroll={handleScroll} onMouseUp={handleMouseUp} onKeyUp={handleMouseUp} tabIndex={0} aria-label="Document pages">
        {state.status === 'loading' && <p className="muted pdf-message" role="status"><span className="spinner" aria-hidden="true" /> Opening the PDF…</p>}
        {state.status === 'error' && <p className="error pdf-message" role="alert">{state.message}</p>}
        {state.status === 'ready' && scale > 0 && Array.from({ length: state.pdf.numPages }, (_, i) => (
          <PdfPage key={i + 1} pdfjs={state.pdfjs} pdf={state.pdf} number={i + 1} scale={scale} base={state.base} />
        ))}
      </div>
    </div>
  )
}

function PdfPage({ pdfjs, pdf, number, scale, base }) {
  const outerRef = useRef(null)
  const innerRef = useRef(null)
  const [near, setNear] = useState(number <= 2)

  useEffect(() => {
    if (near || typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return undefined
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setNear(true)
    }, { rootMargin: '800px 0px' })
    observer.observe(outerRef.current)
    return () => observer.disconnect()
  }, [near])

  useEffect(() => {
    if (!near) return undefined
    let cancelled = false
    let renderTask = null
    let textLayer = null
    const holder = innerRef.current
    ;(async () => {
      const page = await pdf.getPage(number)
      if (cancelled) return
      const viewport = page.getViewport({ scale })
      const ratio = window.devicePixelRatio || 1
      const canvas = document.createElement('canvas')
      canvas.width = Math.floor(viewport.width * ratio)
      canvas.height = Math.floor(viewport.height * ratio)
      canvas.style.width = `${viewport.width}px`
      canvas.style.height = `${viewport.height}px`
      const text = document.createElement('div')
      text.className = 'textLayer'
      holder.replaceChildren(canvas, text)
      holder.style.setProperty('--scale-factor', String(scale))
      renderTask = page.render({ canvasContext: canvas.getContext('2d'), viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined })
      await renderTask.promise
      if (cancelled) return
      textLayer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport })
      await textLayer.render()
    })().catch((error) => {
      if (!cancelled && error?.name !== 'RenderingCancelledException') holder.textContent = `Page ${number} could not be drawn.`
    })
    return () => {
      cancelled = true
      renderTask?.cancel()
      textLayer?.cancel()
    }
  }, [near, scale, pdf, pdfjs, number])

  return (
    <div className="pdf-page" data-page={number} ref={outerRef} style={{ width: base.width * scale, height: base.height * scale }}>
      <div className="pdf-page-inner" ref={innerRef} />
      <span className="pdf-page-number" aria-hidden="true">{number}</span>
    </div>
  )
}
