import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { deleteExam, FORMAT_LABELS, getExam, getLeaderboard, startAttempt } from '../api/exams.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import { authorName, formatDuration, initials } from '../utils/format.js'

/** /exams/:id — details, start/resume/review, author tools and the leaderboard. */
export default function ExamDetailPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [exam, setExam] = useState(null)
  const [board, setBoard] = useState(null)
  const [error, setError] = useState(null)
  const [actionError, setActionError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(null) // 'start' | 'delete'

  useEffect(() => {
    const controller = new AbortController()
    setExam(null)
    setBoard(null)
    getExam(id, { signal: controller.signal }).then(setExam).catch((e) => e?.name !== 'AbortError' && setError(e))
    getLeaderboard(id, { signal: controller.signal }).then(setBoard).catch(() => {})
    return () => controller.abort()
  }, [id])

  if (error) return <main className="narrow-main"><p className="error" role="alert">{error.status === 404 ? 'This exam does not exist or is private.' : error.message}</p><Link to="/exams">Back to Exam Studio</Link></main>
  if (!exam) return <main className="narrow-main"><p className="muted" role="status">Loading…</p></main>

  async function start() {
    setBusy(true)
    setActionError(null)
    try {
      const attempt = await startAttempt(exam.id)
      navigate(`/attempts/${attempt.id}`)
    } catch (apiError) {
      if (apiError.status === 409 && apiError.data?.attempt_id) navigate(`/attempts/${apiError.data.attempt_id}`)
      else setActionError(apiError.message)
      setBusy(false)
    }
  }

  async function remove() {
    setBusy(true)
    try {
      await deleteExam(exam.id)
      navigate('/exams?scope=mine')
    } catch (apiError) {
      setActionError(apiError.message)
      setBusy(false)
    }
  }

  const attempt = exam.my_attempt
  return (
    <main className="wide-main">
      <p className="small"><Link to="/exams">← Exam Studio</Link></p>
      <div className="exam-detail">
        <section className="card exam-info">
          <div className="exam-card-top">
            <span className={`format-tag ${exam.format}`}>{FORMAT_LABELS[exam.format]}</span>
            {exam.visibility === 'private' && <span className="badge idle">Private</span>}
            {exam.course && <span className="chip">{exam.course.code} {exam.course.title}</span>}
          </div>
          <h1>{exam.title}</h1>
          <p className="small muted">by {exam.is_owner ? 'you' : authorName(exam.author)}</p>
          {exam.description && <p className="post-body">{exam.description}</p>}
          <dl className="exam-stats">
            <div><dt>Time limit</dt><dd>{exam.duration_minutes} min</dd></div>
            <div><dt>Questions</dt><dd>{exam.question_count}</dd></div>
            <div><dt>Total marks</dt><dd>{exam.total_marks}</dd></div>
            <div><dt>Taken</dt><dd>{exam.attempts_count}×</dd></div>
          </dl>

          {attempt?.status === 'in_progress' && <Link className="button-link big" to={`/attempts/${attempt.id}`}>Resume (timer is running)</Link>}
          {attempt && attempt.status !== 'in_progress' && (
            <div className="result-box">
              <p className="result-score">{attempt.score}<span className="muted">/{attempt.max_score}</span></p>
              {attempt.status === 'submitted' && <p className="small muted">Written (CQ) answers are waiting for AI marking.</p>}
              <Link className="button-link" to={`/attempts/${attempt.id}`}>Review answers</Link>
            </div>
          )}
          {!attempt && confirm !== 'start' && <button type="button" className="big" onClick={() => setConfirm('start')}>Start exam</button>}
          {!attempt && confirm === 'start' && (
            <div className="confirm" role="alertdialog" aria-label="Start the exam?">
              <p>The {exam.duration_minutes}-minute timer starts as soon as you begin and keeps running if you leave. You get <strong>one attempt</strong>; it counts on the leaderboard.</p>
              <div className="actions">
                <button type="button" onClick={start} disabled={busy}>{busy ? 'Starting…' : 'Begin now'}</button>
                <button type="button" className="secondary" onClick={() => setConfirm(null)}>Not yet</button>
              </div>
            </div>
          )}

          {exam.is_owner && confirm !== 'delete' && (
            <div className="actions owner-tools">
              <Link className="button-link secondary-link" to={`/exams/${exam.id}/edit`}>Edit exam</Link>
              <button type="button" className="secondary danger" onClick={() => setConfirm('delete')}>Delete</button>
            </div>
          )}
          {confirm === 'delete' && (
            <div className="confirm" role="alertdialog" aria-label="Delete this exam?">
              <p>Delete “{exam.title}” with its leaderboard and every student's result? This can’t be undone.</p>
              <div className="actions">
                <button type="button" className="danger" onClick={remove} disabled={busy}>Yes, delete</button>
                <button type="button" className="secondary" onClick={() => setConfirm(null)}>Cancel</button>
              </div>
            </div>
          )}
          <ErrorMessage message={actionError} />
        </section>

        <section className="card leaderboard" aria-labelledby="board-heading">
          <h2 id="board-heading">🏆 Leaderboard</h2>
          {board === null && <p className="muted small">Loading…</p>}
          {board?.length === 0 && <p className="muted small">Nobody has finished this exam yet. Be the first!</p>}
          {board?.length > 0 && (
            <table className="board-table">
              <thead><tr><th scope="col">#</th><th scope="col">Student</th><th scope="col">Score</th><th scope="col">Time</th></tr></thead>
              <tbody>
                {board.map((row) => (
                  <tr key={row.rank} className={row.is_me ? 'me' : undefined}>
                    <td>{row.rank <= 3 ? ['🥇', '🥈', '🥉'][row.rank - 1] : row.rank}</td>
                    <td>
                      <span className="avatar sm" aria-hidden="true">{initials(authorName(row.user))}</span>
                      {authorName(row.user)}{row.is_me && ' (you)'}{row.is_author && <span className="muted small"> · author</span>}
                    </td>
                    <td>{row.score}/{row.max_score}{row.marking_pending && <span className="muted small" title="CQ answers wait for AI marking"> *</span>}</td>
                    <td>{formatDuration(row.seconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {board?.some((r) => r.marking_pending) && <p className="small muted">* Written answers are still waiting for marking.</p>}
        </section>
      </div>
    </main>
  )
}
