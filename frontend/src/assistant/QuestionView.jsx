import { useEffect, useRef, useState } from 'react'
import { getQuestion } from '../api/questions.js'
import { openPdfAtPage } from '../documents/openPdf.js'
import { usePolling } from '../hooks/usePolling.js'
import { isFinished, REFUSAL_HINTS, splitAnswer } from './citations.js'

/** Taking longer than this: say so, and poll more slowly (but never stop by ourselves). */
export const SLOW_AFTER_MS = 6 * 60_000

/** 2 s for the first 30 s, then 5 s, then 15 s after 6 minutes; stop on a final status or a 401/404. */
export function nextQuestionDelay({ data, error }) {
  if (error) return error.status === 401 || error.status === 404 ? null : 5_000
  if (isFinished(data)) return null
  const elapsed = Date.now() - Date.parse(data?.created_at ?? '')
  if (!(elapsed >= 30_000)) return 2_000
  return elapsed < SLOW_AFTER_MS ? 5_000 : 15_000
}

const documentName = (d) => d.title || d.original_name
const sourceId = (questionId, label) => `q${questionId}-${label}`

/**
 * "Open page N" for a source or citation whose document is still available. Inside the reader
 * (`onOpenPage` given) it scrolls the open PDF; elsewhere it opens the PDF in a new tab.
 */
function OpenPage({ source, onOpenPage }) {
  const [state, setState] = useState(null) // null | 'opening' | error message
  if (!source.document_id) return null
  if (onOpenPage) {
    return <>{' '}<button type="button" className="link-button small" onClick={() => onOpenPage(source)}>Go to page {source.page_number}</button></>
  }
  const open = async () => {
    setState('opening')
    try {
      await openPdfAtPage(source.document_id, source.page_number)
      setState(null)
    } catch (error) {
      setState(error?.message || 'Could not open the file.')
    }
  }
  return (
    <>
      {' '}<button type="button" className="link-button small" onClick={open} disabled={state === 'opening'}>
        {state === 'opening' ? 'Opening…' : `Open page ${source.page_number}`}
      </button>
      {state && state !== 'opening' && <span className="error small" role="alert"> {state}</span>}
    </>
  )
}

/** One question: polls until it is answered, refused or failed, then shows the result. */
export default function QuestionView({ id, onFinished, onAskAgain, onOpenPage }) {
  const { data: question, error, loading } = usePolling((signal) => getQuestion(id, { signal }), { key: id, nextDelay: nextQuestionDelay })
  const reported = useRef(false)

  useEffect(() => {
    if (isFinished(question) && !reported.current) {
      reported.current = true
      onFinished?.(question)
    }
  }, [question, onFinished])

  if (question === undefined) {
    if (error?.status === 404) return <section className="card"><p className="error" role="alert">This question no longer exists.</p></section>
    if (error) return <section className="card"><p className="error" role="alert">Could not load the question: {error.message}</p></section>
    return loading ? <section className="card"><p className="muted" role="status">Loading…</p></section> : null
  }

  // Withheld = the model saw passages but gave no usable answer: show those passages openly,
  // so the student can still read what was found instead of hitting a dead end.
  const withheld = question.status === 'refused' && question.refusal_reason !== 'no_relevant_sources'
    && question.sources.some((s) => s.label)
  const slow = !isFinished(question) && Date.now() - Date.parse(question.created_at) >= SLOW_AFTER_MS
  return (
    <section className="card answer" aria-labelledby={`q${id}-heading`}>
      <h2 id={`q${id}-heading`}>{question.question}</h2>
      <p className="small muted">
        Asked about: {question.documents.map((d, i) => (
          <span key={i}>{i > 0 && ', '}{d.deleted ? <em>a material that is no longer available</em> : documentName(d)}</span>
        ))}
      </p>

      {error && <p className="error small" role="alert">Connection problem, retrying… ({error.message})</p>}

      {!isFinished(question) && (
        <div role="status" aria-live="polite">
          <p><span className="spinner" aria-hidden="true" /> {question.status === 'queued' ? 'Waiting in line…' : 'Thinking… answers can take a minute or two.'}</p>
          {slow && <p className="notice">This is taking longer than expected. You can leave this page; the answer will appear in your history.</p>}
        </div>
      )}

      {question.status === 'failed' && (
        <div role="alert">
          <p className="error">{question.error_message ?? 'The question could not be answered.'}</p>
          <button type="button" className="secondary" onClick={() => onAskAgain?.(question)}>Ask again</button>
        </div>
      )}

      {question.status === 'refused' && (
        <div aria-live="polite">
          <p className="answer-text">{question.answer}</p>
          {REFUSAL_HINTS[question.refusal_reason] && <p className="muted">{REFUSAL_HINTS[question.refusal_reason]}</p>}
        </div>
      )}

      {question.status === 'answered' && <AnswerBody question={question} onOpenPage={onOpenPage} />}

      {isFinished(question) && question.sources.length > 0 && (
        <details className="sources" open={withheld}>
          <summary>{withheld ? 'Passages that may help' : 'Passages found in the selected materials'} ({question.sources.length})</summary>
          <ol>
            {question.sources.map((s) => (
              <li key={`${s.rank}-${s.label}`} id={s.label ? sourceId(id, s.label) : undefined}>
                <strong>{s.label ?? 'Not shown to the assistant'}</strong> {documentName(s)}, page {s.page_number}<OpenPage source={s} onOpenPage={onOpenPage} />
                <blockquote>{s.text}</blockquote>
              </li>
            ))}
          </ol>
        </details>
      )}
      {question.sources_redacted && <p className="small muted">Some sources are no longer available to you.</p>}
    </section>
  )
}

function AnswerBody({ question, onOpenPage }) {
  const byLabel = Object.fromEntries(question.citations.map((c) => [c.label, c]))
  return (
    <div aria-live="polite">
      <p className="answer-text">
        {splitAnswer(question.answer).map((part, i) => (part.labels
          ? <span key={i}>[{part.labels.map((label, j) => (
            <span key={label}>{j > 0 && ', '}{byLabel[label] && !byLabel[label].source_deleted
              ? <a href={`#${sourceId(question.id, label)}`}>{label}</a>
              : label}</span>
          ))}]</span>
          : <span key={i}>{part.text}</span>))}
      </p>
      {question.truncated && <p className="small muted">The answer was cut off because it reached the length limit.</p>}
      <h3>Sources</h3>
      <ol className="citations">
        {question.citations.map((c) => (
          <li key={c.label}>
            <strong>{c.label}</strong>{' '}
            {c.source_deleted ? <em>source no longer available</em> : <>{documentName(c)}, page {c.page_number}<OpenPage source={c} onOpenPage={onOpenPage} /></>}
          </li>
        ))}
      </ol>
      {question.invalid_citations.length > 0 && (
        <p className="notice small">The answer also mentions {question.invalid_citations.join(', ')}, which {question.invalid_citations.length === 1 ? 'was' : 'were'} not among the passages it was given. Treat those parts with care.</p>
      )}
      <p className="small muted">{question.citation_note}</p>
    </div>
  )
}
