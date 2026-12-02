import { useEffect, useImperativeHandle, useRef, useState } from 'react'
import { useI18n } from '../i18n/I18nContext.jsx'

/** CSS pixels per PDF point: "100 %" shows the page at its real printed size. */
export const CSS_UNITS = 96 / 72

/**
 * The page area of the reader. Draws each page (canvas + PDF.js text layer, so text can be
 * selected) only when it comes near the screen. `zoom` is 'width', 'page' or a number (1 = 100 %).
 * Reports onPageChange(page) and onSelect({ text, page, x, y }) where x/y place a popover inside
 * the scroll area ('' text = selection cleared). The parent can call ref.current.goToPage(n).
 */
export default function PdfViewer({ doc, zoom, onPageChange, onSelect, children, ref }) {
  const { t } = useI18n()
  const scrollRef = useRef(null)
  const [box, setBox] = useState({ width: 0, height: 0 })
  const currentRef = useRef(1)

  // Measure the viewer (fit-to-width / fit-to-page).
  useEffect(() => {
    const element = scrollRef.current
    if (!element) return undefined
    const measure = () => setBox({ width: element.clientWidth, height: element.clientHeight })
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useImperativeHandle(ref, () => ({
    goToPage(page) {
      scrollRef.current?.querySelector(`[data-page="${page}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    },
  }), [])

  // Which page is in view: the one crossing the upper third of the viewer.
  function handleScroll() {
    const element = scrollRef.current
    if (!element) return
    const line = element.getBoundingClientRect().top + element.clientHeight / 3
    for (const page of element.querySelectorAll('[data-page]')) {
      const rect = page.getBoundingClientRect()
      if (rect.top <= line && rect.bottom >= line) {
        const number = Number(page.dataset.page)
        if (number !== currentRef.current) {
          currentRef.current = number
          onPageChange?.(number)
        }
        break
      }
    }
  }

  function handleMouseUp(event) {
    if (event.target.closest?.('.sel-pop')) return // a click on the popover itself
    const selection = window.getSelection?.()
    const text = selection?.toString().replace(/\s+/g, ' ').trim() ?? ''
    const node = selection?.anchorNode
    const pageElement = (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.('[data-page]')
    const scroller = scrollRef.current
    if (!text || !pageElement || !scroller?.contains(pageElement)) {
      onSelect?.({ text: '', page: null })
      return
    }
    let x = scroller.clientWidth / 2
    let y = 40 + scroller.scrollTop
    const rect = selection.rangeCount ? selection.getRangeAt(0).getBoundingClientRect?.() : null
    if (rect && rect.width + rect.height > 0) {
      const outer = scroller.getBoundingClientRect()
      x = rect.left + rect.width / 2 - outer.left + scroller.scrollLeft
      y = rect.top - outer.top + scroller.scrollTop
    }
    onSelect?.({ text, page: Number(pageElement.dataset.page), x, y })
  }

  let scale = 0
  if (doc && box.width > 0) {
    const fitWidth = (box.width - 48) / doc.base.width
    const fitPage = Math.min(fitWidth, (box.height - 48) / doc.base.height)
    scale = zoom === 'width' ? fitWidth : zoom === 'page' ? fitPage : zoom * CSS_UNITS
  }
  return (
    <div className="pdf-scroll" ref={scrollRef} onScroll={handleScroll} onMouseUp={handleMouseUp} onKeyUp={handleMouseUp}
      tabIndex={0} aria-label={t('reader.pages_label')}>
      {!doc && <p className="pdf-message" role="status"><span className="spinner" aria-hidden="true" /> {t('reader.opening')}</p>}
      {doc && scale > 0 && Array.from({ length: doc.pdf.numPages }, (_, i) => (
        <PdfPage key={i + 1} doc={doc} number={i + 1} scale={scale} />
      ))}
      {children}
    </div>
  )
}

function PdfPage({ doc, number, scale }) {
  const { t } = useI18n()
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
    }, { rootMargin: '900px 0px' })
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
      const page = await doc.pdf.getPage(number)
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
      textLayer = new doc.pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport })
      await textLayer.render()
    })().catch((error) => {
      if (!cancelled && error?.name !== 'RenderingCancelledException') holder.textContent = t('reader.page_failed', { n: number })
    })
    return () => {
      cancelled = true
      renderTask?.cancel()
      textLayer?.cancel()
    }
  }, [near, scale, doc, number, t])

  return (
    <div className="pdf-page" data-page={number} ref={outerRef} style={{ width: doc.base.width * scale, height: doc.base.height * scale }}>
      <div className="pdf-page-inner" ref={innerRef} />
      <span className="pdf-page-number" aria-hidden="true">{number}</span>
    </div>
  )
}
