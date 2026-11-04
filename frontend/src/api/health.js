import { ApiError, apiRequest } from './client.js'

/**
 * GET /api/health → { status, service, database, ai_service }.
 * A 503 (database down) still carries this body, so it is returned instead of thrown.
 * Returns null when the server can't be reached at all.
 */
export async function getHealth({ signal } = {}) {
  try {
    return await apiRequest('/api/health', { signal, notifyUnauthorized: false })
  } catch (error) {
    if (error instanceof ApiError) {
      return error.data && typeof error.data === 'object' ? error.data : null
    }
    throw error // AbortError
  }
}
