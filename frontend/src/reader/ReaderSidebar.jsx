import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n/I18nContext.jsx'

/** Left panel of the reader: page thumbnails, or search results across all pages. */
export default function ReaderSidebar({ doc, tab, onTab, current, onGo, getPageText }) {
  const { t } = useI18n()
  return (
    <aside className="reader-side" aria-label={t('reader.sidebar')}>
      <div className="side-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'thumbs'} onClick={() => onTab('thumbs')}>{t('reader.thumbnails')}</button>
        <button type="button" role="tab" aria-selected={tab === 'find'} onClick={() => onTab('find')}>{t('reader.find')}</button>
      </div>
      {tab === 'thumbs'
        ? <Thumbnails doc={doc} current={current} onGo={onGo} />
        : <Find pages={doc?.pdf.numPages ?? 0} getPageText={getPageText} onGo={onGo} />}
    </aside>
  )
}

function Thumbnails({ doc, current, onGo }) {
  const { t, num } = useI18n()
  const listRef = useRef(null)
  useEffect(() => {
    listRef.current?.querySelector(`[data-thumb="${current}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [current])
  if (!doc) return <div className="thumbs" />
  return (
    <div className="thumbs" ref={listRef}>
      {Array.from({ length: doc.pdf.numPages }, (_, i) => (
        <button key={i + 1} type="button" className="thumb" data-thumb={i + 1} aria-current={current === i + 1}
          onClick={() => onGo(i + 1)} aria-label={t('reader.go_page', { n: i + 1 })}>
          <Thumb doc={doc} number={i + 1} />
          {num(i + 1)}
        </button>
      ))}
    </div>
  )
}

/** A small page picture, drawn when it scrolls into view. */
function Thumb({ doc, number }) {
  const ref = useRef(null)
  const [visible, setVisible] = useState(number <= 6 || typeof IntersectionObserver === 'undefined')
  const [drawn, setDrawn] = useState(false)

  useEffect(() => {
    if (visible) return undefined
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setVisible(true), { rootMargin: '300px 0px' })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [visible])

  useEffect(() => {
    if (!visible) return undefined
    let cancelled = false
    let task = null
    doc.pdf.getPage(number).then((page) => {
      if (cancelled) return
      const viewport = page.getViewport({ scale: 150 / doc.base.width })
      const canvas = document.createElement('canvas')
      canvas.width = Math.floor(viewport.width)
      canvas.height = Math.floor(viewport.height)
      task = page.render({ canvasContext: canvas.getContext('2d'), viewport })
      return task.promise.then(() => {
        if (!cancelled && ref.current) {
          ref.current.replaceChildren(canvas)
          setDrawn(true)
        }
      })
    }).catch(() => {})
    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [visible, doc, number])

  // The canvas goes into its own holder that React never renders children into.
  return (
    <span style={{ width: '100%' }}>
      <span ref={ref} style={{ display: 'block' }} />
      {!drawn && <span className="thumb-blank" style={{ display: 'block' }} />}
    </span>
  )
}

/** Search every page's text; results show a snippet with the match highlighted. */
function Find({ pages, getPageText, onGo }) {
  const { t, num } = useI18n()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState(null)
  const [busy, setBusy] = useState(false)

  async function search(event) {
    event.preventDefault()
    const needle = query.trim().toLowerCase()
    if (!needle) return
    setBusy(true)
    const found = []
    for (let page = 1; page <= pages && found.length < 100; page += 1) {
      const text = await getPageText(page)
      const lower = text.toLowerCase()
      let at = lower.indexOf(needle)
      while (at !== -1 && found.length < 100) {
        found.push({ page, before: text.slice(Math.max(0, at - 40), at), match: text.slice(at, at + needle.length), after: text.slice(at + needle.length, at + needle.length + 60) })
        at = lower.indexOf(needle, at + needle.length)
      }
    }
    setResults(found)
    setBusy(false)
  }

  return (
    <>
      <form className="find-box" role="search" onSubmit={search}>
        <label htmlFor="pdf-find" className="visually-hidden">{t('reader.find_label')}</label>
        <div className="search-input" style={{ maxWidth: 'none' }}>
          <input id="pdf-find" type="search" placeholder={t('reader.find_placeholder')} value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
        </div>
        <p className="small muted" role="status" style={{ marginBottom: 0 }}>
          {busy ? t('reader.searching') : results ? t('reader.matches', { count: results.length }) : t('reader.find_hint')}
        </p>
      </form>
      <ul className="find-results">
        {results?.map((r, i) => (
          <li key={i}>
            <button type="button" onClick={() => onGo(r.page)}>
              <strong>{t('reader.page_n', { n: r.page })}</strong><br />…{r.before}<mark>{r.match}</mark>{r.after}…
            </button>
          </li>
        ))}
      </ul>
      {results && results.length >= 100 && <p className="small muted" style={{ padding: '0 0.75rem' }}>{t('reader.first_matches', { count: num(100) })}</p>}
    </>
  )
}
