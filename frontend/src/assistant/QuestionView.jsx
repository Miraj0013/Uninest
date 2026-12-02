import { useEffect, useRef, useState } from 'react'
import { getQuestion } from '../api/questions.js'
import { openPdfAtPage } from '../documents/openPdf.js'
import { usePolling } from '../hooks/usePolling.js'
import { useI18n } from '../i18n/I18nContext.jsx'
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
  const { t } = useI18n()
  if (!source.document_id) return null
  if (onOpenPage) {
    return <>{' '}<button type="button" className="link-button small" onClick={() => onOpenPage(source)}>{t('answer.go_page', { n: source.page_number })}</button></>
  }
  const open = async () => {
    setState('opening')
    try {
      await openPdfAtPage(source.document_id, source.page_number)
      setState(null)
    } catch (error) {
      setState(error?.message || t('answer.open_failed'))
    }
  }
  return (
    <>
      {' '}<button type="button" className="link-button small" onClick={open} disabled={state === 'opening'}>
        {state === 'opening' ? t('answer.opening') : t('answer.open_page', { n: source.page_number })}
      </button>
      {state && state !== 'opening' && <span className="error small" role="alert"> {state}</span>}
    </>
  )
}

/** One question: polls until it is answered, refused or failed, then shows the result. */
export default function QuestionView({ id, onFinished, onAskAgain, onOpenPage }) {
  const { t, lang, num } = useI18n()
  const { data: question, error, loading } = usePolling((signal) => getQuestion(id, { signal }), { key: id, nextDelay: nextQuestionDelay })
  const reported = useRef(false)

  useEffect(() => {
    if (isFinished(question) && !reported.current) {
      reported.current = true
      onFinished?.(question)
    }
  }, [question, onFinished])

  if (question === undefined) {
    if (error?.status === 404) return <section className="card"><p className="error" role="alert">{t('answer.gone')}</p></section>
    if (error) return <section className="card"><p className="error" role="alert">{t('answer.load_error', { message: error.message })}</p></section>
    return loading ? <section className="card"><p className="muted" role="status">{t('common.loading')}</p></section> : null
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
        {t('answer.asked_about')} {question.documents.map((d, i) => (
          <span key={i}>{i > 0 && ', '}{d.deleted ? <em>{t('answer.material_gone')}</em> : documentName(d)}</span>
        ))}
      </p>

      {error && <p className="error small" role="alert">Connection problem, retrying… ({error.message})</p>}

      {!isFinished(question) && (
        <div role="status" aria-live="polite">
          <p><span className="spinner" aria-hidden="true" /> {question.status === 'queued' ? t('answer.waiting') : t('answer.thinking')}</p>
          {slow && <p className="notice">{t('answer.slow')}</p>}
        </div>
      )}

      {question.status === 'failed' && (
        <div role="alert">
          <p className="error">{lang === 'en' && question.error_message ? question.error_message : t('answer.failed')}</p>
          <button type="button" className="secondary sm" onClick={() => onAskAgain?.(question)}>{t('answer.ask_again')}</button>
        </div>
      )}

      {question.status === 'refused' && (
        <div aria-live="polite">
          <p className="answer-text">{question.answer}</p>
          {REFUSAL_HINTS[question.refusal_reason] && <p className="muted">{t(`answer.hint_${question.refusal_reason}`)}</p>}
        </div>
      )}

      {question.status === 'answered' && <AnswerBody question={question} onOpenPage={onOpenPage} />}

      {isFinished(question) && question.sources.length > 0 && (
        <details className="sources" open={withheld}>
          <summary>{withheld ? t('answer.passages_help') : t('answer.passages_found')} ({num(question.sources.length)})</summary>
          <ol>
            {question.sources.map((s) => (
              <li key={`${s.rank}-${s.label}`} id={s.label ? sourceId(id, s.label) : undefined}>
                <strong>{s.label ?? t('answer.not_shown')}</strong> {documentName(s)}, {t('answer.page', { n: s.page_number })}<OpenPage source={s} onOpenPage={onOpenPage} />
                <blockquote>{s.text}</blockquote>
              </li>
            ))}
          </ol>
        </details>
      )}
      {question.sources_redacted && <p className="small muted">{t('answer.redacted')}</p>}
    </section>
  )
}

function AnswerBody({ question, onOpenPage }) {
  const { t, lang } = useI18n()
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
      {question.truncated && <p className="small muted">{t('answer.truncated')}</p>}
      <h3>{t('answer.sources')}</h3>
      <ol className="citations">
        {question.citations.map((c) => (
          <li key={c.label}>
            <strong>{c.label}</strong>{' '}
            {c.source_deleted ? <em>{t('answer.source_gone')}</em> : <>{documentName(c)}, {t('answer.page', { n: c.page_number })}<OpenPage source={c} onOpenPage={onOpenPage} /></>}
          </li>
        ))}
      </ol>
      {question.invalid_citations.length > 0 && (
        <p className="notice small">{t('answer.invalid', { labels: question.invalid_citations.join(', '), count: question.invalid_citations.length })}</p>
      )}
      <p className="small muted">{lang === 'en' ? question.citation_note : t('answer.citation_note')}</p>
    </div>
  )
}
