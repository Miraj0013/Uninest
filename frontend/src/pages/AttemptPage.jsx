import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { getAttempt, saveAnswers, submitAttempt } from '../api/exams.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import { formatDuration } from '../utils/format.js'

/** Save answers this long after the last change. */
export const AUTOSAVE_MS = 1500
const letter = (i) => String.fromCharCode(65 + i)

/** /attempts/:id — take the exam (timer, autosave, submit) or, once finished, review it. */
export default function AttemptPage() {
  const { id } = useParams()
  const [attempt, setAttempt] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    const controller = new AbortController()
    getAttempt(id, { signal: controller.signal }).then(setAttempt).catch((e) => e?.name !== 'AbortError' && setError(e))
    return () => controller.abort()
  }, [id])

  if (error) return <main className="narrow-main"><p className="error" role="alert">{error.status === 404 ? 'This attempt does not exist.' : error.message}</p><Link to="/exams">Exam Studio</Link></main>
  if (!attempt) return <main className="narrow-main"><p className="muted" role="status">Loading…</p></main>
  return attempt.status === 'in_progress'
    ? <TakeExam attempt={attempt} onFinished={setAttempt} />
    : <Review attempt={attempt} />
}

function answersFrom(attempt) {
  return Object.fromEntries(attempt.questions.map((q) => [q.id, { selected_option: q.selected_option ?? null, text_answer: q.text_answer ?? '' }]))
}
const toPayload = (answers) => Object.entries(answers).map(([questionId, a]) => ({ question_id: Number(questionId), ...a }))

