import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { FORMAT_KEYS, getAttempt, saveAnswers, submitAttempt } from '../api/exams.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import { useI18n } from '../i18n/I18nContext.jsx'
import { formatDuration } from '../utils/format.js'
import Icon from '../components/Icon.jsx'

/** Save answers this long after the last change. */
export const AUTOSAVE_MS = 1500
const letter = (i) => String.fromCharCode(65 + i)

/** /attempts/:id — take the exam (split view, timer, autosave, submit) or, once finished, review it. */
export default function AttemptPage() {
  const { t } = useI18n()
  const { id } = useParams()
  const [attempt, setAttempt] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    const controller = new AbortController()
    getAttempt(id, { signal: controller.signal }).then(setAttempt).catch((e) => e?.name !== 'AbortError' && setError(e))
    return () => controller.abort()
  }, [id])

  if (error) return <main className="page"><div className="container narrow"><p className="error" role="alert">{error.status === 404 ? t('attempt.gone') : error.message}</p><Link to="/exams">{t('nav.exams')}</Link></div></main>
  if (!attempt) return <main className="page"><p className="muted" role="status">{t('common.loading')}</p></main>
  return attempt.status === 'in_progress'
    ? <TakeExam attempt={attempt} onFinished={setAttempt} />
    : <Review attempt={attempt} />
}

function answersFrom(attempt) {
  return Object.fromEntries(attempt.questions.map((q) => [q.id, { selected_option: q.selected_option ?? null, text_answer: q.text_answer ?? '' }]))
}
const toPayload = (answers) => Object.entries(answers).map(([questionId, a]) => ({ question_id: Number(questionId), ...a }))

