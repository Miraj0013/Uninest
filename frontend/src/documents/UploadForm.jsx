import { useRef, useState } from 'react'
import { getDocument, uploadDocument } from '../api/documents.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import FormField from '../components/FormField.jsx'
import { checkUpload, displayName, statusInfo } from './status.js'

/**
 * Upload one PDF with an optional title. Quick checks run first (convenience only);
 * Laravel's validation is authoritative and its messages are shown under the fields.
 */
export default function UploadForm({ onUploaded }) {
  const [file, setFile] = useState(null)
  const [title, setTitle] = useState('')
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
    const problems = checkUpload(file, title)
    setFieldErrors(problems)
    if (Object.keys(problems).length > 0) return

    controllerRef.current = new AbortController()
    setPhase('uploading')
    setProgress(0)
    try {
      const document = await uploadDocument(file, title, {
        signal: controllerRef.current.signal,
        onProgress: (fraction) => {
          setProgress(fraction)
          if (fraction >= 1) setPhase('processing') // sent; Laravel is checking and saving it
        },
      })
      setFile(null)
      setTitle('')
      setInputKey((k) => k + 1)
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
    } else if (apiError.status === 422 && (apiError.fieldError('file') || apiError.fieldError('title'))) {
      setFieldErrors({ file: apiError.fieldError('file'), title: apiError.fieldError('title') })
    } else if (apiError.status === 413) {
      setFieldErrors({ file: 'File too large (max 20 MB).' })
    } else {
      setError(apiError.message)
    }
  }

  const busy = phase !== 'idle'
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

        {phase === 'uploading' && (
          <p className="progress" role="status">
            <progress max="1" value={progress} /> Uploading… {Math.round(progress * 100)}%
          </p>
        )}
        {phase === 'processing' && <p className="progress" role="status">Processing…</p>}

        <ErrorMessage message={error} />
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
