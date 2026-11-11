import { afterEach, describe, expect, it, vi } from 'vitest'
import { isFinished, splitAnswer } from './citations.js'
import { nextQuestionDelay, SLOW_AFTER_MS } from './QuestionView.jsx'

describe('splitAnswer', () => {
  it('separates text from citation markers in every accepted form', () => {
    expect(splitAnswer('Two cells [S1]. Also [s2, S3] and [S4; S5].')).toEqual([
      { text: 'Two cells ' }, { labels: ['S1'] }, { text: '. Also ' }, { labels: ['S2', 'S3'] },
      { text: ' and ' }, { labels: ['S4', 'S5'] }, { text: '.' },
    ])
  })

  it('leaves other brackets and empty answers alone', () => {
    expect(splitAnswer('See [1] and [Sx].')).toEqual([{ text: 'See [1] and [Sx].' }])
    expect(splitAnswer(null)).toEqual([])
  })
})

describe('nextQuestionDelay', () => {
  afterEach(() => vi.useRealTimers())
  const at = (msAgo) => new Date(Date.now() - msAgo).toISOString()

  it('polls 2 s, then 5 s, then 15 s, and never gives up by itself', () => {
    vi.useFakeTimers({ now: Date.parse('2026-11-11T10:00:00Z') })
    expect(nextQuestionDelay({ data: { status: 'queued', created_at: at(1_000) } })).toBe(2_000)
    expect(nextQuestionDelay({ data: { status: 'answering', created_at: at(40_000) } })).toBe(5_000)
    expect(nextQuestionDelay({ data: { status: 'answering', created_at: at(SLOW_AFTER_MS + 1) } })).toBe(15_000)
    expect(nextQuestionDelay({ data: { status: 'answering', created_at: at(60 * 60_000) } })).toBe(15_000)
  })

  it('stops on a final status, a 401 or a 404, and retries other errors', () => {
    for (const status of ['answered', 'refused', 'failed']) {
      expect(nextQuestionDelay({ data: { status, created_at: at(0) } })).toBeNull()
      expect(isFinished({ status })).toBe(true)
    }
    expect(nextQuestionDelay({ error: { status: 404 } })).toBeNull()
    expect(nextQuestionDelay({ error: { status: 401 } })).toBeNull()
    expect(nextQuestionDelay({ error: { status: 0 } })).toBe(5_000)
  })
})
