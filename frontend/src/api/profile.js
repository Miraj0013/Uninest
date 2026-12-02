import { apiRequest } from './client.js'

/** Your dashboard numbers and 12-week activity calendar (Laravel ProfileController). */
export async function getSummary({ signal, days } = {}) {
  return (await apiRequest(`/api/me/summary${days ? `?days=${encodeURIComponent(days)}` : ''}`, { signal })).data
}
