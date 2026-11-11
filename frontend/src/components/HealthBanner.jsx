import { API_URL } from '../api/client.js'
import { getHealth } from '../api/health.js'
import { usePolling } from '../hooks/usePolling.js'

const CHECK_EVERY_MS = 60_000

/** Explains what doesn't work right now. Shows nothing while everything is fine. */
export function healthMessage(health) {
  if (health === null) {
    return `Cannot reach the UniNest server (${API_URL}). Start it with backend/serve.sh.`
  }
  if (health.database !== 'ok') {
    return "The server's database is unavailable. Nothing can be saved right now."
  }
  if (health.ai_service === 'unavailable') {
    return 'The AI service is not running. Uploads are saved, but indexing and answers wait until it is back.'
  }
  if (health.ai_service === 'misconfigured') {
    return 'The AI service is misconfigured (check UNINEST_AI_URL in backend/.env).'
  }
  return null
}

/** Checks GET /api/health on start and then every minute (usePolling: one request at a time). */
export default function HealthBanner() {
  const { data: health } = usePolling((signal) => getHealth({ signal }), { nextDelay: () => CHECK_EVERY_MS })

  const message = health === undefined ? null : healthMessage(health)
  if (!message) return null
  return <div className="banner" role="status">{message}</div>
}
