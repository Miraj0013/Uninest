import { useState } from 'react'
import ErrorMessage from '../components/ErrorMessage.jsx'
import { useI18n } from '../i18n/I18nContext.jsx'

/** Title + text (+ optional course) for a new or edited post. `onSave(values)` may throw an ApiError. */
export default function PostForm({ initial = {}, courses = [], submitLabel, onSave, onCancel }) {
  const { t } = useI18n()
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
        <label htmlFor="post-title">{t('discuss.title')}</label>
        <input id="post-title" maxLength={200} value={form.title} onChange={update('title')} aria-invalid={Boolean(fieldError('title'))}
          placeholder={t('discuss.title_placeholder')} />
        {fieldError('title') && <span className="field-error">{fieldError('title')}</span>}
      </div>
      <div className="field">
        <label htmlFor="post-body">{t('discuss.text')}</label>
        <textarea id="post-body" rows={7} maxLength={20000} value={form.body} onChange={update('body')} aria-invalid={Boolean(fieldError('body'))}
          placeholder={t('discuss.body_placeholder')} />
        {fieldError('body') && <span className="field-error">{fieldError('body')}</span>}
      </div>
      {courses.length > 0 && (
        <div className="field">
          <label htmlFor="post-course">{t('discuss.course_optional')}</label>
          <select id="post-course" value={form.courseId} onChange={update('courseId')}>
            <option value="">{t('common.no_course')}</option>
            {courses.map((c) => <option key={c.id} value={c.id}>{c.code} {c.title}</option>)}
          </select>
        </div>
      )}
      <ErrorMessage message={error && !fieldError('title') && !fieldError('body') ? error.message : null} />
      <div className="actions">
        <button type="submit" disabled={saving || !form.title.trim() || !form.body.trim()}>{saving ? t('common.saving') : (submitLabel ?? t('discuss.publish'))}</button>
        {onCancel && <button type="button" className="secondary" onClick={onCancel} disabled={saving}>{t('common.cancel')}</button>}
      </div>
    </form>
  )
}
