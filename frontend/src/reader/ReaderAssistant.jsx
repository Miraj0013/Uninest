import { useState } from 'react'
import { askQuestion, listQuestions } from '../api/questions.js'
import QuestionView from '../assistant/QuestionView.jsx'
import ErrorMessage from '../components/ErrorMessage.jsx'
import { usePolling } from '../hooks/usePolling.js'

/** Laravel accepts questions up to 1000 characters; quotes are shortened to leave room for the request. */
export const MAX_QUESTION_CHARS = 1000
const QUOTE_CHARS = 600
const quote = (text) => (text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS).trimEnd()}…` : text)

/** Ready-made requests about the selected text. */
export const SELECTION_ACTIONS = [
  { key: 'explain', label: 'Explain this', build: (s) => `Explain this passage from page ${s.page}: "${quote(s.text)}"` },
  { key: 'solve', label: 'How to solve it', build: (s) => `How do I solve this, step by step (page ${s.page})? "${quote(s.text)}"` },
  { key: 'terms', label: 'Key terms', build: (s) => `What do the key terms in this passage mean (page ${s.page})? "${quote(s.text)}"` },
]

const idle = () => null

/**
 * The reader's study assistant: ask about the selected text, the current page, or anything in
 * this material. Uses the existing question API (answers are queued and polled), limited to this
 * one material, and lists earlier questions about it.
 */
export default function ReaderAssistant({ documentId, selection, currentPage, getPageText, onOpenPage, onClearSelection }) {
  const [activeId, setActiveId] = useState(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState(null)
  const [sending, setSending] = useState(false)
  const history = usePolling((signal) => listQuestions(1, { signal, documentId }), { key: `history-${documentId}`, nextDelay: idle })

  async function ask(question) {
    setSending(true)
    setError(null)
    try {
      const created = await askQuestion({ documentIds: [Number(documentId)], question: question.slice(0, MAX_QUESTION_CHARS) })
      setActiveId(created.id)
      setDraft('')
      history.refresh()
    } catch (apiError) {
      setError(apiError.status === 429 ? 'You already have questions waiting. Please wait for an answer first.' : apiError.message)
    } finally {
      setSending(false)
    }
  }

  async function notesForPage() {
    const text = (await getPageText(currentPage)) || ''
    ask(text
      ? `Make short study notes on the main points of page ${currentPage}, which begins: "${text.slice(0, 450)}…"`
      : `Make short study notes on the main points of page ${currentPage}.`)
  }

  const questions = history.data?.data ?? []
  return (
    <aside className="assistant-panel" aria-label="Study assistant">
      <div className="assistant-head">
        <h2>Study assistant <span className="badge busy">beta</span></h2>
        <p className="small muted">Answers come only from this material and cite its pages.</p>
      </div>

      {selection?.text ? (
        <div className="selection-box">
          <div className="selection-label small">
            <strong>Selected on page {selection.page}</strong>
            <button type="button" className="link-button" onClick={onClearSelection}>Clear</button>
          </div>
          <blockquote className="small">{quote(selection.text)}</blockquote>
          <div className="actions">
            {SELECTION_ACTIONS.map((action) => (
              <button key={action.key} type="button" className="secondary small-btn" disabled={sending} onClick={() => ask(action.build(selection))}>
                {action.label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <p className="tip small">Tip: select text in the PDF with your mouse to ask about it.</p>
      )}

      <div className="actions">
        <button type="button" className="secondary small-btn" disabled={sending} onClick={notesForPage}>📝 Notes on page {currentPage}</button>
      </div>

      <form className="ask-box" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) ask(draft.trim()) }}>
        <label htmlFor="reader-question" className="visually-hidden">Ask about this material</label>
        <textarea id="reader-question" rows={3} maxLength={MAX_QUESTION_CHARS} value={draft} onChange={(e) => setDraft(e.target.value)}
          placeholder="Ask a specific question, e.g. “What is the formula for expected time?”" />
        <ErrorMessage message={error} />
        <button type="submit" disabled={sending || !draft.trim()}>{sending ? 'Sending…' : 'Ask'}</button>
      </form>

      {activeId && <QuestionView key={activeId} id={activeId} onOpenPage={onOpenPage} onFinished={() => history.refresh()} onAskAgain={(q) => ask(q.question)} />}

      {questions.length > 0 && (
        <section className="assistant-history">
          <h3 className="small">Your questions about this material</h3>
          <ul>
            {questions.map((q) => (
              <li key={q.id}>
                <button type="button" className={`history-item${q.id === activeId ? ' current' : ''}`} onClick={() => setActiveId(q.id)}>
                  <span className="history-question small">{q.question}</span>
                  <span className={`badge ${q.status === 'answered' ? 'ok' : q.status === 'failed' ? 'error' : q.status === 'refused' ? 'idle' : 'busy'}`}>
                    {{ queued: 'Waiting', answering: 'Thinking', answered: 'Answered', refused: 'No answer found', failed: 'Failed' }[q.status]}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="small muted">Longer chapter notes and summaries arrive with the next AI update.</p>
    </aside>
  )
}
