import { useRef, useState } from 'react'
import { getDocument, uploadDocument } from '../api/documents.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import FormField from '../components/FormField.jsx'
import { checkUpload, displayName, MATERIAL_TYPES, statusInfo } from './status.js'
import { useI18n } from '../i18n/I18nContext.jsx'

const NO_CATALOG = { courses: [], teachers: [], loading: false, error: null }
const DETAIL_FIELDS = ['course_id', 'new_course_code', 'new_course_title', 'section_number', 'section_id', 'teacher_id', 'topic', 'material_type', 'visibility']
/** The course select's value for "add a course that isn't listed". */
export const NEW_COURSE = 'new'

/**
 * Upload one PDF with optional details: title, course (an existing one, or a new one typed as code +
 * title), section number (Laravel creates "Section n" if needed and fills in its teacher when known),
 * lecture/topic, material type and visibility (shared by default).
 * Quick checks run first (convenience only); Laravel's validation is authoritative and its
 * messages are shown under the fields. A warning about other students' shared copies of the
 * same file in the course never blocks the upload.
 */
export default function UploadForm({ onUploaded, onCatalogChanged, catalog = NO_CATALOG }) {
  const { t } = useI18n()
  const [file, setFile] = useState(null)
  const [title, setTitle] = useState('')
  const [details, setDetails] = useState({ course_id: '', new_course_code: '', new_course_title: '', section_number: '', topic: '', material_type: '', visibility: 'shared' })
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
      const adding = details.course_id === NEW_COURSE
      const payload = {
        title, topic: details.topic, material_type: details.material_type, visibility: details.visibility,
        section_number: details.section_number,
        ...(adding ? { new_course_code: details.new_course_code, new_course_title: details.new_course_title } : { course_id: details.course_id }),
      }
      const { document, duplicatesInCourse } = await uploadDocument(file, payload, {
        signal: controllerRef.current.signal,
        onProgress: (fraction) => {
          setProgress(fraction)
          if (fraction >= 1) setPhase('processing') // sent; Laravel is checking and saving it
        },
      })
      setFile(null)
      setTitle('')
      // Keep course, section, type and visibility for the next file; a just-added course is now in the list.
      setDetails((d) => ({ ...d, topic: '', ...(adding && document.course ? { course_id: String(document.course.id), new_course_code: '', new_course_title: '' } : {}) }))
      if (adding || details.section_number) onCatalogChanged?.()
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
      // Section and teacher errors belong to the section number (the teacher comes from the section).
      errors.section_number ??= errors.section_id ?? errors.teacher_id
      setFieldErrors(errors)
    } else if (apiError.status === 413) {
      setFieldErrors({ file: 'File too large (max 20 MB).' })
    } else {
      setError(apiError.message)
    }
  }

  const busy = phase !== 'idle'
  const course = catalog.courses.find((c) => String(c.id) === details.course_id)
  const adding = details.course_id === NEW_COURSE
  const section = course?.sections.find((s) => s.name === String(details.section_number).trim())
  const setDetail = (key) => (event) => setDetails((d) => ({ ...d, [key]: event.target.value }))
  const selectProps = (key) => ({
    value: details[key], onChange: setDetail(key), disabled: busy,
    'aria-invalid': fieldErrors[key] ? 'true' : undefined,
    'aria-describedby': fieldErrors[key] ? `upload-${key}-error` : undefined,
  })
  const fieldError = (key) => fieldErrors[key] && <span className="field-error" id={`upload-${key}-error`}>{fieldErrors[key]}</span>
  return (
    <section className="card" aria-labelledby="upload-heading">
      <h2 id="upload-heading">{t('Upload a PDF')}</h2>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="upload-file">{t('PDF file (max 20 MB)')}</label>
          <input key={inputKey} id="upload-file" type="file" accept="application/pdf,.pdf" disabled={busy}
            aria-invalid={fieldErrors.file ? 'true' : undefined}
            aria-describedby={fieldErrors.file ? 'upload-file-error' : undefined}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
          {fieldErrors.file && <span className="field-error" id="upload-file-error">{fieldErrors.file}</span>}
        </div>
        <FormField id="upload-title" label={t('Title (optional)')} value={title} disabled={busy}
          onChange={(event) => setTitle(event.target.value)} error={fieldErrors.title} />

        <div className="form-grid">
          <div className="field">
            <label htmlFor="upload-course">{t('Course')}</label>
            <select id="upload-course" {...selectProps('course_id')} disabled={busy || catalog.loading}>
              <option value="">{catalog.loading ? t('Loading courses…') : t('No course')}</option>
              {catalog.courses.map((c) => <option key={c.id} value={c.id}>{c.code} {c.title}</option>)}
              <option value={NEW_COURSE}>{t('＋ Add a new course…')}</option>
            </select>
            {fieldError('course_id')}
          </div>
          {adding && (
            <>
              <FormField id="upload-new-course-code" label={t('Course code')} placeholder={t('e.g. CSE 4101')} maxLength={20}
                value={details.new_course_code} disabled={busy} onChange={setDetail('new_course_code')} error={fieldErrors.new_course_code} />
              <FormField id="upload-new-course-title" label={t('Course title')} placeholder={t('e.g. Computer Networks')} maxLength={255}
                value={details.new_course_title} disabled={busy} onChange={setDetail('new_course_title')} error={fieldErrors.new_course_title} />
            </>
          )}
          <div className="field">
            <label htmlFor="upload-section">{t('Section number')}</label>
            <input id="upload-section" type="number" inputMode="numeric" min={1} max={99} step={1} placeholder={t('e.g. 1')}
              value={details.section_number} onChange={setDetail('section_number')} disabled={busy || (!course && !adding)}
              aria-invalid={fieldErrors.section_number ? 'true' : undefined}
              aria-describedby={fieldErrors.section_number ? 'upload-section_number-error' : 'upload-section-hint'} />
            {fieldError('section_number')}
            {!fieldErrors.section_number && (
              <span id="upload-section-hint" className="small muted" aria-live="polite">
                {!course && !adding ? t('Choose a course first')
                  : details.section_number ? `${t('Saved as')} ${t('Section')} ${details.section_number}${section?.teacher ? ` · ${section.teacher.name}` : ''}`
                    : t('Optional. Your section in this intake: 1, 2, 3…')}
              </span>
            )}
          </div>
          <FormField id="upload-topic" label={t('Lecture / topic')} value={details.topic} disabled={busy} maxLength={255}
            onChange={setDetail('topic')} error={fieldErrors.topic} />
          <div className="field">
            <label htmlFor="upload-material_type">{t('Material type')}</label>
            <select id="upload-material_type" {...selectProps('material_type')}>
              <option value="">{t('Not specified')}</option>
              {MATERIAL_TYPES.map((mt) => <option key={mt.value} value={mt.value}>{t(mt.label)}</option>)}
            </select>
            {fieldError('material_type')}
          </div>
        </div>
        {catalog.error && <p className="error small" role="alert">Courses could not be loaded: {catalog.error.message}. You can still upload without a course.</p>}

        <fieldset className="field visibility" disabled={busy}>
          <legend>{t('Who can see it?')}</legend>
          <label className="checkbox">
            <input type="radio" name="visibility" value="shared" checked={details.visibility === 'shared'} onChange={setDetail('visibility')} />
            {t('Shared: every UniNest student can find, download and ask questions about it')}
          </label>
          <label className="checkbox">
            <input type="radio" name="visibility" value="private" checked={details.visibility === 'private'} onChange={setDetail('visibility')} />
            {t('Private: only you')}
          </label>
          {fieldError('visibility')}
        </fieldset>

        {phase === 'uploading' && (
          <p className="progress" role="status">
            <progress max="1" value={progress} /> {t('Uploading…')} {Math.round(progress * 100)}%
          </p>
        )}
        {phase === 'processing' && <p className="progress" role="status">{t('Processing…')}</p>}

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
          <button type="submit" disabled={busy}>{busy ? t('Uploading…') : t('Upload')}</button>
          {busy && (
            <button type="button" className="secondary" onClick={() => controllerRef.current?.abort()}>{t('Cancel')}</button>
          )}
        </div>
      </form>
    </section>
  )
}
