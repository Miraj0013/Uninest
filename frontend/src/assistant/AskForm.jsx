import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { getDocument } from '../api/documents.js'
import { askQuestion } from '../api/questions.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import { displayName } from '../documents/status.js'
import { useSelection } from '../selection/SelectionContext.jsx'

export const MAX_QUESTION_CHARS = 1000 // Laravel's uninest.max_question_chars

/**
 * The selected materials and the question box. Laravel checks everything again (access,
 * readiness, limits); this form turns its answers into plain messages and fixes the
 * selection where it can.
 */
export default function AskForm({ onAsked, prefill = null }) {
  const selection = useSelection()
  const [question, setQuestion] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  const questionRef = useRef(null)

  useEffect(() => {
    if (prefill) {
      setQuestion(prefill.text)
      questionRef.current?.focus()
    }
  }, [prefill])

  const selected = [...selection.selected.values()]

  async function submit(event) {
    event.preventDefault()
    if (submitting) return
    setError(null)
    if (selected.length === 0) {
      setError('Select at least one material first.')
      return
    }
    if (question.trim() === '') {
      setError('Type a question first.')
      questionRef.current?.focus()
      return
    }

    setSubmitting(true)
    try {
      const asked = await askQuestion({ documentIds: selected.map((d) => d.id), question: question.trim() })
      setQuestion('')
      onAsked?.(asked)
    } catch (apiError) {
      setError(await explain(apiError))
    } finally {
      setSubmitting(false)
    }
  }

  async function explain(apiError) {
    const notReady = apiError?.data?.not_ready_document_ids
    if (apiError.status === 409 && Array.isArray(notReady)) {
      notReady.forEach((id) => selection.remove(id))
      return `${notReady.length === 1 ? 'One selected material is' : `${notReady.length} selected materials are`} not ready yet and ${notReady.length === 1 ? 'was' : 'were'} removed from your selection. Ask again, or wait until indexing has finished.`
    }
    if (apiError.status === 404) {
      // Laravel's 404 doesn't say which one: check each selected material and drop those that are gone.
      let removed = 0
      await Promise.all(selected.map(async (d) => {
        try {
          await getDocument(d.id)
        } catch (error) {
          if (error?.status === 404) {
            selection.remove(d.id)
            removed += 1
          }
        }
      }))
      return removed > 0
        ? `${removed === 1 ? 'One selected material is' : `${removed} selected materials are`} no longer available and ${removed === 1 ? 'was' : 'were'} removed from your selection. Check the list and ask again.`
        : 'A selected material is no longer available. Please check your selection.'
    }
    if (apiError.status === 422) return apiError.fieldError('question') ?? apiError.fieldError('document_ids') ?? apiError.message
    return apiError.message // 409 (2 questions waiting), 429, 503, network
  }

  return (
    <section className="card" aria-labelledby="ask-heading">
      <h2 id="ask-heading">Ask about your selected materials</h2>
      {selected.length === 0 ? (
        <p className="muted">
          No materials selected yet. Tick the materials you want to ask about in{' '}
          <Link to="/">My materials</Link> or <Link to="/explore">Explore materials</Link>.
        </p>
      ) : (
        <ul className="chips" aria-label="Selected materials">
          {selected.map((d) => (
            <li key={d.id} className="chip">
              {displayName(d)}{' '}
              <button type="button" className="chip-remove" aria-label={`Remove ${displayName(d)}`} onClick={() => selection.remove(d.id)}>×</button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="question-text">Your question</label>
          <textarea id="question-text" ref={questionRef} rows={3} maxLength={MAX_QUESTION_CHARS} value={question}
            onChange={(event) => setQuestion(event.target.value)} aria-describedby="question-count" />
          <span id="question-count" className="small muted">{question.length} / {MAX_QUESTION_CHARS}</span>
        </div>
        <ErrorMessage message={error} />
        <button type="submit" disabled={submitting}>{submitting ? 'Sending…' : 'Ask'}</button>
      </form>
    </section>
  )
}
