import { apiRequest } from './client.js'

/** The academic catalog (read-only, managed by the university through Laravel seeders). */

/** Courses with their sections: [{ id, code, title, sections: [{ id, name, teacher: { id, name, initials } | null }] }] */
export async function getCourses({ signal } = {}) {
  return (await apiRequest('/api/courses', { signal })).data
}

/** [{ id, name, initials }] */
export async function getTeachers({ signal } = {}) {
  return (await apiRequest('/api/teachers', { signal })).data
}
