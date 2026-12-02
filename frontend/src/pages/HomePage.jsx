import { Link } from 'react-router-dom'
import { listDocuments } from '../api/documents.js'
import { FORMAT_KEYS, listExams } from '../api/exams.js'
import { listPosts } from '../api/feed.js'
import { getSummary } from '../api/profile.js'
import { useAuth } from '../auth/AuthContext.jsx'
import Heatmap from '../dashboard/Heatmap.jsx'
import { displayName } from '../documents/status.js'
import { usePolling } from '../hooks/usePolling.js'
import { useI18n } from '../i18n/I18nContext.jsx'
import { authorName, timeAgo } from '../utils/format.js'

const once = () => null
const useOnce = (key, task) => usePolling(task, { key, nextDelay: once })

/** Home (/): a personal dashboard — greeting, numbers, activity, things to study next. */
export default function HomePage() {
  const { user } = useAuth()
  const { t, num, lang } = useI18n()
  const summary = useOnce('summary', (signal) => getSummary({ signal })).data
  const materials = useOnce('home-materials', (signal) => listDocuments({ scope: 'shared', page: 1 }, { signal })).data
  const exams = useOnce('home-exams', (signal) => listExams({ scope: 'public' }, { signal })).data
  const posts = useOnce('home-posts', (signal) => listPosts({ sort: 'top' }, { signal })).data

  const hour = new Date().getHours()
  const greeting = t(hour < 12 ? 'home.morning' : hour < 18 ? 'home.afternoon' : 'home.evening', { name: user?.name?.split(' ')[0] ?? '' })
  const ready = (materials?.data ?? []).filter((d) => d.status === 'ready').slice(0, 5)
  const openExams = (exams?.data ?? []).filter((e) => !e.my_attempt).slice(0, 4)
  const stats = [
    { label: t('home.stat_uploads'), value: summary?.uploads.total },
    { label: t('home.stat_exams'), value: summary?.exams.taken },
    { label: t('home.stat_average'), value: summary?.exams.average_percent == null ? '—' : `${num(summary.exams.average_percent)}%` },
    { label: t('home.stat_questions'), value: summary?.questions_asked },
  ]

  return (
    <main className="container">
      <section className="hello" aria-labelledby="hello-heading">
        <div>
          <h1 id="hello-heading">{greeting}</h1>
          <p>{t('home.tagline')}</p>
        </div>
        <div className="actions">
          <Link className="button-link" to="/library">{t('home.open_library')}</Link>
          <Link className="button-link secondary" to="/exams/new">{t('home.create_exam')}</Link>
        </div>
      </section>

      <div className="stat-strip">
        {stats.map((s) => (
          <div key={s.label}><span className="label">{s.label}</span><span className="stat-value">{s.value === undefined ? '…' : typeof s.value === 'number' ? num(s.value) : s.value}</span></div>
        ))}
      </div>

      <div className="dash-grid">
        <div>
          <section className="panel" aria-labelledby="continue-heading">
            <div className="panel-head"><h2 id="continue-heading">{t('home.continue')}</h2><Link className="small" to="/library">{t('common.view_all')}</Link></div>
            {materials && ready.length === 0 && <p className="empty-state small">{t('home.no_materials')}</p>}
            <ul className="row-list">
              {ready.map((d) => (
                <li key={d.id}>
                  <span className={`file-icon ${d.material_type ?? ''}`} aria-hidden="true">PDF</span>
                  <span className="grow">
                    <Link className="title" to={`/materials/${d.id}`}>{displayName(d)}</Link>
                    <span className="small muted">{[d.course?.code, d.page_count ? t('common.pages', { count: d.page_count }) : null].filter(Boolean).join(' · ')}</span>
                  </span>
                  <Link className="button-link secondary sm" to={`/materials/${d.id}`}>{t('common.read')}</Link>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel" aria-labelledby="trending-heading">
            <div className="panel-head"><h2 id="trending-heading">{t('home.trending')}</h2><Link className="small" to="/discuss">{t('nav.discuss')} →</Link></div>
            <ul className="row-list">
              {(posts?.data ?? []).slice(0, 4).map((p) => (
                <li key={p.id}>
                  <span className={`vote-score${p.score > 0 ? ' pos' : ''}`} style={{ minWidth: '2rem', textAlign: 'center' }}>{num(p.score)}</span>
                  <span className="grow">
                    <Link className="title" to={`/posts/${p.id}`}>{p.title}</Link>
                    <span className="small muted">{authorName(p.author, t)} · {timeAgo(p.created_at, lang)} · {t('common.comments', { count: p.comments_count })}</span>
                  </span>
                </li>
              ))}
            </ul>
            {posts && posts.data.length === 0 && <p className="empty-state small">{t('discuss.empty')}</p>}
          </section>
        </div>

        <div>
          <section className="panel" aria-labelledby="activity-heading">
            <div className="panel-head"><h2 id="activity-heading">{t('home.activity')}</h2><span className="small muted">{t('home.last_weeks')}</span></div>
            <div className="panel-body">{summary ? <Heatmap days={summary.activity} /> : <p className="muted small">…</p>}</div>
          </section>

          <section className="panel" aria-labelledby="exams-heading">
            <div className="panel-head"><h2 id="exams-heading">{t('home.exams_for_you')}</h2><Link className="small" to="/exams">{t('common.view_all')}</Link></div>
            {exams && openExams.length === 0 && <p className="empty-state small">{t('home.no_open_exams')}</p>}
            <ul className="row-list">
              {openExams.map((e) => (
                <li key={e.id}>
                  <span className="grow">
                    <Link className="title" to={`/exams/${e.id}`}>{e.title}</Link>
                    <span className="small"><span className={`tag ${e.format}`}>{t(FORMAT_KEYS[e.format])}</span> <span className="muted">· {t('common.minutes', { count: e.duration_minutes })}</span></span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </main>
  )
}
