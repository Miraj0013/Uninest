import { useState } from 'react'
import ErrorMessage from '../components/ErrorMessage.jsx'

/** Title + text (+ optional course) for a new or edited post. `onSave(values)` may throw an ApiError. */
export default function PostForm({ initial = {}, courses = [], submitLabel = 'Publish', onSave, onCancel }) {
  const [form, setForm] = useState({ title: initial.title ?? '', body: initial.body ?? '', courseId: initial.course?.id ?? '' })
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)
  const update = (field) => (event) => setForm({ ...form, [field]: event.target.value })

  async function submit(event) {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await onSave(form)
    } catch (apiError) {
      setError(apiError)
      setSaving(false)
    }
  }

  const fieldError = (name) => error?.fieldError?.(name)
  return (
    <form onSubmit={submit} noValidate className="post-form">
      <div className="field">
        <label htmlFor="post-title">Title</label>
        <input id="post-title" maxLength={200} value={form.title} onChange={update('title')} aria-invalid={Boolean(fieldError('title'))} />
        {fieldError('title') && <span className="field-error">{fieldError('title')}</span>}
      </div>
      <div className="field">
        <label htmlFor="post-body">Text</label>
        <textarea id="post-body" rows={6} maxLength={20000} value={form.body} onChange={update('body')} aria-invalid={Boolean(fieldError('body'))}
          placeholder="Share study tips, ask the community, announce a study group…" />
        {fieldError('body') && <span className="field-error">{fieldError('body')}</span>}
      </div>
      {courses.length > 0 && (
        <div className="field">
          <label htmlFor="post-course">Course (optional)</label>
          <select id="post-course" value={form.courseId} onChange={update('courseId')}>
            <option value="">No course</option>
            {courses.map((c) => <option key={c.id} value={c.id}>{c.code} {c.title}</option>)}
          </select>
        </div>
      )}
      <ErrorMessage message={error && !fieldError('title') && !fieldError('body') ? error.message : null} />
      <div className="actions">
        <button type="submit" disabled={saving || !form.title.trim() || !form.body.trim()}>{saving ? 'Saving…' : submitLabel}</button>
        {onCancel && <button type="button" className="secondary" onClick={onCancel} disabled={saving}>Cancel</button>}
      </div>
    </form>
  )
}
