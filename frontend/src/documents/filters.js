/**
 * Material filters live in the page URL (?course_id=3&search=heaps&page=2), so they survive
 * pagination, reloads and the back button. Laravel does the filtering; React only passes them on.
 */
export const FILTER_KEYS = ['search', 'course_id', 'section_id', 'teacher_id', 'material_type']

/** { page, filters } from URLSearchParams. */
export function readQuery(searchParams) {
  const page = Math.max(1, Number.parseInt(searchParams.get('page') ?? '1', 10) || 1)
  const filters = {}
  for (const key of FILTER_KEYS) {
    const value = searchParams.get(key)
    if (value !== null && value.trim() !== '') filters[key] = value
  }
  return { page, filters }
}

/** URL parameters for these filters and page (empty values and page 1 are left out). */
export function writeQuery(filters, page = 1) {
  const params = {}
  for (const key of FILTER_KEYS) {
    const value = filters[key]
    if (value !== undefined && value !== null && String(value).trim() !== '') params[key] = String(value).trim()
  }
  if (page > 1) params.page = String(page)
  return params
}

export function hasFilters(filters) {
  return FILTER_KEYS.some((key) => filters[key] !== undefined && filters[key] !== '')
}
