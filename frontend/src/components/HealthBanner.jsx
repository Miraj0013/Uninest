import { useEffect, useState } from 'react'
import { API_URL } from '../api/client.js'
import { getHealth } from '../api/health.js'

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

/** Checks GET /api/health on start and then every minute; one request at a time. */
export default function HealthBanner() {
  const [health, setHealth] = useState(undefined) // undefined = not checked yet

  useEffect(() => {
    let stopped = false
    let timer = null
    let controller = null

    async function check() {
      controller = new AbortController()
      try {
        const result = await getHealth({ signal: controller.signal })
        if (!stopped) setHealth(result)
      } catch {
        return // aborted while leaving the page
      }
      if (!stopped) timer = setTimeout(check, CHECK_EVERY_MS)
    }
    check()

    return () => {
      stopped = true
      clearTimeout(timer)
      controller?.abort()
    }
  }, [])

  const message = health === undefined ? null : healthMessage(health)
  if (!message) return null
  return <div className="banner" role="status">{message}</div>
}
