import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import HealthBanner, { healthMessage } from './HealthBanner.jsx'
import { fakeServer, json } from '../test/fakeServer.js'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const health = (overrides) => ({ status: 'ok', service: 'uninest-backend', database: 'ok', ai_service: 'ok', ...overrides })

describe('healthMessage', () => {
  it('is silent when everything works', () => {
    expect(healthMessage(health())).toBeNull()
  })

  it('explains each problem', () => {
    expect(healthMessage(null)).toMatch(/Cannot reach the UniNest server \(http:\/\/localhost:8000\)/)
    expect(healthMessage(health({ status: 'error', database: 'unavailable' }))).toMatch(/database is unavailable/)
    expect(healthMessage(health({ ai_service: 'unavailable' }))).toMatch(/AI service is not running/)
    expect(healthMessage(health({ ai_service: 'misconfigured' }))).toMatch(/misconfigured/)
  })
})

describe('HealthBanner', () => {
  it('shows the AI-service problem', async () => {
    fakeServer({ 'GET /api/health': () => json(200, health({ ai_service: 'unavailable' })) })

    render(<HealthBanner />)

    expect(await screen.findByRole('status')).toHaveProperty('textContent', expect.stringMatching(/AI service is not running/))
  })

  it('reads the body of a 503 (database down)', async () => {
    fakeServer({ 'GET /api/health': () => json(503, health({ status: 'error', database: 'unavailable', ai_service: 'unavailable' })) })

    render(<HealthBanner />)

    expect((await screen.findByRole('status')).textContent).toMatch(/database is unavailable/)
  })

  it('shows nothing when healthy', async () => {
    const { fetchMock } = fakeServer({ 'GET /api/health': () => json(200, health()) })

    render(<HealthBanner />)

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('checks again every minute, one request at a time, and stops when unmounted', async () => {
    vi.useFakeTimers()
    const { fetchMock } = fakeServer({ 'GET /api/health': () => json(200, health()) })

    const { unmount } = render(<HealthBanner />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(180_000) })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
