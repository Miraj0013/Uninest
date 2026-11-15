import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { listDocuments } from '../api/documents.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import Pagination from '../components/Pagination.jsx'
import { catalogLine, displayName, MATERIAL_TYPES, materialTypeLabel } from '../documents/status.js'
import { useCatalog } from '../hooks/useCatalog.js'
import { usePolling } from '../hooks/usePolling.js'

const TYPE_ICONS = { slides: '🖥', lecture_notes: '📒', handout: '📄', study_guide: '🧭', other: '📎' }
const idle = () => null

/**
 * Library (/library): every shared material, organised by course (left), then section and
 * material type, with search. Each material opens in the reader. Filters live in the URL.
 */
export default function LibraryPage() {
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
    <div className="library">
      <aside className="library-nav card" aria-label="Courses">
        <h2>Courses</h2>
        <ul>
          <li><button type="button" className={!filters.course_id ? 'nav-item active' : 'nav-item'} onClick={() => setQuery({ course_id: '', section_id: '' })}>All materials</button></li>
          {courses.map((c) => (
            <li key={c.id}>
              <button type="button" className={filters.course_id === String(c.id) ? 'nav-item active' : 'nav-item'}
                onClick={() => setQuery({ course_id: c.id, section_id: '' })}>
                <span className="nav-code">{c.code}</span> <span className="small">{c.title}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <main className="library-main">
        <div className="page-head">
          <h1>{course ? `${course.code} ${course.title}` : 'Library'}</h1>
          <Link className="button-link" to="/uploads">⬆ Share a material</Link>
        </div>
        {course?.sections?.length > 0 && (
          <div className="chips-row" aria-label="Sections">
            <button type="button" className={!filters.section_id ? 'pill active' : 'pill'} onClick={() => setQuery({ section_id: '' })}>All sections</button>
            {course.sections.map((s) => (
              <button key={s.id} type="button" className={filters.section_id === String(s.id) ? 'pill active' : 'pill'} onClick={() => setQuery({ section_id: s.id })}>
                Section {s.name}{s.teacher ? ` · ${s.teacher.name}` : ''}
              </button>
            ))}
          </div>
        )}
        <div className="toolbar">
          <div className="tabs" role="tablist" aria-label="Material type">
            <button type="button" role="tab" aria-selected={!filters.material_type} className={!filters.material_type ? 'tab active' : 'tab'} onClick={() => setQuery({ material_type: '' })}>All types</button>
            {MATERIAL_TYPES.map((t) => (
              <button key={t.value} type="button" role="tab" aria-selected={filters.material_type === t.value}
                className={filters.material_type === t.value ? 'tab active' : 'tab'} onClick={() => setQuery({ material_type: t.value })}>{t.label}</button>
            ))}
          </div>
          <form role="search" className="search" onSubmit={(e) => { e.preventDefault(); setQuery({ search: searchText.trim() }) }}>
            <label htmlFor="library-search" className="visually-hidden">Search materials</label>
            <input id="library-search" type="search" placeholder="Search title or topic" value={searchText} onChange={(e) => setSearchText(e.target.value)} />
            <button type="submit" className="secondary">Search</button>
          </form>
        </div>

        <ErrorMessage message={error ? `Could not load materials: ${error.message}` : null} />
        {loading && !data && <p className="muted" role="status">Loading…</p>}
        {data && documents.length === 0 && (
          <div className="card empty"><p>No materials here yet.</p><p className="small"><Link to="/uploads">Share one</Link> to get your classmates started.</p></div>
        )}
        <ul className="material-grid">
          {documents.map((d) => (
            <li key={d.id} className="material-card">
              <div className="material-icon" aria-hidden="true">{TYPE_ICONS[d.material_type] ?? '📄'}</div>
              <div className="material-body">
                <h2 className="material-title">{displayName(d)}</h2>
                {catalogLine(d) && <p className="small muted">{catalogLine(d)}</p>}
                <p className="small">
                  {materialTypeLabel(d.material_type) && <span className="chip">{materialTypeLabel(d.material_type)}</span>}
                  {d.topic && <span> {d.topic}</span>}
                </p>
                <p className="small muted">{d.page_count ? `${d.page_count} pages · ` : ''}by {d.is_owner ? 'you' : (d.uploader?.name ?? 'a former student')}</p>
              </div>
              {d.status === 'ready'
                ? <Link className="button-link" to={`/materials/${d.id}`} aria-label={`Read ${displayName(d)}`}>Read</Link>
                : <span className="badge busy">Indexing…</span>}
            </li>
          ))}
        </ul>
        <Pagination meta={data?.meta} onPage={(p) => setQuery({ page: String(p) })} label="Library pages" />
      </main>
    </div>
  )
}
