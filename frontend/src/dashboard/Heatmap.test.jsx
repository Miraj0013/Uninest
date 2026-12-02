import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import Heatmap, { streaks } from './Heatmap.jsx'

const days = (counts, start = '2026-11-01') => counts.map((count, i) => {
  const d = new Date(`${start}T00:00:00`)
  d.setDate(d.getDate() + i)
  return { date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, count }
})

it('streaks: longest run, and the current one (today may still be empty)', () => {
  expect(streaks(days([1, 1, 0, 1, 1, 1, 0]))).toEqual({ best: 3, current: 3 })
  expect(streaks(days([1, 0, 0, 1, 0, 0]))).toEqual({ best: 1, current: 0 })
  expect(streaks(days([0, 2, 3]))).toEqual({ best: 2, current: 2 })
})

it('draws weeks as columns with weekday and month labels, and the totals underneath', () => {
  // 1 Nov 2026 is a Sunday: no padding; 35 days = 5 weeks, with December starting in week 5.
  render(<Heatmap days={days([...Array(29).fill(0), 2, 1, 0, 0, 0, 0])} />)
  expect(screen.getByRole('img', { name: '3 study activities in the last 35 days' })).toBeTruthy()
  expect(screen.getByText('Mon')).toBeTruthy()
  expect(screen.getByText('Fri')).toBeTruthy()
  expect(screen.getByText('Nov')).toBeTruthy()
  expect(screen.getByText('Dec')).toBeTruthy()
  expect(screen.getByTitle('2 activities on 30 Nov 2026')).toBeTruthy()
  expect(screen.getByTitle('1 activity on 1 Dec 2026')).toBeTruthy()
  expect(screen.getByText('Longest streak').nextSibling.textContent).toBe('2 days')
  expect(screen.getByText('Active days').nextSibling.textContent).toBe('2')
})
