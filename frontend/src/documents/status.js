/**
 * Plain helpers about documents: no React, no network, so they are easy to test.
 * Document fields are the ones of Laravel's DocumentResource.
 */

/** Laravel's material types (App\Enums\MaterialType), with the words shown to students. */
export const MATERIAL_TYPES = [
  { value: 'slides', label: 'Slides' },
  { value: 'lecture_notes', label: 'Lecture notes' },
  { value: 'handout', label: 'Handout' },
  { value: 'study_guide', label: 'Study guide' },
  { value: 'other', label: 'Other' },
]

export function materialTypeLabel(value) {
  return MATERIAL_TYPES.find((type) => type.value === value)?.label ?? value ?? null
}

/** "CSE 2101 · Section A · Dr. Farhana Rahman" (whatever is known), or null. */
export function catalogLine(document) {
  const parts = [
    document.course && `${document.course.code} ${document.course.title}`,
    document.section && `Section ${document.section.name}`,
    document.teacher?.name,
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : null
}

/** Laravel's limit (uninest.max_upload_kb = 20480 KB). Laravel decides; this only saves a pointless upload. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024
export const MAX_TITLE_LENGTH = 255

/** Indexing is waiting or running (also a re-index of a ready document): keep polling. */
export function isPending(document) {
  return document.status === 'queued' || document.status === 'indexing' || Boolean(document.reindex_state)
}

/**
 * The reindex endpoint accepts: failed and uploaded documents, and ready documents with no
 * re-index running. We offer it for ready documents only when their last re-index failed.
 */
export function canReindex(document) {
  if (document.status === 'failed' || document.status === 'uploaded') return true
  return document.status === 'ready' && Boolean(document.index_error_message) && !document.reindex_state
}

export function reindexLabel(document) {
  return document.status === 'uploaded' ? 'Start indexing' : 'Retry indexing'
}

/** What to show for a document's state: { label, tone, detail }. tone: ok | busy | warn | error | idle. */
export function statusInfo(document) {
  switch (document.status) {
    case 'ready': {
      if (document.reindex_state) {
        return { label: 'Ready · re-indexing…', tone: 'busy', detail: 'Questions use the previous version until it finishes.' }
      }
      const details = []
      if (document.page_count) details.push(`${document.page_count} ${document.page_count === 1 ? 'page' : 'pages'}`)
      if (document.pages_without_text?.length) {
        details.push(`no text on page ${document.pages_without_text.join(', ')} (scanned?); those pages can't be searched`)
      }
      if (document.index_error_message) {
        return {
          label: 'Ready',
          tone: 'warn',
          detail: `Last re-index failed: ${document.index_error_message} Questions use the previous version.`,
        }
      }
      return { label: 'Ready', tone: 'ok', detail: details.join(' · ') || null }
    }
    case 'queued':
      return { label: 'Waiting to be indexed', tone: 'busy', detail: null }
    case 'indexing':
      return { label: 'Indexing…', tone: 'busy', detail: null }
    case 'failed':
      return { label: 'Failed', tone: 'error', detail: document.index_error_message || 'Indexing failed.' }
    case 'uploaded':
      return { label: 'Not indexed yet', tone: 'idle', detail: 'Indexing has not started.' }
    default:
      return { label: document.status, tone: 'idle', detail: null }
  }
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Quick checks before uploading, for convenience only: Laravel checks the real content
 * (detected type, %PDF- signature, size) and its answer is always shown.
 * Returns { file?, title? } messages; empty when the form may be sent.
 */
export function checkUpload(file, title = '') {
  const problems = {}
  if (!file) {
    problems.file = 'Choose a PDF file.'
  } else if (file.size === 0) {
    problems.file = 'The file is empty.'
  } else if (!(file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf')) {
    problems.file = 'Only PDF files can be uploaded.'
  } else if (file.size > MAX_UPLOAD_BYTES) {
    problems.file = `The file is ${formatBytes(file.size)}; the limit is 20 MB.`
  }
  if (title.trim().length > MAX_TITLE_LENGTH) {
    problems.title = `The title can be at most ${MAX_TITLE_LENGTH} characters.`
  }
  return problems
}

/** The name to show: the title if there is one, else the original file name. */
export function displayName(document) {
  return document.title || document.original_name
}
