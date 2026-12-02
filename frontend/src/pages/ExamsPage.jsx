import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { FORMAT_KEYS, listExams } from '../api/exams.js'
import { getSummary } from '../api/profile.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import Pagination from '../components/Pagination.jsx'
import { usePolling } from '../hooks/usePolling.js'
import { useI18n } from '../i18n/I18nContext.jsx'
import { authorName } from '../utils/format.js'

const SCOPES = ['public', 'mine', 'taken']
const idle = () => null

/** Exam Studio (/exams): quick-start tiles, a problem-set style table, and your stats. */
export default function ExamsPage() {
  const { t, num } = useI18n()
  const [params, setParams] = useSearchParams()
  const scope = SCOPES.includes(params.get('scope')) ? params.get('scope') : 'public'
  const format = params.get('format') ?? ''
  const search = params.get('search') ?? ''
  const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1)
  const [searchText, setSearchText] = useState(search)
  useEffect(() => setSearchText(search), [search])

  const { data, error, loading } = usePolling((signal) => listExams({ scope, page, format, search }, { signal }),
    { key: params.toString(), nextDelay: idle })
  const summary = usePolling((signal) => getSummary({ signal }), { key: 'exam-summary', nextDelay: idle }).data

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
  const average = summary?.exams.average_percent
  return (
    <main className="container">
      <div className="page-head">
        <div>
          <h1>{t('exams.heading')}</h1>
          <p className="muted">{t('exams.intro')}</p>
        </div>
      </div>

      <div className="plans">
        <Link className="plan create" data-icon="✎" to="/exams/new"><strong>{t('exams.plan_create')}</strong><span>{t('exams.plan_create_text')}</span></Link>
        <button type="button" className="plan mcq" data-icon="✓" onClick={() => setQuery({ format: 'mcq', scope: '' })}><strong>{t('exams.plan_mcq')}</strong><span>{t('exams.plan_mcq_text')}</span></button>
        <button type="button" className="plan cq" data-icon="✍" onClick={() => setQuery({ format: 'cq', scope: '' })}><strong>{t('exams.plan_cq')}</strong><span>{t('exams.plan_cq_text')}</span></button>
      </div>

      <div className="exam-layout">
        <div>
          <div className="toolbar">
            <div className="segmented" role="tablist" aria-label={t('exams.which')}>
              {SCOPES.map((s) => (
                <button key={s} type="button" role="tab" aria-selected={scope === s} onClick={() => setQuery({ scope: s === 'public' ? '' : s })}>{t(`exams.scope_${s}`)}</button>
              ))}
            </div>
            <div className="actions">
              <label htmlFor="exam-format" className="visually-hidden">{t('exams.format')}</label>
              <select id="exam-format" style={{ width: 'auto' }} value={format} onChange={(e) => setQuery({ format: e.target.value })}>
                <option value="">{t('exams.any_format')}</option>
                {Object.entries(FORMAT_KEYS).map(([value, key]) => <option key={value} value={value}>{t(key)}</option>)}
              </select>
              <form role="search" className="actions" onSubmit={(e) => { e.preventDefault(); setQuery({ search: searchText.trim() }) }}>
                <div className="search-input">
                  <label htmlFor="exam-search" className="visually-hidden">{t('exams.search')}</label>
                  <input id="exam-search" type="search" placeholder={t('exams.search')} value={searchText} onChange={(e) => setSearchText(e.target.value)} />
                </div>
                <button type="submit" className="secondary">{t('common.search')}</button>
              </form>
            </div>
          </div>

          <ErrorMessage message={error ? t('exams.load_error', { message: error.message }) : null} />
          {loading && !data && <p className="muted" role="status">{t('common.loading')}</p>}
          {data && exams.length === 0 && (
            <div className="panel empty-state"><div className="empty-icon" aria-hidden="true">📝</div>
              <p>{scope === 'mine' ? t('exams.none_mine') : scope === 'taken' ? t('exams.none_taken') : t('exams.none')}</p>
              <Link to="/exams/new">{t('exams.create_one')}</Link></div>
          )}
          {exams.length > 0 && (
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col" className="status-cell"><span className="visually-hidden">{t('exams.col_status')}</span></th>
                  <th scope="col">{t('exams.col_title')}</th>
                  <th scope="col">{t('exams.col_format')}</th>
                  <th scope="col" className="col-hide-sm">{t('exams.col_questions')}</th>
                  <th scope="col" className="col-hide-sm">{t('exams.col_time')}</th>
                  <th scope="col" className="col-hide-sm">{t('exams.col_taken')}</th>
                </tr>
              </thead>
              <tbody>
                {exams.map((exam) => <ExamRow key={exam.id} exam={exam} />)}
              </tbody>
            </table>
          )}
          <Pagination meta={data?.meta} onPage={(p) => setQuery({ page: String(p) })} label={t('exams.pages')} />
        </div>

        <aside className="panel" aria-label={t('exams.your_progress')}>
          <div className="panel-head"><h2>{t('exams.your_progress')}</h2></div>
          <div className="panel-body" style={{ display: 'grid', justifyItems: 'center' }}>
            <div className="ring" style={{ '--pct': average ?? 0 }}>
              <span>{average == null ? '—' : `${num(average)}%`}<small>{t('exams.average')}</small></span>
            </div>
            <div className="mini-stats" style={{ width: '100%' }}>
              <div><strong>{num(summary?.exams.taken ?? 0)}</strong><span>{t('exams.taken')}</span></div>
              <div><strong>{num(summary?.exams.created ?? 0)}</strong><span>{t('exams.created')}</span></div>
              <div><strong>{num(summary?.recent_attempts?.filter((a) => a.status === 'submitted').length ?? 0)}</strong><span>{t('exams.pending')}</span></div>
            </div>
          </div>
        </aside>
      </div>
    </main>
  )
}

function ExamRow({ exam }) {
  const { t, num } = useI18n()
  const attempt = exam.my_attempt
  const status = !attempt ? null : attempt.status === 'in_progress'
    ? <span className="status-busy" title={t('exams.in_progress')} aria-label={t('exams.in_progress')}>◐</span>
    : <span className="status-done" title={t('exams.your_score', { score: attempt.score, max: attempt.max_score })} aria-label={t('exams.done')}>✓</span>
  return (
    <tr>
      <td className="status-cell">{status}</td>
      <td>
        <Link to={`/exams/${exam.id}`} style={{ fontWeight: 600, color: 'var(--text)' }}>{exam.title}</Link>
        <div className="small muted">
          {t('exams.by', { name: exam.is_owner ? t('common.you') : authorName(exam.author, t) })}
          {exam.course && <> · {exam.course.code}</>}
          {exam.visibility === 'private' && <> · 🔒 {t('exams.private')}</>}
          {attempt && attempt.status !== 'in_progress' && <> · <strong>{t('exams.your_score', { score: attempt.score, max: attempt.max_score })}</strong></>}
        </div>
      </td>
      <td><span className={`tag ${exam.format}`}>{t(FORMAT_KEYS[exam.format])}</span></td>
      <td className="col-hide-sm">{num(exam.question_count)}</td>
      <td className="col-hide-sm">{t('common.minutes', { count: exam.duration_minutes })}</td>
      <td className="col-hide-sm">{num(exam.attempts_count)}</td>
    </tr>
  )
}
