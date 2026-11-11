import { useRef, useState } from 'react'
import { getDocument, uploadDocument } from '../api/documents.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import FormField from '../components/FormField.jsx'
import { checkUpload, displayName, MATERIAL_TYPES, statusInfo } from './status.js'

const NO_CATALOG = { courses: [], teachers: [], loading: false, error: null }
const DETAIL_FIELDS = ['course_id', 'section_id', 'teacher_id', 'topic', 'material_type', 'visibility']

/**
 * Upload one PDF with optional details: title, course, section (its teacher is filled in by
 * Laravel and shown here), lecture/topic, material type and visibility (shared by default).
 * Quick checks run first (convenience only); Laravel's validation is authoritative and its
 * messages are shown under the fields. A warning about other students' shared copies of the
 * same file in the course never blocks the upload.
 */
export default function UploadForm({ onUploaded, catalog = NO_CATALOG }) {
  const [file, setFile] = useState(null)
  const [title, setTitle] = useState('')
  const [details, setDetails] = useState({ course_id: '', section_id: '', topic: '', material_type: '', visibility: 'shared' })
  const [copiesWarning, setCopiesWarning] = useState(null)
  const [phase, setPhase] = useState('idle') // idle | uploading | processing
  const [progress, setProgress] = useState(0)
  const [fieldErrors, setFieldErrors] = useState({})
  const [error, setError] = useState(null)
  const [duplicate, setDuplicate] = useState(null) // { message, document? }
  const [inputKey, setInputKey] = useState(0) // changing it empties the file input
  const controllerRef = useRef(null)

  async function submit(event) {
    event.preventDefault()
    setError(null)
    setDuplicate(null)
    setCopiesWarning(null)
    const problems = checkUpload(file, title)
    setFieldErrors(problems)
    if (Object.keys(problems).length > 0) return

    controllerRef.current = new AbortController()
    setPhase('uploading')
    setProgress(0)
    try {
      const { document, duplicatesInCourse } = await uploadDocument(file, { title, ...details }, {
        signal: controllerRef.current.signal,
        onProgress: (fraction) => {
          setProgress(fraction)
          if (fraction >= 1) setPhase('processing') // sent; Laravel is checking and saving it
        },
      })
      setFile(null)
      setTitle('')
      setDetails((d) => ({ ...d, topic: '' }))  // keep course, section, type and visibility for the next file
      setInputKey((k) => k + 1)
      if (duplicatesInCourse.length > 0) {
        const n = duplicatesInCourse.length
        setCopiesWarning(`Uploaded. Note: ${n === 1 ? 'another student has' : `${n} other students have`} already shared this same file in ${document.course?.code ?? 'this course'}.`)
      }
      onUploaded?.(document)
    } catch (apiError) {
      await showError(apiError)
    } finally {
      setPhase('idle')
      controllerRef.current = null
    }
  }

  async function showError(apiError) {
    if (apiError?.name === 'AbortError') {
      setError('Upload cancelled.')
    } else if (apiError.status === 409) {
      const existingId = apiError.data?.existing_document_id
      let existing = null
      try {
        existing = existingId ? await getDocument(existingId) : null
      } catch {
        existing = null // the message alone is still useful
      }
      setDuplicate({ message: apiError.message, document: existing })
    } else if (apiError.status === 422 && ['file', 'title', ...DETAIL_FIELDS].some((f) => apiError.fieldError(f))) {
      const errors = {}
      for (const field of ['file', 'title', ...DETAIL_FIELDS]) errors[field] = apiError.fieldError(field)
      // A teacher error belongs to the section choice (the teacher comes from it).
      errors.section_id ??= errors.teacher_id
      setFieldErrors(errors)
    } else if (apiError.status === 413) {
      setFieldErrors({ file: 'File too large (max 20 MB).' })
    } else {
      setError(apiError.message)
    }
  }

  const busy = phase !== 'idle'
  const course = catalog.courses.find((c) => String(c.id) === details.course_id)
  const section = course?.sections.find((s) => String(s.id) === details.section_id)
  const setDetail = (key) => (event) => setDetails((d) => ({
    ...d, [key]: event.target.value, ...(key === 'course_id' ? { section_id: '' } : {}),
  }))
  const selectProps = (key) => ({
    value: details[key], onChange: setDetail(key), disabled: busy,
    'aria-invalid': fieldErrors[key] ? 'true' : undefined,
    'aria-describedby': fieldErrors[key] ? `upload-${key}-error` : undefined,
  })
  const fieldError = (key) => fieldErrors[key] && <span className="field-error" id={`upload-${key}-error`}>{fieldErrors[key]}</span>
  return (
    <section className="card" aria-labelledby="upload-heading">
      <h2 id="upload-heading">Upload a PDF</h2>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="upload-file">PDF file (max 20 MB)</label>
          <input key={inputKey} id="upload-file" type="file" accept="application/pdf,.pdf" disabled={busy}
            aria-invalid={fieldErrors.file ? 'true' : undefined}
            aria-describedby={fieldErrors.file ? 'upload-file-error' : undefined}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
          {fieldErrors.file && <span className="field-error" id="upload-file-error">{fieldErrors.file}</span>}
        </div>
        <FormField id="upload-title" label="Title (optional)" value={title} disabled={busy}
          onChange={(event) => setTitle(event.target.value)} error={fieldErrors.title} />

        <div className="form-grid">
          <div className="field">
            <label htmlFor="upload-course">Course</label>
            <select id="upload-course" {...selectProps('course_id')} disabled={busy || catalog.loading}>
              <option value="">{catalog.loading ? 'Loading courses…' : 'No course'}</option>
              {catalog.courses.map((c) => <option key={c.id} value={c.id}>{c.code} {c.title}</option>)}
            </select>
            {fieldError('course_id')}
          </div>
          <div className="field">
            <label htmlFor="upload-section">Section</label>
            <select id="upload-section" {...selectProps('section_id')} disabled={busy || !course}>
              <option value="">{course ? 'No section' : 'Choose a course first'}</option>
              {(course?.sections ?? []).map((s) => <option key={s.id} value={s.id}>Section {s.name}</option>)}
            </select>
            {fieldError('section_id')}
            {section && (
              <span className="small muted" aria-live="polite">Teacher: {section.teacher?.name ?? 'not assigned'}</span>
            )}
          </div>
          <FormField id="upload-topic" label="Lecture / topic" value={details.topic} disabled={busy} maxLength={255}
            onChange={setDetail('topic')} error={fieldErrors.topic} />
          <div className="field">
            <label htmlFor="upload-material_type">Material type</label>
            <select id="upload-material_type" {...selectProps('material_type')}>
              <option value="">Not specified</option>
              {MATERIAL_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
            {fieldError('material_type')}
          </div>
        </div>
        {catalog.error && <p className="error small" role="alert">Courses could not be loaded: {catalog.error.message}. You can still upload without a course.</p>}

        <fieldset className="field visibility" disabled={busy}>
          <legend>Who can see it?</legend>
          <label className="checkbox">
            <input type="radio" name="visibility" value="shared" checked={details.visibility === 'shared'} onChange={setDetail('visibility')} />
            Shared: every UniNest student can find, download and ask questions about it
          </label>
          <label className="checkbox">
            <input type="radio" name="visibility" value="private" checked={details.visibility === 'private'} onChange={setDetail('visibility')} />
            Private: only you
          </label>
          {fieldError('visibility')}
        </fieldset>

        {phase === 'uploading' && (
          <p className="progress" role="status">
            <progress max="1" value={progress} /> Uploading… {Math.round(progress * 100)}%
          </p>
        )}
        {phase === 'processing' && <p className="progress" role="status">Processing…</p>}

        <ErrorMessage message={error} />
        {copiesWarning && <p className="notice" role="status">{copiesWarning}</p>}
        {duplicate && (
          <p className="notice" role="alert">
            {duplicate.message}
            {duplicate.document && (
              <> It is “{displayName(duplicate.document)}” ({statusInfo(duplicate.document).label.toLowerCase()}).</>
            )}
          </p>
        )}

        <div className="actions">
          <button type="submit" disabled={busy}>{busy ? 'Uploading…' : 'Upload'}</button>
          {busy && (
            <button type="button" className="secondary" onClick={() => controllerRef.current?.abort()}>Cancel</button>
          )}
        </div>
      </form>
    </section>
  )
}
