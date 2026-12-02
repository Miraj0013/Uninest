import { useEffect, useImperativeHandle, useRef, useState } from 'react'
import { askQuestion, listQuestions } from '../api/questions.js'
import QuestionView from '../assistant/QuestionView.jsx'
import ErrorMessage from '../components/ErrorMessage.jsx'
import { usePolling } from '../hooks/usePolling.js'
import { useI18n } from '../i18n/I18nContext.jsx'
import Icon from '../components/Icon.jsx'

/** Laravel accepts questions up to 1000 characters; quotes are shortened to leave room for the request. */
export const MAX_QUESTION_CHARS = 1000
const QUOTE_CHARS = 600
const quote = (text) => (text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS).trimEnd()}…` : text)

/**
 * The text sent to the AI service. It stays in English on purpose: the model and the retrieval
 * (MiniLM) work best in English, and quoting the passage lets search find the right page.
 */
export const BUILD = {
  explain: (s) => `Explain this passage from page ${s.page}: "${quote(s.text)}"`,
  solve: (s) => `How do I solve this, step by step (page ${s.page})? "${quote(s.text)}"`,
  terms: (s) => `What do the key terms in this passage mean (page ${s.page})? "${quote(s.text)}"`,
  ask: (s, draft) => `${draft} (about this passage from page ${s.page}: "${quote(s.text)}")`,
  notes: (page, text) => (text
    ? `Make short study notes on the main points of page ${page}, which begins: "${text.slice(0, 450)}…"`
    : `Make short study notes on the main points of page ${page}.`),
  explainPage: (page, text) => (text
    ? `Explain the main idea of page ${page}, which begins: "${text.slice(0, 450)}…"`
    : `Explain the main idea of page ${page}.`),
}

const idle = () => null

/**
 * The reader's study assistant, as a chat: your request (bubble) and the cited answer below it.
 * Answers come from this material only (the existing question API with document_ids: [id]).
 * The parent calls ref.current.run(kind) for popover actions and ref.current.focus() for "Ask".
 */
export default function ReaderAssistant({ documentId, selection, currentPage, getPageText, onOpenPage, onClearSelection, onClose, ref }) {
  const { t } = useI18n()
  const [tab, setTab] = useState('chat')
  const [thread, setThread] = useState([]) // [{ id, label }]
  const [draft, setDraft] = useState('')
  const [error, setError] = useState(null)
  const [sending, setSending] = useState(false)
  const inputRef = useRef(null)
  const endRef = useRef(null)
  const history = usePolling((signal) => listQuestions(1, { signal, documentId }), { key: `history-${documentId}`, nextDelay: idle })

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' }) // braces: newer browsers return a Promise here
  }, [thread])

  async function ask(question, label) {
    setSending(true)
    setError(null)
    setTab('chat')
    try {
      const created = await askQuestion({ documentIds: [Number(documentId)], question: question.slice(0, MAX_QUESTION_CHARS) })
      setThread((items) => [...items, { id: created.id, label }])
      setDraft('')
      onClearSelection?.()
      history.refresh()
    } catch (apiError) {
      setError(apiError.status === 429 ? t('ai.busy') : apiError.message)
    } finally {
      setSending(false)
    }
  }

  async function pageRequest(kind) {
    const text = (await getPageText(currentPage)) || ''
    ask(BUILD[kind](currentPage, text), t(kind === 'notes' ? 'ai.notes_page' : 'ai.explain_page', { n: currentPage }))
  }

  function run(kind) {
    if (!selection?.text) return
    const short = selection.text.length > 80 ? `${selection.text.slice(0, 80)}…` : selection.text
    ask(BUILD[kind](selection), `${t(`ai.${kind}`)}: “${short}”`)
  }

  useImperativeHandle(ref, () => ({ run, focus: () => inputRef.current?.focus() }))

  function send(event) {
    event.preventDefault()
    const text = draft.trim()
    if (!text) return
    ask(selection?.text ? BUILD.ask(selection, text) : text, text)
  }

  const past = history.data?.data ?? []
  return (
    <aside className="ai-panel" aria-label={t('ai.title')}>
      <div className="ai-head">
        <h2><span className="ai-spark" aria-hidden="true"><Icon name="sparkle" size={14} /></span>{t('ai.title')} <span className="badge busy">{t('ai.beta')}</span></h2>
        <div className="actions">
          <div className="segmented" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'chat'} onClick={() => setTab('chat')}>{t('ai.chat')}</button>
            <button type="button" role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>{t('ai.history')}</button>
          </div>
          {onClose && <button type="button" className="icon-btn ai-close" onClick={onClose} aria-label={t('reader.hide_ai')}><Icon name="close" size={16} /></button>}
        </div>
      </div>

      {tab === 'chat' ? (
        <div className="ai-scroll">
          {thread.length === 0 && (
            <div className="ai-welcome">
              <strong>{t('ai.welcome')}</strong>
              <ul><li>{t('ai.tip_select')}</li><li>{t('ai.tip_page')}</li><li>{t('ai.tip_ask')}</li></ul>
            </div>
          )}
          {thread.map((item) => (
            <div key={item.id} style={{ display: 'contents' }}>
              <div className="bubble-user">{item.label}</div>
              <QuestionView id={item.id} onOpenPage={onOpenPage} onFinished={() => history.refresh()} onAskAgain={(q) => ask(q.question, item.label)} />
            </div>
          ))}
          <div ref={endRef} />
        </div>
      ) : (
        <div className="ai-scroll">
          {past.length === 0 && <p className="muted small">{t('ai.no_history')}</p>}
          {past.map((q) => (
            <button key={q.id} type="button" className="history-item" onClick={() => { setThread([{ id: q.id, label: q.question }]); setTab('chat') }}>
              <span className="small">{q.question}</span>
              <span className={`badge ${q.status === 'answered' ? 'ok' : q.status === 'failed' ? 'error' : q.status === 'refused' ? 'idle' : 'busy'}`}>{t(`ai.status_${q.status}`)}</span>
            </button>
          ))}
        </div>
      )}

      {selection?.text && (
        <div className="quote-chip">
          <span aria-hidden="true">❝</span>
          <p><strong>{t('ai.selected_page', { n: selection.page })}</strong> {selection.text}</p>
          <button type="button" className="icon-btn" onClick={onClearSelection} aria-label={t('ai.clear_quote')}><Icon name="close" size={14} /></button>
        </div>
      )}
      <div className="quick">
        {selection?.text ? (
          <>
            <button type="button" disabled={sending} onClick={() => run('explain')}>{t('ai.explain')}</button>
            <button type="button" disabled={sending} onClick={() => run('solve')}>{t('ai.solve')}</button>
            <button type="button" disabled={sending} onClick={() => run('terms')}>{t('ai.terms')}</button>
          </>
        ) : (
          <>
            <button type="button" disabled={sending} onClick={() => pageRequest('notes')}>📝 {t('ai.notes_page', { n: currentPage })}</button>
            <button type="button" disabled={sending} onClick={() => pageRequest('explainPage')}>💡 {t('ai.explain_page', { n: currentPage })}</button>
          </>
        )}
      </div>
      <form className="ai-compose" onSubmit={send}>
        <ErrorMessage message={error} />
        <div className="box">
          <label htmlFor="reader-question" className="visually-hidden">{t('ai.ask_label')}</label>
          <textarea id="reader-question" ref={inputRef} rows={2} maxLength={MAX_QUESTION_CHARS} value={draft} onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) send(e) }}
            placeholder={selection?.text ? t('ai.ask_quote_placeholder') : t('ai.ask_placeholder')} />
          <button type="submit" className="send" disabled={sending || !draft.trim()} aria-label={t('ai.send')}>{sending ? <span className="spinner" aria-hidden="true" /> : <Icon name="send" size={16} />}</button>
        </div>
        <p className="ai-foot">{t('ai.footnote')}</p>
      </form>
    </aside>
  )
}
