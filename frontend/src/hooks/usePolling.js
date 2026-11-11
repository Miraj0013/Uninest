import { useCallback, useEffect, useRef, useState } from 'react'

/** While the tab is hidden, wait at least this long between requests (polling never stops). */
export const HIDDEN_MIN_DELAY_MS = 15_000

/**
 * Run `task(signal)` now, then again whenever `nextDelay(result)` asks for it.
 *
 * - `nextDelay({ data, error })` returns milliseconds until the next run, or null to go idle.
 * - Requests never overlap: the next one is scheduled only after the previous one finished,
 *   and `refresh()` during a running request waits for it, then runs once more.
 * - Leaving the page (unmount) or changing `key` aborts the running request and clears the
 *   timer; answers that arrive late are ignored.
 * - While the tab is hidden, delays are at least HIDDEN_MIN_DELAY_MS; when it becomes
 *   visible again, a scheduled run happens at once.
 *
 * Returns { data, error, loading, refresh }. `data` keeps the last good result when a
 * later run fails.
 */
export function usePolling(task, { key, nextDelay } = {}) {
  const [state, setState] = useState({ data: undefined, error: null, loading: true })
  const taskRef = useRef(task)
  const nextDelayRef = useRef(nextDelay)
  const refreshRef = useRef(() => {})
  taskRef.current = task
  nextDelayRef.current = nextDelay

  useEffect(() => {
    let stopped = false
    let running = false
    let refreshWanted = false
    let timer = null
    let controller = null

    async function run() {
      clearTimeout(timer)
      timer = null
      if (running) {
        refreshWanted = true
        return
      }
      running = true
      controller = new AbortController()
      const result = { data: undefined, error: null }
      try {
        result.data = await taskRef.current(controller.signal)
      } catch (error) {
        if (error?.name === 'AbortError' || stopped) {
          running = false
          return
        }
        result.error = error
      }
      running = false
      if (stopped) return

      setState((previous) => ({
        data: result.error ? previous.data : result.data,
        error: result.error,
        loading: false,
      }))
      if (refreshWanted) {
        refreshWanted = false
        run()
        return
      }
      schedule(result)
    }

    function schedule(result) {
      let delay = nextDelayRef.current ? nextDelayRef.current(result) : null
      if (delay === null || delay === undefined) return
      if (document.visibilityState === 'hidden') delay = Math.max(delay, HIDDEN_MIN_DELAY_MS)
      timer = setTimeout(run, delay)
    }

    function onVisibilityChange() {
      if (document.visibilityState === 'visible' && timer !== null) run()
    }

    refreshRef.current = run
    setState((previous) => ({ ...previous, loading: true }))
    document.addEventListener('visibilitychange', onVisibilityChange)
    run()

    return () => {
      stopped = true
      clearTimeout(timer)
      controller?.abort()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      refreshRef.current = () => {}
    }
  }, [key])

  const refresh = useCallback(() => refreshRef.current(), [])
  return { ...state, refresh }
}