function TakeExam({ attempt, onFinished }) {
  const { t, num } = useI18n()
  const [answers, setAnswers] = useState(() => answersFrom(attempt))
  const [current, setCurrent] = useState(0)
  const [saveState, setSaveState] = useState('saved') // saved | dirty | saving | error
  const [confirming, setConfirming] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  // The server's clock decides; this offset corrects the countdown for a wrong local clock.
  const offset = useRef(Date.parse(attempt.server_time) - Date.now())
  const deadline = Date.parse(attempt.deadline_at)
  const [left, setLeft] = useState(() => Math.max(0, (deadline - (Date.now() + offset.current)) / 1000))
  const answersRef = useRef(answers)
  answersRef.current = answers
  const finishing = useRef(false)

  const finish = useCallback(async () => {
    if (finishing.current) return
    finishing.current = true
    setSubmitting(true)
    setError(null)
    try {
      onFinished(await submitAttempt(attempt.id, toPayload(answersRef.current)))
    } catch (apiError) {
      if (apiError.status === 409 && apiError.data?.data) onFinished(apiError.data.data) // time was already up
      else {
        setError(apiError.message)
        finishing.current = false
        setSubmitting(false)
      }
    }
  }, [attempt.id, onFinished])

  // Countdown; submits by itself at 0.
  useEffect(() => {
    const timer = setInterval(() => {
      const seconds = Math.max(0, (deadline - (Date.now() + offset.current)) / 1000)
      setLeft(seconds)
      if (seconds <= 0) finish()
    }, 1000)
    return () => clearInterval(timer)
  }, [deadline, finish])

  // Autosave shortly after each change, so a closed tab or lost connection loses little.
  useEffect(() => {
    if (saveState !== 'dirty') return undefined
    const timer = setTimeout(async () => {
      setSaveState('saving')
      try {
        await saveAnswers(attempt.id, toPayload(answersRef.current))
        setSaveState((s) => (s === 'saving' ? 'saved' : s))
      } catch (apiError) {
        if (apiError.status === 409 && apiError.data?.data) onFinished(apiError.data.data)
        else setSaveState('error')
      }
    }, AUTOSAVE_MS)
    return () => clearTimeout(timer)
  }, [saveState, answers, attempt.id, onFinished])

  const update = (questionId, changes) => {
    setAnswers((all) => ({ ...all, [questionId]: { ...all[questionId], ...changes } }))
    setSaveState('dirty')
  }
  const isAnswered = (q) => (q.type === 'mcq' ? answers[q.id]?.selected_option != null : (answers[q.id]?.text_answer ?? '').trim() !== '')
  const answeredCount = attempt.questions.filter(isAnswered).length
  const total = attempt.questions.length
  const urgent = left <= 60
  const q = attempt.questions[current]

  return (
    <main className="solve">
      <div className="solve-bar">
        <div style={{ minWidth: 0 }}>
          <span className="title">{attempt.exam.title}</span>
          <span className="small muted"> · {t(FORMAT_KEYS[attempt.exam.format])} · {t('attempt.answered', { done: answeredCount, total })}</span>
        </div>
        <div className={`timer${urgent ? ' urgent' : ''}`} role="timer" aria-live={urgent ? 'polite' : 'off'} aria-label={t('attempt.time_left', { time: formatDuration(left) })}>
          <Icon name="clock" size={16} /> {num(formatDuration(left))}
        </div>
        <div className="actions" style={{ justifyContent: 'flex-end' }}>
          <span className="save-state" role="status">{t(`attempt.save_${saveState}`)}</span>
          <button type="button" onClick={() => setConfirming(true)} disabled={submitting}>{t('attempt.submit')}</button>
        </div>
      </div>

      <div className="solve-main">
        <nav className="q-rail" aria-label={t('attempt.questions')}>
          {attempt.questions.map((item, i) => (
            <button key={item.id} type="button" aria-current={i === current} className={isAnswered(item) ? 'answered' : undefined}
              onClick={() => setCurrent(i)} aria-label={t(isAnswered(item) ? 'attempt.q_answered' : 'attempt.q_label', { n: i + 1 })}>{num(i + 1)}</button>
          ))}
        </nav>

        <section className="q-pane" aria-labelledby={`qh-${q.id}`}>
          <div className="q-head">
            <h2 id={`qh-${q.id}`} style={{ margin: 0 }}>{t('attempt.question_n', { n: current + 1, total })}</h2>
            <span className="actions"><span className={`pill-tag ${q.type}`}>{q.type.toUpperCase()}</span><span className="small muted">{t('attempt.marks', { count: q.marks })}</span></span>
          </div>
          <p className="prompt">{q.prompt}</p>
        </section>

        <section className="a-pane" aria-label={t('attempt.your_answer')}>
          <div className="a-body">
            {q.type === 'mcq' ? (
              <fieldset className="mcq-options">
                <legend className="visually-hidden">{t('attempt.choose_one')}</legend>
                {q.options.map((option, oi) => (
                  <label key={oi} className={`mcq-option${answers[q.id]?.selected_option === oi ? ' chosen' : ''}`}>
                    <input type="radio" name={`answer-${q.id}`} checked={answers[q.id]?.selected_option === oi} onChange={() => update(q.id, { selected_option: oi })} />
                    <span className="option-letter">{letter(oi)}</span> {option}
                  </label>
                ))}
              </fieldset>
            ) : (
              <>
                <label htmlFor={`answer-${q.id}`} className="label">{t('attempt.answer_label', { n: current + 1 })}</label>
                <textarea id={`answer-${q.id}`} rows={12} maxLength={10000} value={answers[q.id]?.text_answer ?? ''} onChange={(e) => update(q.id, { text_answer: e.target.value })}
                  placeholder={t('attempt.write')} style={{ marginTop: '0.4rem' }} />
              </>
            )}
            {confirming && (
              <div className="confirm" role="alertdialog" aria-label={t('attempt.submit_title')} style={{ marginTop: '1rem', background: 'var(--surface)' }}>
                <p>{answeredCount < total && <strong>{t('attempt.unanswered', { count: total - answeredCount })} </strong>}{t('attempt.submit_text')}</p>
                <div className="actions">
                  <button type="button" onClick={finish} disabled={submitting}>{submitting ? t('attempt.submitting') : t('attempt.yes_submit')}</button>
                  <button type="button" className="secondary" onClick={() => setConfirming(false)} disabled={submitting}>{t('attempt.keep_working')}</button>
                </div>
              </div>
            )}
            <ErrorMessage message={error} />
          </div>
          <div className="a-foot">
            {q.type === 'mcq' && answers[q.id]?.selected_option != null
              ? <button type="button" className="ghost sm" onClick={() => update(q.id, { selected_option: null })}>{t('attempt.clear')}</button>
              : <span />}
            <div className="actions">
              <button type="button" className="secondary sm" onClick={() => setCurrent(current - 1)} disabled={current === 0}>← {t('attempt.previous')}</button>
              <button type="button" className="secondary sm" onClick={() => setCurrent(current + 1)} disabled={current === total - 1}>{t('attempt.next')} →</button>
            </div>
          </div>
        </section>
      </div>
    </main>
  )
}

