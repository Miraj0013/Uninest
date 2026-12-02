import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { homeRoutes, summary } from '../test/app.js'
import { clearCookies, fakeServer, json } from '../test/fakeServer.js'
import { renderApp } from '../test/renderApp.jsx'
import bn from './bn.js'
import en from './en.js'
import { localDigits, translate } from './I18nContext.jsx'

const user = { id: 1, name: 'Ada Lovelace', email: 'ada@example.test' }
const healthy = () => json(200, { status: 'ok', service: 'uninest-backend', database: 'ok', ai_service: 'ok' })

beforeEach(() => clearCookies())
afterEach(() => {
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('translate', () => {
  it('fills placeholders, picks _one for a count of 1 and falls back to English, then to the key', () => {
    expect(translate('en', 'common.comments', { count: 1 })).toBe('1 comment')
    expect(translate('en', 'common.comments', { count: 3 })).toBe('3 comments')
    expect(translate('bn', 'common.comments', { count: 3 })).toBe('৩টি মন্তব্য')
    expect(translate('bn', 'exams.your_score', { score: 8, max: 10 })).toBe('আপনার নম্বর ৮/১০')
    expect(translate('bn', 'Ready')).toBe('প্রস্তুত') // English text used as the key
    expect(translate('en', 'Ready')).toBe('Ready')
    expect(translate('bn', 'no.such.key')).toBe('no.such.key')
    expect(localDigits('2026-11-30', 'bn')).toBe('২০২৬-১১-৩০')
  })

  it('every English text has a Bangla translation with the same placeholders', () => {
    const missing = Object.keys(en).filter((key) => !(key in bn) && !key.endsWith('_one'))
    expect(missing).toEqual([])
    for (const [key, text] of Object.entries(en)) {
      if (key.endsWith('_one') || !(key in bn)) continue
      const names = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
      expect([key, names(bn[key])]).toEqual([key, names(text)])
    }
  })
})

describe('the language switch', () => {
  it('switches the whole app to Bangla, remembers it and sets <html lang>', async () => {
    fakeServer({ 'GET /api/user': () => json(200, user), 'GET /api/health': healthy, ...homeRoutes,
      'GET /api/me/summary': () => json(200, { data: summary({ exams: { created: 0, taken: 12, average_percent: 75 } }) }) })
    renderApp('/')
    expect(await screen.findByRole('link', { name: 'Library' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'বাং' }))

    expect(await screen.findByRole('link', { name: 'লাইব্রেরি' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'পড়া চালিয়ে যান' })).toBeTruthy()
    expect(await screen.findByText('১২')).toBeTruthy() // exams taken, in Bangla digits
    expect(screen.getByText('৭৫%')).toBeTruthy()
    expect(document.documentElement.lang).toBe('bn')
    expect(localStorage.getItem('uninest-lang')).toBe('bn')
  })
})
