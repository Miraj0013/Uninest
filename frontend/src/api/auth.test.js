import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrentUser, login, logout, register } from './auth.js'
import { clearCookies, fakeServer, json } from '../test/fakeServer.js'

beforeEach(() => clearCookies())
afterEach(() => vi.unstubAllGlobals())

const user = { id: 1, name: 'Ada', email: 'ada@example.test' }

describe('auth API', () => {
  it('login gets a CSRF cookie first, then posts the lowercased email', async () => {
    const { calls } = fakeServer({ 'POST /api/auth/login': () => json(200, user) })

    await expect(login({ email: '  Ada@Example.TEST ', password: 'secret123', remember: true })).resolves.toEqual(user)

    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /sanctum/csrf-cookie', 'POST /api/auth/login'])
    expect(JSON.parse(calls[1].init.body)).toEqual({ email: 'ada@example.test', password: 'secret123', remember: true })
    expect(calls[1].headers['X-XSRF-TOKEN']).toBe('token-1=')
  })

  it('register sends Laravel field names and a lowercase email (Laravel rejects uppercase)', async () => {
    const { calls } = fakeServer({ 'POST /api/auth/register': () => json(201, user) })

    await register({ name: ' Ada ', email: 'Ada@Example.test', password: 'secret123', passwordConfirmation: 'secret123' })

    expect(JSON.parse(calls[1].init.body)).toEqual({
      name: 'Ada', email: 'ada@example.test', password: 'secret123', password_confirmation: 'secret123',
    })
  })

  it('getCurrentUser returns null when not logged in', async () => {
    fakeServer({ 'GET /api/user': () => json(401, { message: 'Unauthenticated.' }) })

    await expect(getCurrentUser()).resolves.toBeNull()
  })

  it('getCurrentUser throws when the server is down (so the app can say so)', async () => {
    fakeServer({ 'GET /api/user': () => json(500, { message: 'Server Error' }) })

    await expect(getCurrentUser()).rejects.toMatchObject({ status: 500 })
  })

  it('logout treats an already-expired session (401) as logged out', async () => {
    fakeServer({ 'POST /api/auth/logout': () => json(401, { message: 'Unauthenticated.' }) })

    await expect(logout()).resolves.toBeUndefined()
  })

  it('logout reports other failures', async () => {
    fakeServer({ 'POST /api/auth/logout': () => json(500, {}) })

    await expect(logout()).rejects.toMatchObject({ status: 500 })
  })
})
