import { describe, expect, it } from 'vitest'
import { canReindex, checkUpload, formatBytes, isPending, MAX_UPLOAD_BYTES, reindexLabel, statusInfo } from './status.js'
import { makeDocument } from '../test/documents.js'

describe('isPending', () => {
  it.each([
    [{ status: 'queued' }, true],
    [{ status: 'indexing' }, true],
    [{ status: 'ready', reindex_state: 'queued' }, true],
    [{ status: 'ready', reindex_state: 'indexing' }, true],
    [{ status: 'ready' }, false],
    [{ status: 'failed' }, false],
    [{ status: 'uploaded' }, false],
  ])('%o → %s', (overrides, expected) => {
    expect(isPending(makeDocument(overrides))).toBe(expected)
  })
})

describe('canReindex (matches what the reindex endpoint accepts and we offer)', () => {
  it.each([
    [{ status: 'failed', index_error_message: 'Bad PDF.' }, true, 'Retry indexing'],
    [{ status: 'uploaded' }, true, 'Start indexing'],
    [{ status: 'ready', index_error_message: 'The AI service did not answer in time.' }, true, 'Retry indexing'],
    [{ status: 'ready' }, false],
    [{ status: 'ready', index_error_message: 'x', reindex_state: 'queued' }, false],
    [{ status: 'ready', index_error_message: 'x', reindex_state: 'indexing' }, false],
    [{ status: 'queued' }, false],
    [{ status: 'indexing' }, false],
  ])('%o → %s', (overrides, expected, label) => {
    const document = makeDocument(overrides)
    expect(canReindex(document)).toBe(expected)
    if (label) expect(reindexLabel(document)).toBe(label)
  })
})

describe('statusInfo', () => {
  it('describes every state', () => {
    expect(statusInfo(makeDocument({ status: 'queued' }))).toMatchObject({ label: 'Waiting to be indexed', tone: 'busy' })
    expect(statusInfo(makeDocument({ status: 'indexing' }))).toMatchObject({ label: 'Indexing…', tone: 'busy' })
    expect(statusInfo(makeDocument({ status: 'uploaded' }))).toMatchObject({ label: 'Not indexed yet', tone: 'idle' })
    expect(statusInfo(makeDocument({ status: 'failed', index_error_message: 'The PDF is encrypted.' })))
      .toEqual({ label: 'Failed', tone: 'error', detail: 'The PDF is encrypted.' })
    expect(statusInfo(makeDocument({ status: 'ready', page_count: 1 }))).toEqual({ label: 'Ready', tone: 'ok', detail: '1 page' })
    expect(statusInfo(makeDocument({ status: 'ready', page_count: 12, pages_without_text: [3, 5] })).detail)
      .toBe("12 pages · no text on page 3, 5 (scanned?); those pages can't be searched")
  })

  it('keeps a ready document usable while it is re-indexed or after a failed re-index', () => {
    expect(statusInfo(makeDocument({ status: 'ready', reindex_state: 'indexing' })))
      .toMatchObject({ label: 'Ready · re-indexing…', tone: 'busy' })
    const failedReindex = statusInfo(makeDocument({ status: 'ready', index_error_message: 'The AI service is not reachable right now.' }))
    expect(failedReindex.label).toBe('Ready')
    expect(failedReindex.tone).toBe('warn')
    expect(failedReindex.detail).toBe('Last re-index failed: The AI service is not reachable right now. Questions use the previous version.')
  })
})

describe('checkUpload (convenience only; Laravel decides)', () => {
  const file = (name, size, type = 'application/pdf') => new File([new Uint8Array(size)], name, { type })

  it('accepts a PDF by name or by type', () => {
    expect(checkUpload(file('notes.pdf', 10, ''))).toEqual({})          // some systems give no type
    expect(checkUpload(file('NOTES.PDF', 10, ''))).toEqual({})
    expect(checkUpload(file('scan', 10, 'application/pdf'))).toEqual({})
    expect(checkUpload(file('fake.pdf', 10, 'text/plain'))).toEqual({}) // only Laravel can tell: it checks the content
  })

  it('flags obvious mistakes', () => {
    expect(checkUpload(null).file).toBe('Choose a PDF file.')
    expect(checkUpload(file('a.pdf', 0)).file).toBe('The file is empty.')
    expect(checkUpload(file('a.docx', 10, 'application/msword')).file).toBe('Only PDF files can be uploaded.')
    expect(checkUpload(file('a.pdf', MAX_UPLOAD_BYTES + 1)).file).toMatch(/the limit is 20 MB/)
    expect(checkUpload(file('a.pdf', MAX_UPLOAD_BYTES))).toEqual({})
    expect(checkUpload(file('a.pdf', 10), 'x'.repeat(256)).title).toMatch(/at most 255/)
  })
})

describe('formatBytes', () => {
  it('formats sizes', () => {
    expect([formatBytes(512), formatBytes(150_000), formatBytes(19.5 * 1024 * 1024)]).toEqual(['512 B', '146 KB', '19.5 MB'])
  })
})
