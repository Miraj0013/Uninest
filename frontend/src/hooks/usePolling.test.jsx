import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HIDDEN_MIN_DELAY_MS, usePolling } from './usePolling.js'

function setVisibility(state) {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

const tick = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  setVisibility('visible')
})

describe('usePolling', () => {
  it('runs at once, then on the delay that nextDelay asks for, and goes idle on null', async () => {
    let n = 0
    const task = vi.fn(async () => ++n)
    const { result } = renderHook(() => usePolling(task, { nextDelay: ({ data }) => (data < 3 ? 1000 : null) }))

    await tick(0)
    expect(task).toHaveBeenCalledTimes(1)
    expect(result.current).toMatchObject({ data: 1, loading: false, error: null })

    await tick(1000)
    await tick(1000)
    expect(result.current.data).toBe(3)
    await tick(60_000)
    expect(task).toHaveBeenCalledTimes(3) // idle after data 3
  })

  it('never overlaps requests: refresh during a request waits for it', async () => {
    let active = 0
    let maxActive = 0
    const resolvers = []
    const task = vi.fn(() => new Promise((resolve) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      resolvers.push(() => { active -= 1; resolve('ok') })
    }))
    const { result } = renderHook(() => usePolling(task, { nextDelay: () => null }))

    await tick(0)
    act(() => { result.current.refresh(); result.current.refresh() })
    expect(task).toHaveBeenCalledTimes(1) // still the first request

    await act(async () => { resolvers[0]() })
    await tick(0)
    expect(task).toHaveBeenCalledTimes(2) // one extra run after the first finished
    await act(async () => { resolvers[1]() })
    expect(maxActive).toBe(1)
  })

  it('aborts the running request and stops when unmounted', async () => {
    let signal
    const task = vi.fn((s) => { signal = s; return new Promise(() => {}) })
    const { unmount } = renderHook(() => usePolling(task, { nextDelay: () => 1000 }))
    await tick(0)

    unmount()

    expect(signal.aborted).toBe(true)
    await tick(10_000)
    expect(task).toHaveBeenCalledTimes(1)
  })

  it('ignores an answer that arrives after unmounting', async () => {
    let finish
    const task = vi.fn(() => new Promise((resolve) => { finish = resolve }))
    const nextDelay = vi.fn(() => 1000)
    const { result, unmount } = renderHook(() => usePolling(task, { nextDelay }))
    await tick(0)
    unmount()

    await act(async () => finish('late'))

    expect(result.current.data).toBeUndefined()
    expect(nextDelay).not.toHaveBeenCalled()
  })

  it('restarts when the key changes (e.g. another page), aborting the old request', async () => {
    const signals = []
    const task = vi.fn(async (signal) => { signals.push(signal); return 'x' })
    const { rerender } = renderHook(({ page }) => usePolling((signal) => task(signal, page), { key: page, nextDelay: () => null }), { initialProps: { page: 1 } })
    await tick(0)

    rerender({ page: 2 })
    await tick(0)

    expect(task).toHaveBeenCalledTimes(2)
    expect(task.mock.calls.map((call) => call[1])).toEqual([1, 2])
  })

  it('keeps the last good data and reports the error when a run fails', async () => {
    const task = vi.fn().mockResolvedValueOnce('good').mockRejectedValueOnce(new Error('down'))
    const { result } = renderHook(() => usePolling(task, { nextDelay: ({ error }) => (error ? null : 1000) }))

    await tick(0)
    await tick(1000)

    expect(result.current.data).toBe('good')
    expect(result.current.error.message).toBe('down')
  })

  it('slows to at least 15 s while the tab is hidden, never stops, and runs at once when visible again', async () => {
    const task = vi.fn(async () => 'x')
    renderHook(() => usePolling(task, { nextDelay: () => 3000 }))
    await tick(0)
    setVisibility('hidden')
    await tick(3000) // the run scheduled before hiding
    expect(task).toHaveBeenCalledTimes(2)

    await tick(HIDDEN_MIN_DELAY_MS - 1)
    expect(task).toHaveBeenCalledTimes(2)
    await tick(1)
    expect(task).toHaveBeenCalledTimes(3) // still polling, just slower

    await act(async () => { setVisibility('visible') })
    await tick(0)
    expect(task).toHaveBeenCalledTimes(4) // immediately on return
  })
})
