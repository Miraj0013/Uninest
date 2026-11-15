import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearCookies, fakeServer, json } from '../test/fakeServer.js'
import { renderApp } from '../test/renderApp.jsx'

const loggedOut = () => json(401, { message: 'Unauthenticated.' })
const healthy = () => json(200, { status: 'ok', service: 'uninest-backend', database: 'ok', ai_service: 'ok' })
const SENT = 'If an account exists for that email, we have sent a link to reset the password.'

beforeEach(() => clearCookies())
afterEach(() => vi.unstubAllGlobals())

const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe('forgot and reset password', () => {
  it('links from the login page and sends the (lowercased) email', async () => {
    const { calls } = fakeServer({ 'GET /api/user': loggedOut, 'GET /api/health': healthy,
      'POST /api/auth/forgot-password': () => json(200, { message: SENT }) })
    renderApp('/login')

    fireEvent.click(await screen.findByRole('link', { name: 'Forgot your password?' }))
    type('Email', ' Ada@Example.test ')
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))

    expect(await screen.findByText(SENT)).toBeTruthy()
    const call = calls.find((c) => c.path === '/api/auth/forgot-password')
    expect(JSON.parse(call.init.body)).toEqual({ email: 'ada@example.test' })
  })

  it('sets a new password with the token from the link', async () => {
    const { calls } = fakeServer({ 'GET /api/user': loggedOut, 'GET /api/health': healthy,
      'POST /api/auth/reset-password': () => json(200, { message: 'Your password has been reset. You can log in now.' }) })
    renderApp('/reset-password?token=abc123&email=ada%40example.test')

    expect((await screen.findByLabelText('Email')).value).toBe('ada@example.test')
    type('New password (at least 8 characters)', 'new-password-1')
    type('Repeat new password', 'new-password-1')
    fireEvent.click(screen.getByRole('button', { name: 'Set new password' }))

    expect(await screen.findByText(/Your password has been reset/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Log in' })).toBeTruthy()
    const call = calls.find((c) => c.path === '/api/auth/reset-password')
    expect(JSON.parse(call.init.body)).toEqual({ token: 'abc123', email: 'ada@example.test', password: 'new-password-1', password_confirmation: 'new-password-1' })
  })

  it('explains an expired link and offers a new one', async () => {
    fakeServer({ 'GET /api/user': loggedOut, 'GET /api/health': healthy,
      'POST /api/auth/reset-password': () => json(422, { message: 'invalid', errors: { email: ['This password reset link is invalid or has expired. Ask for a new one.'] } }) })
    renderApp('/reset-password?token=old&email=ada%40example.test')

    await screen.findByLabelText('New password (at least 8 characters)')
    type('New password (at least 8 characters)', 'new-password-1')
    type('Repeat new password', 'new-password-1')
    fireEvent.click(screen.getByRole('button', { name: 'Set new password' }))

    expect(await screen.findByText(/invalid or has expired/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Ask for a new link' })).toBeTruthy()
  })

  it('says so when the link has no token', async () => {
    fakeServer({ 'GET /api/user': loggedOut, 'GET /api/health': healthy })
    renderApp('/reset-password')

    expect(await screen.findByText(/This link is incomplete/)).toBeTruthy()
  })
})
