import { Link } from 'react-router-dom'
import { getSummary } from '../api/profile.js'
import { useAuth } from '../auth/AuthContext.jsx'
import ErrorMessage from '../components/ErrorMessage.jsx'
import Heatmap from '../dashboard/Heatmap.jsx'
import { usePolling } from '../hooks/usePolling.js'
import { useI18n } from '../i18n/I18nContext.jsx'
import { initials, timeAgo } from '../utils/format.js'

const idle = () => null

/** /profile — your study profile: numbers, activity calendar, recent exam results. */
export default function ProfilePage() {
  const { user } = useAuth()
  const { t, num, lang } = useI18n()
  const { data: s, error } = usePolling((signal) => getSummary({ signal, days: 371 }), { key: 'profile', nextDelay: idle })
  const pct = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0)

  return (
    <main className="container profile">
      <aside className="card profile-card">
        <span className="avatar lg" aria-hidden="true">{initials(user?.name)}</span>
        <h1>{user?.name}</h1>
        <p className="small muted">{user?.email}</p>
        {s && <p className="small muted">{t('profile.member_since', { when: new Date(s.member_since).toLocaleDateString(lang === 'bn' ? 'bn-BD' : 'en-GB', { month: 'long', year: 'numeric' }) })}</p>}
        <ul className="kv">
          <li><span>{t('profile.posts')}</span><strong>{num(s?.community.posts ?? 0)}</strong></li>
          <li><span>{t('profile.comments')}</span><strong>{num(s?.community.comments ?? 0)}</strong></li>
          <li><span>{t('profile.votes')}</span><strong>{num(s?.community.votes_received ?? 0)}</strong></li>
          <li><span>{t('profile.questions')}</span><strong>{num(s?.questions_asked ?? 0)}</strong></li>
        </ul>
        <div className="actions" style={{ marginTop: '1rem', justifyContent: 'center' }}>
          <Link className="button-link secondary sm" to="/uploads">{t('nav.uploads')}</Link>
          <Link className="button-link secondary sm" to="/discuss?author=me">{t('discuss.mine')}</Link>
        </div>
      </aside>

      <div>
        <ErrorMessage message={error ? error.message : null} />
        <div className="big-stats">
          <section className="card big-stat">
            <span className="label">{t('profile.materials')}</span>
            <div className="stat-value">{num(s?.uploads.total ?? 0)}</div>
            <div className="small muted">{t('profile.shared_ready', { shared: s?.uploads.shared ?? 0, ready: s?.uploads.ready ?? 0 })}</div>
            <div className="progress-bar"><span style={{ width: `${pct(s?.uploads.shared, s?.uploads.total)}%` }} /></div>
          </section>
          <section className="card big-stat">
            <span className="label">{t('profile.exams_taken')}</span>
            <div className="stat-value">{num(s?.exams.taken ?? 0)}</div>
            <div className="small muted">{t('profile.exams_created', { count: s?.exams.created ?? 0 })}</div>
            <div className="progress-bar"><span style={{ width: `${Math.min(100, (s?.exams.taken ?? 0) * 10)}%`, background: 'var(--mcq)' }} /></div>
          </section>
          <section className="card big-stat">
            <span className="label">{t('profile.average')}</span>
            <div className="stat-value">{s?.exams.average_percent == null ? '—' : `${num(s.exams.average_percent)}%`}</div>
            <div className="small muted">{t('profile.average_note')}</div>
            <div className="progress-bar"><span style={{ width: `${s?.exams.average_percent ?? 0}%`, background: 'var(--ok)' }} /></div>
          </section>
        </div>

        <section className="panel">
          <div className="panel-head"><h2>{t('home.activity')}</h2><span className="small muted">{t('profile.last_year')}</span></div>
          <div className="panel-body">{s ? <Heatmap days={s.activity} /> : <p className="muted small">{t('common.loading')}</p>}</div>
        </section>

        <section className="panel">
          <div className="panel-head"><h2>{t('profile.recent')}</h2><Link className="small" to="/exams?scope=taken">{t('common.view_all')}</Link></div>
          {s && s.recent_attempts.length === 0 && <p className="empty-state small">{t('profile.no_attempts')}</p>}
          <ul className="row-list">
            {s?.recent_attempts.map((a) => (
              <li key={a.id}>
                <span className="grow">
                  <Link className="title" to={`/attempts/${a.id}`}>{a.exam?.title ?? t('profile.deleted_exam')}</Link>
                  <span className="small muted">{timeAgo(a.submitted_at, lang)}{a.status === 'submitted' && ` · ${t('attempt.awaiting')}`}</span>
                </span>
                <strong>{num(a.score)}<span className="muted">/{num(a.max_score)}</span></strong>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  )
}
