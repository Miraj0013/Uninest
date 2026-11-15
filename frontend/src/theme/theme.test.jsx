import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { getTheme, setTheme } from './theme.js'
import ThemeToggle from './ThemeToggle.jsx'

afterEach(() => setTheme('system'))

it('remembers the choice and sets data-theme (system removes it)', () => {
  setTheme('dark')
  expect(getTheme()).toBe('dark')
  expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  setTheme('system')
  expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  expect(setTheme('purple')).toBe('system')
})

it('the toggle cycles system → light → dark → system', () => {
  render(<ThemeToggle />)
  fireEvent.click(screen.getByRole('button', { name: /System theme/ }))
  expect(document.documentElement.getAttribute('data-theme')).toBe('light')
  fireEvent.click(screen.getByRole('button', { name: /Light theme/ }))
  expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  fireEvent.click(screen.getByRole('button', { name: /Dark theme/ }))
  expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
})
