import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiRequest } from '../api/client.js'
import { clearCookies, fakeServer, json } from '../test/fakeServer.js'
import { renderApp } from '../test/renderApp.jsx'
import { catalogRoutes, emptyDocuments } from '../test/documents.js'

const user = { id: 1, name: 'Ada', email: 'ada@example.test' }
const healthy = () => json(200, { status: 'ok', service: 'uninest-backend', database: 'ok', ai_service: 'ok' })

beforeEach(() => clearCookies())
afterEach(() => vi.unstubAllGlobals())

describe('protected pages and the session', () => {
  it('sends a logged-out visitor to the login page', async () => {
    fakeServer({ 'GET /api/user': () => json(401, { message: 'Unauthenticated.' }), 'GET /api/health': healthy })

    renderApp('/')

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeTruthy()
  })

  it('shows the app to a logged-in user, and keeps them away from /login', async () => {
    fakeServer({ 'GET /api/user': () => json(200, user), 'GET /api/health': healthy, 'GET /api/documents': emptyDocuments, ...catalogRoutes })

    renderApp('/login')

    expect(await screen.findByRole('heading', { name: 'My materials' })).toBeTruthy()
    expect(screen.getByText('ada@example.test')).toBeTruthy()
  })

  it('a 401 from any request logs the user out and shows the login page', async () => {
    fakeServer({
      'GET /api/user': () => json(200, user),
      'GET /api/health': healthy,
      'GET /api/questions': () => json(401, { message: 'Unauthenticated.' }),
      'GET /api/documents': emptyDocuments, ...catalogRoutes,
    })
    renderApp('/')
    await screen.findByRole('heading', { name: 'My materials' })

    await act(async () => { await apiRequest('/api/questions').catch(() => {}) })  // e.g. the session expired

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeTruthy()
  })

  it('logging in returns to the page that was asked for', async () => {
    const { calls } = fakeServer({
      'GET /api/user': () => json(401, { message: 'Unauthenticated.' }),
      'GET /api/health': healthy,
      'POST /api/auth/login': () => json(200, user),
      'GET /api/documents': emptyDocuments, ...catalogRoutes,
    })
    renderApp('/')
    await screen.findByRole('heading', { name: 'Log in' })

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'Ada@example.test' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret123' } })
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }))

    expect(await screen.findByRole('heading', { name: 'My materials' })).toBeTruthy()
    expect(calls.some((c) => c.path === '/sanctum/csrf-cookie')).toBe(true)
  })

  it('logging out ends the session and shows the login page', async () => {
    const { calls } = fakeServer({
      'GET /api/user': () => json(200, user),
      'GET /api/health': healthy,
      'GET /api/documents': emptyDocuments, ...catalogRoutes,
      'POST /api/auth/logout': () => new Response(null, { status: 204 }),
    })
    renderApp('/')
    await screen.findByRole('heading', { name: 'My materials' })

    fireEvent.click(screen.getByRole('button', { name: 'Log out' }))

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeTruthy()
    const logoutCall = calls.find((c) => c.path === '/api/auth/logout')
    expect(logoutCall.headers['X-XSRF-TOKEN']).toBe('token-1=')
  })

  it('logging out still shows the login page when the server is unreachable', async () => {
    fakeServer({
      'GET /api/user': () => json(200, user),
      'GET /api/health': healthy,
      'GET /api/documents': emptyDocuments, ...catalogRoutes,
      'POST /api/auth/logout': () => { throw new TypeError('Failed to fetch') },
    })
    renderApp('/')
    await screen.findByRole('heading', { name: 'My materials' })

    fireEvent.click(screen.getByRole('button', { name: 'Log out' }))

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('Cannot reach the UniNest server. Is it running?')
  })

  it('says so when the server is down at startup', async () => {
    fakeServer({ 'GET /api/user': () => { throw new TypeError('Failed to fetch') }, 'GET /api/health': () => { throw new TypeError('Failed to fetch') } })

    renderApp('/')

    await screen.findByRole('heading', { name: 'Log in' })
    await waitFor(() => expect(screen.getAllByText(/Cannot reach the UniNest server/).length).toBeGreaterThan(0))
  })
})

describe('login and register forms', () => {
  it('shows "wrong credentials" under the email field', async () => {
    fakeServer({
      'GET /api/user': () => json(401, {}),
      'GET /api/health': healthy,
      'POST /api/auth/login': () => json(422, {
        message: 'The provided credentials are incorrect.', errors: { email: ['The provided credentials are incorrect.'] },
      }),
    })
    renderApp('/login')
    await screen.findByRole('heading', { name: 'Log in' })

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.test' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong-password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }))

    expect(await screen.findByText('The provided credentials are incorrect.')).toBeTruthy()
    expect(screen.getByLabelText('Email').getAttribute('aria-invalid')).toBe('true')
  })

  it('shows the login rate limit (429) message', async () => {
    fakeServer({
      'GET /api/user': () => json(401, {}),
      'GET /api/health': healthy,
      'POST /api/auth/login': () => json(429, {
        message: 'Too many login attempts. Try again in 42 seconds.', errors: { email: ['Too many login attempts. Try again in 42 seconds.'] },
      }),
    })
    renderApp('/login')
    await screen.findByRole('heading', { name: 'Log in' })

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.test' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }))

    expect(await screen.findByText('Too many login attempts. Try again in 42 seconds.')).toBeTruthy()
  })

  it('register checks the password locally before sending anything', async () => {
    const { calls } = fakeServer({ 'GET /api/user': () => json(401, {}), 'GET /api/health': healthy })
    renderApp('/register')
    await screen.findByRole('heading', { name: 'Create an account' })

    fireEvent.change(screen.getByLabelText('Password (at least 8 characters)'), { target: { value: 'short' } })
    fireEvent.change(screen.getByLabelText('Repeat password'), { target: { value: 'other' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }))

    expect(await screen.findByText('The password must be at least 8 characters.')).toBeTruthy()
    expect(screen.getByText('The passwords do not match.')).toBeTruthy()
    expect(calls.some((c) => c.path === '/api/auth/register')).toBe(false)
  })

  it('register shows Laravel field errors and logs in on success', async () => {
    let attempt = 0
    fakeServer({
      'GET /api/user': () => json(401, {}),
      'GET /api/health': healthy,
      'POST /api/auth/register': () => (++attempt === 1
        ? json(422, { message: 'The email has already been taken.', errors: { email: ['The email has already been taken.'] } })
        : json(201, user)),
      'GET /api/documents': emptyDocuments, ...catalogRoutes,
    })
    renderApp('/register')
    await screen.findByRole('heading', { name: 'Create an account' })
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada' } })
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.test' } })
    fireEvent.change(screen.getByLabelText('Password (at least 8 characters)'), { target: { value: 'secret123' } })
    fireEvent.change(screen.getByLabelText('Repeat password'), { target: { value: 'secret123' } })

    fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByText('The email has already been taken.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('heading', { name: 'My materials' })).toBeTruthy()
  })
})
