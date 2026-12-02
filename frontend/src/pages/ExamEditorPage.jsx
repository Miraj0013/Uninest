import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { FORMAT_KEYS, getExam, saveExam } from '../api/exams.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import { useCatalog } from '../hooks/useCatalog.js'
import { useI18n } from '../i18n/I18nContext.jsx'

let nextKey = 1
const newMcq = () => ({ key: nextKey++, type: 'mcq', prompt: '', options: ['', '', '', ''], correct_option: null, marks: 1, explanation: '' })
const newCq = () => ({ key: nextKey++, type: 'cq', prompt: '', model_answer: '', marks: 5, explanation: '' })
/** Empty options are dropped, so the correct answer's index is remapped to the options that remain. */
export function mcqPayload(q) {
  const kept = q.options.map((text, index) => ({ text: text.trim(), index })).filter((o) => o.text !== '')
  const correct = kept.findIndex((o) => o.index === q.correct_option)
  return { options: kept.map((o) => o.text), correct_option: correct >= 0 ? correct : null }
}
const fromServer = (q) => ({ ...q, key: nextKey++, options: q.options ?? ['', ''], explanation: q.explanation ?? '', model_answer: q.model_answer ?? '' })

/** Create (/exams/new) or edit (/exams/:id/edit) a practice exam. */
export default function ExamEditorPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { courses } = useCatalog()
  const { t, num } = useI18n()
  const [exam, setExam] = useState(id ? null : {
    title: '', description: '', course_id: '', format: 'mcq', visibility: 'public', duration_minutes: 30, source: 'user', questions: [newMcq()],
  })
  const [loadError, setLoadError] = useState(null)
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!id) return undefined
    const controller = new AbortController()
    getExam(id, { signal: controller.signal })
      .then((loaded) => {
        if (!loaded.is_owner) throw Object.assign(new Error(t('editor.only_author')), { status: 403 })
        setExam({ ...loaded, course_id: loaded.course?.id ?? '', questions: loaded.questions.map(fromServer) })
      })
      .catch((e) => e?.name !== 'AbortError' && setLoadError(e))
    return () => controller.abort()
  }, [id])

  if (loadError) return <main className="container narrow"><p className="error" role="alert">{loadError.message}</p><Link to="/exams">{t('exam.back')}</Link></main>
  if (!exam) return <main className="container narrow"><p className="muted" role="status">{t('common.loading')}</p></main>

  const set = (changes) => setExam({ ...exam, ...changes })
  const setQuestion = (index, changes) => set({ questions: exam.questions.map((q, i) => (i === index ? { ...q, ...changes } : q)) })
  const removeQuestion = (index) => set({ questions: exam.questions.filter((_, i) => i !== index) })
  const moveQuestion = (index, delta) => {
    const list = [...exam.questions]
    const [item] = list.splice(index, 1)
    list.splice(index + delta, 0, item)
    set({ questions: list })
  }
  const changeFormat = (format) => set({
    format,
    questions: format === 'mixed' ? exam.questions : exam.questions.filter((q) => q.type === format).concat(
      exam.questions.some((q) => q.type === format) ? [] : [format === 'mcq' ? newMcq() : newCq()]),
  })
  const totalMarks = exam.questions.reduce((sum, q) => sum + (Number(q.marks) || 0), 0)

  async function submit(event) {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const saved = await saveExam(id, {
        title: exam.title, description: exam.description || null, course_id: exam.course_id || null, format: exam.format,
        visibility: exam.visibility, duration_minutes: Number(exam.duration_minutes),
        questions: exam.questions.map((q) => ({
          type: q.type, prompt: q.prompt, marks: Number(q.marks), explanation: q.explanation || null,
          ...(q.type === 'mcq' ? mcqPayload(q) : { model_answer: q.model_answer || null }),
        })),
      })
      navigate(`/exams/${saved.id}`)
    } catch (apiError) {
      setError(apiError)
      setSaving(false)
    }
  }

  const fieldError = (name) => error?.fieldError?.(name)
  const formats = ['mcq', 'cq', 'mixed']
  return (
    <main className="container">
      <p className="crumbs"><Link to="/exams">{t('nav.exams')}</Link> / {id ? t('editor.edit') : t('editor.create')}</p>
      <form onSubmit={submit} noValidate className="editor">
        <div>
          <h1 style={{ marginBottom: '1rem' }}>{id ? t('editor.edit') : t('editor.create')}</h1>
          <section className="card">
            <fieldset className="choice-cards">
              <legend>{t('editor.who_writes')}</legend>
              <label className="choice-card selected"><input type="radio" name="source" checked readOnly /><span><strong>{t('editor.source_me')}</strong><span>{t('editor.source_me_text')}</span></span></label>
              <label className="choice-card disabled" title={t('common.coming_soon')}><input type="radio" name="source" disabled /><span><strong>🤖 {t('editor.source_ai')}</strong><span>{t('common.coming_soon')}</span></span></label>
            </fieldset>
            <div className="field">
              <label htmlFor="exam-title">{t('editor.title')}</label>
              <input id="exam-title" maxLength={200} value={exam.title} onChange={(e) => set({ title: e.target.value })} aria-invalid={Boolean(fieldError('title'))}
                placeholder={t('editor.title_placeholder')} />
              {fieldError('title') && <span className="field-error">{fieldError('title')}</span>}
            </div>
            <div className="field">
              <label htmlFor="exam-description">{t('editor.instructions')}</label>
              <textarea id="exam-description" rows={2} maxLength={5000} value={exam.description ?? ''} onChange={(e) => set({ description: e.target.value })} />
            </div>
            <fieldset className="choice-cards">
              <legend>{t('editor.types')}</legend>
              {formats.map((f) => (
                <label key={f} className={`choice-card${exam.format === f ? ' selected' : ''}`}>
                  <input type="radio" name="format" value={f} checked={exam.format === f} onChange={() => changeFormat(f)} />
                  <span><strong className={`tag ${f}`}>{t(FORMAT_KEYS[f])}</strong><span>{t(`editor.format_${f}`)}</span></span>
                </label>
              ))}
            </fieldset>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="exam-duration">{t('editor.time_limit')}</label>
                <input id="exam-duration" type="number" min={1} max={300} value={exam.duration_minutes} onChange={(e) => set({ duration_minutes: e.target.value })}
                  aria-invalid={Boolean(fieldError('duration_minutes'))} />
                {fieldError('duration_minutes') && <span className="field-error">{fieldError('duration_minutes')}</span>}
              </div>
              <div className="field">
                <label htmlFor="exam-course">{t('editor.course')}</label>
                <select id="exam-course" value={exam.course_id} onChange={(e) => set({ course_id: e.target.value })}>
                  <option value="">{t('common.no_course')}</option>
                  {courses.map((c) => <option key={c.id} value={c.id}>{c.code} {c.title}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="exam-visibility">{t('editor.who_takes')}</label>
                <select id="exam-visibility" value={exam.visibility} onChange={(e) => set({ visibility: e.target.value })}>
                  <option value="public">{t('editor.public')}</option>
                  <option value="private">{t('editor.private')}</option>
                </select>
              </div>
            </div>
          </section>

          {exam.questions.map((q, index) => (
            <QuestionEditor key={q.key} index={index} question={q} format={exam.format} count={exam.questions.length}
              errorFor={(field) => fieldError(`questions.${index}.${field}`)}
              onChange={(changes) => setQuestion(index, changes)} onRemove={() => removeQuestion(index)} onMove={(delta) => moveQuestion(index, delta)} />
          ))}

          <div className="actions" style={{ margin: '1rem 0' }}>
            {exam.format !== 'cq' && <button type="button" className="secondary" onClick={() => set({ questions: [...exam.questions, newMcq()] })}>＋ {t('editor.add_mcq')}</button>}
            {exam.format !== 'mcq' && <button type="button" className="secondary" onClick={() => set({ questions: [...exam.questions, newCq()] })}>＋ {t('editor.add_cq')}</button>}
          </div>
        </div>

        <aside className="editor-side">
          <section className="panel">
            <div className="panel-head"><h2>{t('editor.outline')}</h2><span className="small muted">{t('editor.totals', { count: exam.questions.length, marks: totalMarks })}</span></div>
            <div className="panel-body">
              <ol className="outline">
                {exam.questions.map((q, i) => (
                  <li key={q.key}><a href={`#q-${i + 1}`}>{num(i + 1)}. {q.prompt.trim() || <em className="muted">{t('editor.untitled')}</em>}</a><span className={`tag ${q.type}`}>{num(Number(q.marks) || 0)}</span></li>
                ))}
              </ol>
              <ErrorMessage message={error ? (error.status === 422 ? t('editor.fix_fields') : error.message) : null} />
              <div className="actions" style={{ marginTop: '1rem' }}>
                <button type="submit" style={{ flex: 1 }} disabled={saving || exam.questions.length === 0}>{saving ? t('common.saving') : id ? t('common.save_changes') : t('editor.publish')}</button>
                <Link className="button-link secondary" to={id ? `/exams/${id}` : '/exams'}>{t('common.cancel')}</Link>
              </div>
            </div>
          </section>
        </aside>
      </form>
    </main>
  )
}

function QuestionEditor({ index, question: q, format, count, errorFor, onChange, onRemove, onMove }) {
  const { t } = useI18n()
  const n = index + 1
  const setOption = (i, value) => onChange({ options: q.options.map((o, j) => (j === i ? value : o)) })
  const removeOption = (i) => onChange({
    options: q.options.filter((_, j) => j !== i),
    correct_option: q.correct_option === i ? null : q.correct_option > i ? q.correct_option - 1 : q.correct_option,
  })
  const L = (i) => String.fromCharCode(65 + i)
  return (
    <section className="card q-card" id={`q-${n}`} aria-label={t('editor.question_n', { n })}>
      <div className="q-card-head">
        <h3>{t('editor.question_n', { n })} <span className={`pill-tag ${q.type}`}>{q.type.toUpperCase()}</span></h3>
        <div className="actions">
          {format === 'mixed' && (
            <select style={{ width: 'auto' }} aria-label={t('editor.question_type', { n })} value={q.type} onChange={(e) => onChange(e.target.value === 'mcq'
              ? { type: 'mcq', options: q.options?.length ? q.options : ['', '', '', ''], correct_option: null }
              : { type: 'cq', model_answer: q.model_answer ?? '' })}>
              <option value="mcq">MCQ</option>
              <option value="cq">CQ</option>
            </select>
          )}
          <button type="button" className="icon-btn" onClick={() => onMove(-1)} disabled={index === 0} aria-label={t('editor.move_up', { n })}>↑</button>
          <button type="button" className="icon-btn" onClick={() => onMove(1)} disabled={index === count - 1} aria-label={t('editor.move_down', { n })}>↓</button>
          <button type="button" className="icon-btn" onClick={onRemove} disabled={count === 1} aria-label={t('editor.remove', { n })}>✕</button>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`q${n}-prompt`}>{t('editor.question')}</label>
        <textarea id={`q${n}-prompt`} rows={2} maxLength={5000} value={q.prompt} onChange={(e) => onChange({ prompt: e.target.value })} aria-invalid={Boolean(errorFor('prompt'))} />
        {errorFor('prompt') && <span className="field-error">{errorFor('prompt')}</span>}
      </div>
      {q.type === 'mcq' ? (
        <fieldset className="options-editor">
          <legend>{t('editor.options')}</legend>
          {q.options.map((option, i) => (
            <div key={i} className="option-row">
              <input type="radio" name={`q${n}-correct`} checked={q.correct_option === i} onChange={() => onChange({ correct_option: i })}
                aria-label={t('editor.option_correct', { letter: L(i) })} />
              <span className="option-letter" aria-hidden="true">{L(i)}</span>
              <input aria-label={t('editor.option_label', { n, letter: L(i) })} maxLength={500} value={option} onChange={(e) => setOption(i, e.target.value)} />
              {q.options.length > 2 && <button type="button" className="icon-btn" onClick={() => removeOption(i)} aria-label={t('editor.remove_option', { letter: L(i) })}>✕</button>}
            </div>
          ))}
          {q.options.length < 6 && <button type="button" className="link-button" onClick={() => onChange({ options: [...q.options, ''] })}>＋ {t('editor.add_option')}</button>}
          {(errorFor('options') || errorFor('correct_option')) && <p className="field-error">{errorFor('options') ?? errorFor('correct_option')}</p>}
        </fieldset>
      ) : (
        <div className="field">
          <label htmlFor={`q${n}-model`}>{t('editor.model_answer')}</label>
          <textarea id={`q${n}-model`} rows={3} maxLength={5000} value={q.model_answer} onChange={(e) => onChange({ model_answer: e.target.value })} />
        </div>
      )}
      <div className="form-grid">
        <div className="field">
          <label htmlFor={`q${n}-marks`}>{t('editor.marks')}</label>
          <input id={`q${n}-marks`} type="number" min={1} max={100} value={q.marks} onChange={(e) => onChange({ marks: e.target.value })} aria-invalid={Boolean(errorFor('marks'))} />
          {errorFor('marks') && <span className="field-error">{errorFor('marks')}</span>}
        </div>
        <div className="field">
          <label htmlFor={`q${n}-explanation`}>{t('editor.explanation')}</label>
          <input id={`q${n}-explanation`} maxLength={5000} value={q.explanation} onChange={(e) => onChange({ explanation: e.target.value })} />
        </div>
      </div>
    </section>
  )
}
