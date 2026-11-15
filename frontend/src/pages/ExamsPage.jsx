import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { FORMAT_LABELS, listExams } from '../api/exams.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import Pagination from '../components/Pagination.jsx'
import { usePolling } from '../hooks/usePolling.js'
import { authorName, timeAgo } from '../utils/format.js'

const SCOPES = [
  { value: 'public', label: 'All exams' },
  { value: 'mine', label: 'Created by me' },
  { value: 'taken', label: 'Taken by me' },
]
const idle = () => null

/** Exam Studio (/exams): browse public exams, your own, and the ones you took. */
export default function ExamsPage() {
  const [params, setParams] = useSearchParams()
  const scope = SCOPES.some((s) => s.value === params.get('scope')) ? params.get('scope') : 'public'
  const format = params.get('format') ?? ''
  const search = params.get('search') ?? ''
  const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1)
  const [searchText, setSearchText] = useState(search)
  useEffect(() => setSearchText(search), [search])

  const { data, error, loading } = usePolling((signal) => listExams({ scope, page, format, search }, { signal }),
    { key: params.toString(), nextDelay: idle })

  const setQuery = (changes) => {
    const next = new URLSearchParams(params)
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, String(value))
      else next.delete(key)
    }
    if (!('page' in changes)) next.delete('page')
    setParams(next)
  }

  const exams = data?.data ?? []
  return (
    <main className="wide-main">
      <div className="hero card">
        <div>
          <h1>Exam Studio</h1>
          <p className="muted">Practise with timed MCQ and written (CQ) exams made by students. Compete on the leaderboard, then review every answer.</p>
        </div>
        <Link className="button-link big" to="/exams/new">＋ Create an exam</Link>
      </div>

      <div className="toolbar">
        <div className="tabs" role="tablist" aria-label="Which exams">
          {SCOPES.map((s) => (
            <button key={s.value} type="button" role="tab" aria-selected={scope === s.value} className={scope === s.value ? 'tab active' : 'tab'}
              onClick={() => setQuery({ scope: s.value === 'public' ? '' : s.value })}>{s.label}</button>
          ))}
        </div>
        <div className="actions">
          <label htmlFor="exam-format" className="visually-hidden">Format</label>
          <select id="exam-format" value={format} onChange={(e) => setQuery({ format: e.target.value })}>
            <option value="">Any format</option>
            {Object.entries(FORMAT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <form role="search" className="search" onSubmit={(e) => { e.preventDefault(); setQuery({ search: searchText.trim() }) }}>
            <label htmlFor="exam-search" className="visually-hidden">Search exams</label>
            <input id="exam-search" type="search" placeholder="Search exams" value={searchText} onChange={(e) => setSearchText(e.target.value)} />
            <button type="submit" className="secondary">Search</button>
          </form>
        </div>
      </div>

      <ErrorMessage message={error ? `Could not load exams: ${error.message}` : null} />
      {loading && !data && <p className="muted" role="status">Loading…</p>}
      {data && exams.length === 0 && (
        <div className="card empty">
          <p>{scope === 'mine' ? "You haven't created an exam yet." : scope === 'taken' ? "You haven't taken an exam yet." : 'No exams found.'}</p>
          <Link to="/exams/new">Create one</Link>
        </div>
      )}
      <ul className="exam-grid">
        {exams.map((exam) => <ExamCard key={exam.id} exam={exam} />)}
      </ul>
      <Pagination meta={data?.meta} onPage={(p) => setQuery({ page: String(p) })} label="Exam pages" />
    </main>
  )
}

function ExamCard({ exam }) {
  const attempt = exam.my_attempt
  return (
    <li className="exam-card">
      <div className="exam-card-top">
        <span className={`format-tag ${exam.format}`}>{FORMAT_LABELS[exam.format]}</span>
        {exam.visibility === 'private' && <span className="badge idle">Private</span>}
        {exam.course && <span className="chip">{exam.course.code}</span>}
      </div>
      <h2 className="exam-title"><Link to={`/exams/${exam.id}`}>{exam.title}</Link></h2>
      <p className="small muted">by {exam.is_owner ? 'you' : authorName(exam.author)} · {timeAgo(exam.created_at)}</p>
      <dl className="exam-stats small">
        <div><dt>Time</dt><dd>{exam.duration_minutes} min</dd></div>
        <div><dt>Questions</dt><dd>{exam.question_count}</dd></div>
        <div><dt>Marks</dt><dd>{exam.total_marks}</dd></div>
        <div><dt>Taken</dt><dd>{exam.attempts_count}×</dd></div>
      </dl>
      <div className="exam-card-foot">
        {attempt?.status === 'in_progress' && <span className="badge busy">In progress</span>}
        {attempt && attempt.status !== 'in_progress' && (
          <span className="badge ok">Your score {attempt.score}/{attempt.max_score}{attempt.status === 'submitted' ? ' + CQ pending' : ''}</span>
        )}
        <Link className="button-link" to={`/exams/${exam.id}`}>{attempt ? 'Open' : 'View & start'}</Link>
      </div>
    </li>
  )
}
