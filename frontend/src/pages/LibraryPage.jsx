import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { listDocuments } from '../api/documents.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import Pagination from '../components/Pagination.jsx'
import { displayName, MATERIAL_TYPES } from '../documents/status.js'
import { useCatalog } from '../hooks/useCatalog.js'
import { usePolling } from '../hooks/usePolling.js'
import { useI18n } from '../i18n/I18nContext.jsx'
import { timeAgo } from '../utils/format.js'

const idle = () => null

/**
 * Library (/library): every shared material as a sortable-looking table, organised by course
 * (left), section (pills) and material type (tabs), with search. Filters live in the URL.
 */
export default function LibraryPage() {
  const { t, num, lang } = useI18n()
  const [params, setParams] = useSearchParams()
  const { courses } = useCatalog()
  const filters = {
    course_id: params.get('course_id') ?? '',
    section_id: params.get('section_id') ?? '',
    material_type: params.get('material_type') ?? '',
    search: params.get('search') ?? '',
  }
  const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1)
  const [searchText, setSearchText] = useState(filters.search)
  useEffect(() => setSearchText(filters.search), [filters.search])

  const { data, error, loading } = usePolling((signal) => listDocuments({ scope: 'shared', page, ...filters }, { signal }),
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

  const course = courses.find((c) => String(c.id) === filters.course_id)
  const documents = (data?.data ?? []).filter((d) => d.status === 'ready' || d.is_owner)
  return (
    <div className="container library">
      <nav className="side-nav course-tree" aria-label={t('common.courses')}>
        <h3>{t('common.courses')}</h3>
        <button type="button" aria-current={!filters.course_id} onClick={() => setQuery({ course_id: '', section_id: '' })}>📚 {t('library.all')}</button>
        {courses.map((c) => (
          <button key={c.id} type="button" aria-current={filters.course_id === String(c.id)} onClick={() => setQuery({ course_id: c.id, section_id: '' })}>
            <span><span className="code">{c.code}</span><span className="name">{c.title}</span></span>
          </button>
        ))}
      </nav>

      <main>
        <div className="lib-head">
          <div>
            <p className="crumbs">{t('nav.library')}{course && <> / {course.code}</>}</p>
            <h1>{course ? course.title : t('library.heading')}</h1>
            <p className="muted">{data ? t('library.count', { count: data.meta?.total ?? documents.length }) : t('common.loading')}</p>
          </div>
          <Link className="button-link" to="/uploads">＋ {t('library.share')}</Link>
        </div>

        {course?.sections?.length > 0 && (
          <div className="actions" style={{ marginBottom: '0.75rem' }} aria-label={t('library.sections')}>
            <div className="segmented">
              <button type="button" aria-pressed={!filters.section_id} onClick={() => setQuery({ section_id: '' })}>{t('library.all_sections')}</button>
              {course.sections.map((s) => (
                <button key={s.id} type="button" aria-pressed={filters.section_id === String(s.id)} onClick={() => setQuery({ section_id: s.id })}
                  title={s.teacher?.name}>{t('library.section', { name: s.name })}</button>
              ))}
            </div>
          </div>
        )}

        <div className="toolbar">
          <div className="underline-tabs" role="tablist" aria-label={t('library.type')} style={{ marginBottom: 0, flex: '1 1 auto' }}>
            <button type="button" role="tab" aria-selected={!filters.material_type} onClick={() => setQuery({ material_type: '' })}>{t('library.all_types')}</button>
            {MATERIAL_TYPES.map((type) => (
              <button key={type.value} type="button" role="tab" aria-selected={filters.material_type === type.value}
                onClick={() => setQuery({ material_type: type.value })}>{t(`type.${type.value}`)}</button>
            ))}
          </div>
          <form role="search" className="actions" onSubmit={(e) => { e.preventDefault(); setQuery({ search: searchText.trim() }) }}>
            <div className="search-input">
              <label htmlFor="library-search" className="visually-hidden">{t('library.search')}</label>
              <input id="library-search" type="search" placeholder={t('library.search')} value={searchText} onChange={(e) => setSearchText(e.target.value)} />
            </div>
            <button type="submit" className="secondary">{t('common.search')}</button>
          </form>
        </div>

        <ErrorMessage message={error ? t('library.load_error', { message: error.message }) : null} />
        {loading && !data && <p className="muted" role="status">{t('common.loading')}</p>}
        {data && documents.length === 0 && (
          <div className="panel empty-state"><div className="empty-icon" aria-hidden="true">📭</div>
            <p>{t('library.empty')}</p><Link to="/uploads">{t('library.share_first')}</Link></div>
        )}
        {documents.length > 0 && (
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">{t('library.col_name')}</th>
                <th scope="col" className="col-hide-sm">{t('library.col_course')}</th>
                <th scope="col" className="col-hide-sm">{t('library.col_pages')}</th>
                <th scope="col" className="col-hide-sm">{t('library.col_shared')}</th>
                <th scope="col"><span className="visually-hidden">{t('common.actions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {documents.map((d) => (
                <tr key={d.id}>
                  <td>
                    <div className="name-cell">
                      <span className={`file-icon ${d.material_type ?? ''}`} aria-hidden="true">PDF</span>
                      <div style={{ minWidth: 0 }}>
                        {d.status === 'ready' ? <Link to={`/materials/${d.id}`}>{displayName(d)}</Link> : <strong>{displayName(d)}</strong>}
                        <div className="small muted">
                          {d.material_type && <span className="chip">{t(`type.${d.material_type}`)}</span>} {d.topic}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="col-hide-sm small">{d.course ? <><strong>{d.course.code}</strong>{d.section && <span className="muted"> · {t('library.section', { name: d.section.name })}</span>}</> : <span className="muted">—</span>}</td>
                  <td className="col-hide-sm small">{d.page_count ? num(d.page_count) : '—'}</td>
                  <td className="col-hide-sm small">{d.is_owner ? t('common.you') : (d.uploader?.name ?? t('common.former_student'))}<div className="muted">{timeAgo(d.created_at, lang)}</div></td>
                  <td style={{ textAlign: 'right' }}>
                    {d.status === 'ready'
                      ? <Link className="button-link secondary sm" to={`/materials/${d.id}`} aria-label={t('library.read_named', { name: displayName(d) })}>{t('common.read')}</Link>
                      : <span className="badge busy">{t('library.indexing')}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Pagination meta={data?.meta} onPage={(p) => setQuery({ page: String(p) })} label={t('library.pages')} />
      </main>
    </div>
  )
}