function TakeExam({ attempt, onFinished }) {
  const [answers, setAnswers] = useState(() => answersFrom(attempt))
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
    setAnswers((current) => ({ ...current, [questionId]: { ...current[questionId], ...changes } }))
    setSaveState('dirty')
  }
  const isAnswered = (q) => (q.type === 'mcq' ? answers[q.id]?.selected_option != null : (answers[q.id]?.text_answer ?? '').trim() !== '')
  const answeredCount = attempt.questions.filter(isAnswered).length
  const urgent = left <= 60

  return (
    <main className="exam-take">
      <div className={`timer${urgent ? ' urgent' : ''}`} role="timer" aria-live={urgent ? 'polite' : 'off'} aria-label={`Time left ${formatDuration(left)}`}>
        <span aria-hidden="true">⏱</span> {formatDuration(left)}
      </div>
      <div className="take-layout">
        <nav className="card question-nav" aria-label="Questions">
          <h2 className="small">{attempt.exam.title}</h2>
          <ol className="qnav">
            {attempt.questions.map((q, i) => (
              <li key={q.id}><a href={`#question-${q.id}`} className={isAnswered(q) ? 'answered' : ''} aria-label={`Question ${i + 1}${isAnswered(q) ? ', answered' : ''}`}>{i + 1}</a></li>
            ))}
          </ol>
          <p className="small muted">{answeredCount}/{attempt.questions.length} answered</p>
          <p className="small save-state" role="status">
            {{ saved: '✓ Saved', dirty: 'Unsaved changes…', saving: 'Saving…', error: '⚠ Not saved, retrying on the next change' }[saveState]}
          </p>
        </nav>

        <div className="questions">
          {attempt.questions.map((q, i) => (
            <section key={q.id} id={`question-${q.id}`} className="card question" aria-labelledby={`qh-${q.id}`}>
              <h3 id={`qh-${q.id}`} className="question-title">
                <span>Question {i + 1} <span className={`format-tag ${q.type}`}>{q.type.toUpperCase()}</span></span>
                <span className="muted small">{q.marks} {q.marks === 1 ? 'mark' : 'marks'}</span>
              </h3>
              <p className="prompt">{q.prompt}</p>
              {q.type === 'mcq' ? (
                <fieldset className="mcq-options">
                  <legend className="visually-hidden">Choose one answer</legend>
                  {q.options.map((option, oi) => (
                    <label key={oi} className={`mcq-option${answers[q.id]?.selected_option === oi ? ' chosen' : ''}`}>
                      <input type="radio" name={`answer-${q.id}`} checked={answers[q.id]?.selected_option === oi} onChange={() => update(q.id, { selected_option: oi })} />
                      <span className="option-letter">{letter(oi)}</span> {option}
                    </label>
                  ))}
                  {answers[q.id]?.selected_option != null && <button type="button" className="link-button small" onClick={() => update(q.id, { selected_option: null })}>Clear answer</button>}
                </fieldset>
              ) : (
                <>
                  <label htmlFor={`answer-${q.id}`} className="visually-hidden">Your answer to question {i + 1}</label>
                  <textarea id={`answer-${q.id}`} rows={6} maxLength={10000} value={answers[q.id]?.text_answer ?? ''} onChange={(e) => update(q.id, { text_answer: e.target.value })}
                    placeholder="Write your answer…" />
                </>
              )}
            </section>
          ))}

          <ErrorMessage message={error} />
          {!confirming ? (
            <button type="button" className="big" onClick={() => setConfirming(true)} disabled={submitting}>Submit exam</button>
          ) : (
            <div className="confirm card" role="alertdialog" aria-label="Submit the exam?">
              <p>Submit now? {answeredCount < attempt.questions.length && <strong>{attempt.questions.length - answeredCount} questions are unanswered. </strong>}You can't change your answers afterwards.</p>
              <div className="actions">
                <button type="button" onClick={finish} disabled={submitting}>{submitting ? 'Submitting…' : 'Yes, submit'}</button>
                <button type="button" className="secondary" onClick={() => setConfirming(false)} disabled={submitting}>Keep working</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </main>
  )
}

function Review({ attempt }) {
  const pending = attempt.status === 'submitted'
  const seconds = (Date.parse(attempt.submitted_at) - Date.parse(attempt.started_at)) / 1000
  const percent = attempt.max_score ? Math.round((attempt.score / attempt.max_score) * 100) : 0
  return (
    <main className="narrow-main">
      <p className="small"><Link to={`/exams/${attempt.exam.id}`}>← {attempt.exam.title}</Link></p>
      <section className="card review-head">
        <div>
          <h1>Your result</h1>
          <p className="muted small">Finished in {formatDuration(seconds)}{pending ? ' · written answers are waiting for AI marking' : ''}</p>
        </div>
        <div className="score-ring" style={{ '--pct': percent }} aria-label={`Score ${attempt.score} of ${attempt.max_score}`}>
          <span>{attempt.score}<small>/{attempt.max_score}</small></span>
        </div>
      </section>
      {attempt.questions.map((q, i) => {
        const marked = q.awarded_marks !== null && q.awarded_marks !== undefined
        const correct = q.type === 'mcq' && q.selected_option === q.correct_option
        return (
          <section key={q.id} className={`card question review ${q.type === 'mcq' ? (correct ? 'right' : 'wrong') : ''}`} aria-labelledby={`rh-${q.id}`}>
            <h2 id={`rh-${q.id}`} className="question-title">
              <span>Question {i + 1} <span className={`format-tag ${q.type}`}>{q.type.toUpperCase()}</span></span>
              <span className="small">{marked ? `${q.awarded_marks}/${q.marks}` : <span className="badge busy">Awaiting marking</span>}</span>
            </h2>
            <p className="prompt">{q.prompt}</p>
            {q.type === 'mcq' ? (
              <ul className="mcq-options review-options">
                {q.options.map((option, oi) => (
                  <li key={oi} className={`mcq-option${oi === q.correct_option ? ' correct' : ''}${oi === q.selected_option && oi !== q.correct_option ? ' incorrect' : ''}`}>
                    <span className="option-letter">{letter(oi)}</span> {option}
                    {oi === q.correct_option && <span className="small"> ✓ correct answer</span>}
                    {oi === q.selected_option && <span className="small"> · your answer</span>}
                  </li>
                ))}
                {q.selected_option == null && <li className="muted small">You didn't answer this question.</li>}
              </ul>
            ) : (
              <>
                <h3 className="small">Your answer</h3>
                <p className="answer-text">{q.text_answer?.trim() ? q.text_answer : <span className="muted">No answer.</span>}</p>
                {q.model_answer && <><h3 className="small">Model answer</h3><p className="answer-text model">{q.model_answer}</p></>}
                {q.feedback && <><h3 className="small">Feedback</h3><p className="answer-text">{q.feedback}</p></>}
              </>
            )}
            {q.explanation && <p className="explanation small"><strong>Explanation:</strong> {q.explanation}</p>}
          </section>
        )
      })}
      <p><Link to={`/exams/${attempt.exam.id}`}>See the leaderboard →</Link></p>
    </main>
  )
}
