import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { deleteExam, FORMAT_KEYS, getExam, getLeaderboard, startAttempt } from '../api/exams.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import { useI18n } from '../i18n/I18nContext.jsx'
import { authorName, formatDuration, initials } from '../utils/format.js'

/** /exams/:id — a contest page: header with key facts, then Overview / Leaderboard tabs. */
export default function ExamDetailPage() {
  const { t, num } = useI18n()
  const { id } = useParams()
  const navigate = useNavigate()
  const [exam, setExam] = useState(null)
  const [board, setBoard] = useState(null)
  const [error, setError] = useState(null)
  const [actionError, setActionError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(null) // 'start' | 'delete'
  const [tab, setTab] = useState('overview')

  useEffect(() => {
    const controller = new AbortController()
    setExam(null)
    setBoard(null)
    getExam(id, { signal: controller.signal }).then(setExam).catch((e) => e?.name !== 'AbortError' && setError(e))
    getLeaderboard(id, { signal: controller.signal }).then(setBoard).catch(() => {})
    return () => controller.abort()
  }, [id])

  if (error) return <main className="container narrow"><p className="error" role="alert">{error.status === 404 ? t('exam.gone') : error.message}</p><Link to="/exams">{t('exam.back')}</Link></main>
  if (!exam) return <main className="container narrow"><p className="muted" role="status">{t('common.loading')}</p></main>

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
  const percent = attempt && attempt.max_score ? Math.round((attempt.score / attempt.max_score) * 100) : 0
  return (
    <main className="container">
      <p className="crumbs"><Link to="/exams">{t('nav.exams')}</Link> / {exam.title}</p>
      <header className="contest-hero">
        <div className="actions">
          <span className={`pill-tag ${exam.format}`}>{t(FORMAT_KEYS[exam.format])}</span>
          {exam.visibility === 'private' && <span className="badge idle">🔒 {t('exams.private')}</span>}
          {exam.course && <span className="chip">{exam.course.code} {exam.course.title}</span>}
        </div>
        <h1>{exam.title}</h1>
        <p className="byline"><span className="avatar sm" aria-hidden="true">{initials(authorName(exam.author, t))}</span>{t('exams.by', { name: exam.is_owner ? t('common.you') : authorName(exam.author, t) })}</p>
        <dl className="facts">
          <div><dt>{t('exam.time_limit')}</dt><dd>{t('common.minutes', { count: exam.duration_minutes })}</dd></div>
          <div><dt>{t('exams.col_questions')}</dt><dd>{num(exam.question_count)}</dd></div>
          <div><dt>{t('exam.total_marks')}</dt><dd>{num(exam.total_marks)}</dd></div>
          <div><dt>{t('exams.col_taken')}</dt><dd>{num(exam.attempts_count)}</dd></div>
        </dl>
        <div className="underline-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'overview'} onClick={() => setTab('overview')}>{t('exam.overview')}</button>
          <button type="button" role="tab" aria-selected={tab === 'board'} onClick={() => setTab('board')}>🏆 {t('exam.leaderboard')}{board ? ` (${num(board.length)})` : ''}</button>
        </div>
      </header>

      <div className="contest-body">
        {tab === 'overview' ? (
          <div className="overview-grid">
            <section>
              <h2>{t('exam.about')}</h2>
              {exam.description ? <p className="article-body" style={{ marginTop: 0 }}>{exam.description}</p> : <p className="muted">{t('exam.no_description')}</p>}
              <h2 style={{ marginTop: '1.5rem' }}>{t('exam.rules')}</h2>
              <ul className="rules">
                <li>{t('exam.rule_timer', { count: exam.duration_minutes })}</li>
                <li>{t('exam.rule_once')}</li>
                <li>{t('exam.rule_mcq')}</li>
                {exam.format !== 'mcq' && <li>{t('exam.rule_cq')}</li>}
                <li>{t('exam.rule_rank')}</li>
              </ul>
              {exam.is_owner && confirm !== 'delete' && (
                <div className="actions" style={{ marginTop: '1.5rem' }}>
                  <Link className="button-link secondary" to={`/exams/${exam.id}/edit`}>{t('exam.edit')}</Link>
                  <button type="button" className="secondary danger" onClick={() => setConfirm('delete')}>{t('common.delete')}</button>
                </div>
              )}
              {confirm === 'delete' && (
                <div className="confirm" role="alertdialog" aria-label={t('exam.delete_title')}>
                  <p>{t('exam.delete_text', { title: exam.title })}</p>
                  <div className="actions">
                    <button type="button" className="danger" onClick={remove} disabled={busy}>{t('common.yes_delete')}</button>
                    <button type="button" className="secondary" onClick={() => setConfirm(null)}>{t('common.cancel')}</button>
                  </div>
                </div>
              )}
            </section>

            <aside className="start-box">
              {attempt?.status === 'in_progress' && (
                <>
                  <h2>{t('exam.running')}</h2>
                  <p className="muted small">{t('exam.running_text')}</p>
                  <Link className="button-link big" to={`/attempts/${attempt.id}`}>{t('exam.resume')}</Link>
                </>
              )}
              {attempt && attempt.status !== 'in_progress' && (
                <div style={{ display: 'grid', justifyItems: 'center', gap: '0.75rem', textAlign: 'center' }}>
                  <div className="ring" style={{ '--pct': percent }}><span>{num(attempt.score)}<small>/ {num(attempt.max_score)}</small></span></div>
                  {attempt.status === 'submitted' && <p className="small muted">{t('exam.cq_waiting')}</p>}
                  <Link className="button-link" to={`/attempts/${attempt.id}`}>{t('exam.review')}</Link>
                </div>
              )}
              {!attempt && confirm !== 'start' && (
                <>
                  <h2>{t('exam.ready')}</h2>
                  <p className="muted small">{t('exam.ready_text')}</p>
                  <button type="button" className="big" style={{ width: '100%' }} onClick={() => setConfirm('start')}>{t('exam.start')}</button>
                </>
              )}
              {!attempt && confirm === 'start' && (
                <div role="alertdialog" aria-label={t('exam.start_title')}>
                  <h2>{t('exam.start_title')}</h2>
                  <p className="small">{t('exam.start_warning', { count: exam.duration_minutes })}</p>
                  <div className="actions">
                    <button type="button" onClick={start} disabled={busy}>{busy ? t('exam.starting') : t('exam.begin')}</button>
                    <button type="button" className="secondary" onClick={() => setConfirm(null)}>{t('exam.not_yet')}</button>
                  </div>
                </div>
              )}
              <ErrorMessage message={actionError} />
            </aside>
          </div>
        ) : (
          <section aria-labelledby="board-heading">
            <h2 id="board-heading" className="visually-hidden">{t('exam.leaderboard')}</h2>
            {board === null && <p className="muted small">{t('common.loading')}</p>}
            {board?.length === 0 && <p className="empty-state">{t('exam.board_empty')}</p>}
            {board?.length > 0 && (
              <table className="data-table board-table">
                <thead><tr><th scope="col">{t('exam.rank')}</th><th scope="col">{t('exam.student')}</th><th scope="col">{t('exam.score')}</th><th scope="col">{t('exam.time')}</th></tr></thead>
                <tbody>
                  {board.map((row) => (
                    <tr key={row.rank} className={row.is_me ? 'me' : undefined}>
                      <td>{row.rank <= 3 ? <span className="medal">{['🥇', '🥈', '🥉'][row.rank - 1]}</span> : num(row.rank)}</td>
                      <td>
                        <span className="name-cell">
                          <span className="avatar sm" aria-hidden="true">{initials(authorName(row.user, t))}</span>
                          <span>{authorName(row.user, t)}{row.is_me && ` (${t('common.you')})`}{row.is_author && <span className="muted small"> · {t('exam.author')}</span>}</span>
                        </span>
                      </td>
                      <td><strong>{num(row.score)}</strong><span className="muted">/{num(row.max_score)}</span>{row.marking_pending && <span className="muted small" title={t('exam.cq_waiting')}> *</span>}</td>
                      <td>{num(formatDuration(row.seconds))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {board?.some((r) => r.marking_pending) && <p className="small muted">* {t('exam.cq_waiting')}</p>}
          </section>
        )}
      </div>
    </main>
  )
}
