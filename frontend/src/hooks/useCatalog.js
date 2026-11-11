import { useEffect, useState } from 'react'
import { getCourses, getTeachers } from '../api/catalog.js'

/**
 * Loads courses (with sections) and teachers once for a page.
 * Returns { courses, teachers, loading, error }; lists are empty until loaded.
 */
export function useCatalog() {
  const [state, setState] = useState({ courses: [], teachers: [], loading: true, error: null })

  useEffect(() => {
    const controller = new AbortController()
    Promise.all([getCourses({ signal: controller.signal }), getTeachers({ signal: controller.signal })])
      .then(([courses, teachers]) => setState({ courses, teachers, loading: false, error: null }))
      .catch((error) => {
        if (error?.name === 'AbortError') return
        setState({ courses: [], teachers: [], loading: false, error })
      })
    return () => controller.abort()
  }, [])

  return state
}