function Review({ attempt }) {
  const { t, num } = useI18n()
  const pending = attempt.status === 'submitted'
  const seconds = (Date.parse(attempt.submitted_at) - Date.parse(attempt.started_at)) / 1000
  const percent = attempt.max_score ? Math.round((attempt.score / attempt.max_score) * 100) : 0
  const correct = attempt.questions.filter((q) => q.type === 'mcq' && q.selected_option === q.correct_option).length
  const mcqs = attempt.questions.filter((q) => q.type === 'mcq').length
  return (
    <main className="page">
      <div className="container narrow">
        <p className="crumbs"><Link to="/exams">{t('nav.exams')}</Link> / <Link to={`/exams/${attempt.exam.id}`}>{attempt.exam.title}</Link></p>
        <section className="card review-hero">
          <div className="ring" style={{ '--pct': percent }} aria-label={t('attempt.score_label', { score: attempt.score, max: attempt.max_score })}>
            <span>{num(attempt.score)}<small>/ {num(attempt.max_score)}</small></span>
          </div>
          <div>
            <h1>{t('attempt.result')}</h1>
            <p className="muted small">{pending ? t('attempt.pending_note') : t('attempt.graded_note')}</p>
          </div>
          <div className="review-stats">
            <div><strong>{num(percent)}%</strong><span>{t('attempt.percent')}</span></div>
            {mcqs > 0 && <div><strong>{num(correct)}/{num(mcqs)}</strong><span>{t('attempt.mcq_correct')}</span></div>}
            <div><strong>{num(formatDuration(seconds))}</strong><span>{t('attempt.time_taken')}</span></div>
          </div>
        </section>

        {attempt.questions.map((q, i) => {
          const marked = q.awarded_marks !== null && q.awarded_marks !== undefined
          const state = q.type === 'mcq' ? (q.selected_option === q.correct_option ? 'right' : 'wrong') : (marked ? 'right' : 'pending')
          return (
            <details key={q.id} className={`review-item ${state}`} open={i < 3}>
              <summary>
                <span>{t('attempt.question_short', { n: i + 1 })} <span className={`pill-tag ${q.type}`}>{q.type.toUpperCase()}</span></span>
                <span className="small">{marked ? `${num(q.awarded_marks)}/${num(q.marks)}` : <span className="badge warn">{t('attempt.awaiting')}</span>}</span>
              </summary>
              <div className="body">
                <p className="prompt" style={{ fontSize: '1rem' }}>{q.prompt}</p>
                {q.type === 'mcq' ? (
                  <ul className="mcq-options review-options">
                    {q.options.map((option, oi) => (
                      <li key={oi} className={`mcq-option${oi === q.correct_option ? ' correct' : ''}${oi === q.selected_option && oi !== q.correct_option ? ' incorrect' : ''}`}>
                        <span className="option-letter">{letter(oi)}</span> {option}
                        {oi === q.correct_option && <span className="small"> ✓ {t('attempt.correct_answer')}</span>}
                        {oi === q.selected_option && <span className="small"> · {t('attempt.your_choice')}</span>}
                      </li>
                    ))}
                    {q.selected_option == null && <li className="muted small">{t('attempt.not_answered')}</li>}
                  </ul>
                ) : (
                  <>
                    <h3>{t('attempt.your_answer')}</h3>
                    <p className="answer-box">{q.text_answer?.trim() ? q.text_answer : <span className="muted">{t('attempt.no_answer')}</span>}</p>
                    {q.model_answer && <><h3 style={{ marginTop: '0.75rem' }}>{t('attempt.model_answer')}</h3><p className="answer-box">{q.model_answer}</p></>}
                    {q.feedback && <><h3>{t('attempt.feedback')}</h3><p className="answer-box">{q.feedback}</p></>}
                  </>
                )}
                {q.explanation && <p className="explanation small"><strong>{t('attempt.explanation')}:</strong> {q.explanation}</p>}
              </div>
            </details>
          )
        })}
        <p><Link to={`/exams/${attempt.exam.id}`}>{t('attempt.see_board')} →</Link></p>
      </div>
    </main>
  )
}
