import { useEffect, useState } from 'react'
import { hasFilters } from './filters.js'
import { MATERIAL_TYPES } from './status.js'
import { useI18n } from '../i18n/I18nContext.jsx'

/**
 * Search box and filter menus. Menus apply at once; the search applies on submit (so typing
 * doesn't send a request per key). Choosing another course clears the section, because a
 * section belongs to one course.
 */
export default function MaterialFilters({ filters, onChange, catalog }) {
  const { t } = useI18n()
  const [search, setSearch] = useState(filters.search ?? '')
  useEffect(() => setSearch(filters.search ?? ''), [filters.search])

  const course = catalog.courses.find((c) => String(c.id) === filters.course_id)
  const sections = course?.sections ?? []
  const set = (key) => (event) => {
    const next = { ...filters, [key]: event.target.value }
    if (key === 'course_id') delete next.section_id
    onChange(next)
  }

  return (
    <form className="filters" role="search" aria-label={t('Search and filter materials')}
      onSubmit={(event) => { event.preventDefault(); onChange({ ...filters, search }) }}>
      <div className="field filter-search">
        <label htmlFor="filter-search">{t('Search title or topic')}</label>
        <div className="actions">
          <input id="filter-search" type="search" value={search} maxLength={100} onChange={(e) => setSearch(e.target.value)} />
          <button type="submit" className="secondary">{t('Search')}</button>
        </div>
      </div>
      <div className="field">
        <label htmlFor="filter-course">{t('Course')}</label>
        <select id="filter-course" value={filters.course_id ?? ''} onChange={set('course_id')} disabled={catalog.loading}>
          <option value="">{t('All courses')}</option>
          {catalog.courses.map((c) => <option key={c.id} value={c.id}>{c.code} {c.title}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="filter-section">{t('Section')}</label>
        <select id="filter-section" value={filters.section_id ?? ''} onChange={set('section_id')} disabled={!course}>
          <option value="">{course ? t('All sections') : t('Choose a course first')}</option>
          {sections.map((s) => <option key={s.id} value={s.id}>Section {s.name}{s.teacher ? ` (${s.teacher.name})` : ''}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="filter-teacher">{t('Teacher')}</label>
        <select id="filter-teacher" value={filters.teacher_id ?? ''} onChange={set('teacher_id')} disabled={catalog.loading}>
          <option value="">{t('All teachers')}</option>
          {catalog.teachers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="filter-type">{t('Material type')}</label>
        <select id="filter-type" value={filters.material_type ?? ''} onChange={set('material_type')}>
          <option value="">{t('All types')}</option>
          {MATERIAL_TYPES.map((mt) => <option key={mt.value} value={mt.value}>{t(mt.label)}</option>)}
        </select>
      </div>
      {hasFilters(filters) && (
        <div className="filter-clear">
          <button type="button" className="secondary" onClick={() => onChange({})}>{t('Clear filters')}</button>
        </div>
      )}
      {catalog.error && <p className="error small filter-note" role="alert">Courses and teachers could not be loaded: {catalog.error.message}</p>}
    </form>
  )
}
