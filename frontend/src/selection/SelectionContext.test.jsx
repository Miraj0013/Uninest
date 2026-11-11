import { act, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { AuthProvider, useAuth } from '../auth/AuthContext.jsx'
import { MAX_SELECTED, SelectionProvider, useSelection } from './SelectionContext.jsx'
import { clearCookies, fakeServer, json } from '../test/fakeServer.js'
import { makeDocument } from '../test/documents.js'

const wrapper = ({ children }) => (
  <MemoryRouter><AuthProvider><SelectionProvider>{children}</SelectionProvider></AuthProvider></MemoryRouter>
)

beforeEach(() => clearCookies())
afterEach(() => vi.unstubAllGlobals())

describe('SelectionContext', () => {
  it('selects, unselects and removes documents by ID', async () => {
    fakeServer({ 'GET /api/user': () => json(200, { id: 1 }) })
    const { result } = renderHook(() => useSelection(), { wrapper })
    await act(async () => {})

    act(() => { result.current.toggle(makeDocument({ id: 4, title: 'Bio' })) })
    act(() => { result.current.toggle(makeDocument({ id: 5 })) })
    expect(result.current.count).toBe(2)
    expect(result.current.selected.get(4)).toEqual({ id: 4, title: 'Bio', original_name: 'lecture-4.pdf' })

    act(() => { result.current.remove(4) })
    act(() => { result.current.remove(99) }) // not selected: nothing happens
    expect([...result.current.selected.keys()]).toEqual([5])

    act(() => { result.current.toggle(makeDocument({ id: 5 })) })
    expect(result.current.count).toBe(0)
  })

  it(`allows at most ${MAX_SELECTED} documents`, async () => {
    fakeServer({ 'GET /api/user': () => json(200, { id: 1 }) })
    const { result } = renderHook(() => useSelection(), { wrapper })
    await act(async () => {})

    for (let id = 1; id <= MAX_SELECTED; id += 1) {
      act(() => { result.current.toggle(makeDocument({ id })) })
    }
    let accepted
    act(() => { accepted = result.current.toggle(makeDocument({ id: 999 })) })

    expect(accepted).toBe(false)
    expect(result.current.count).toBe(MAX_SELECTED)
  })

  it('is cleared when the user logs out', async () => {
    fakeServer({ 'GET /api/user': () => json(200, { id: 1 }), 'POST /api/auth/logout': () => new Response(null, { status: 204 }) })
    function Probe() {
      const { count, toggle } = useSelection()
      const { user, logout } = useAuth()
      return (
        <>
          <span>selected {count}, user {user ? user.id : 'none'}</span>
          <button type="button" onClick={() => toggle(makeDocument({ id: 7 }))}>select</button>
          <button type="button" onClick={logout}>logout</button>
        </>
      )
    }
    render(<Probe />, { wrapper })
    await screen.findByText('selected 0, user 1')
    await act(async () => {})  // let the provider's clear-on-user-change effect run first (flaky under load otherwise)

    act(() => screen.getByText('select').click())
    expect(screen.getByText('selected 1, user 1')).toBeTruthy()

    await act(async () => screen.getByText('logout').click())
    expect(await screen.findByText('selected 0, user none')).toBeTruthy()
  })
})
