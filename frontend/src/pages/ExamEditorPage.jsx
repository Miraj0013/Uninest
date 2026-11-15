import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { FORMAT_LABELS, getExam, saveExam } from '../api/exams.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import { useCatalog } from '../hooks/useCatalog.js'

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
        if (!loaded.is_owner) throw Object.assign(new Error('Only the author can edit this exam.'), { status: 403 })
        setExam({ ...loaded, course_id: loaded.course?.id ?? '', questions: loaded.questions.map(fromServer) })
      })
      .catch((e) => e?.name !== 'AbortError' && setLoadError(e))
    return () => controller.abort()
  }, [id])

  if (loadError) return <main className="narrow-main"><p className="error" role="alert">{loadError.message}</p><Link to="/exams">Back to Exam Studio</Link></main>
  if (!exam) return <main className="narrow-main"><p className="muted" role="status">Loading…</p></main>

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
  return (
    <main className="narrow-main">
      <p className="small"><Link to={id ? `/exams/${id}` : '/exams'}>← {id ? 'Back to the exam' : 'Exam Studio'}</Link></p>
      <h1>{id ? 'Edit exam' : 'Create an exam'}</h1>
      <form onSubmit={submit} noValidate>
        <section className="card">
          <h2>Details</h2>
          <fieldset className="choice-row">
            <legend>Who writes the questions?</legend>
            <label className="choice"><input type="radio" name="source" checked readOnly /> I write them</label>
            <label className="choice disabled" title="Coming with the next AI update">
              <input type="radio" name="source" disabled /> 🤖 Generate with AI <span className="badge idle">coming soon</span>
            </label>
          </fieldset>
          <div className="field">
            <label htmlFor="exam-title">Title</label>
            <input id="exam-title" maxLength={200} value={exam.title} onChange={(e) => set({ title: e.target.value })} aria-invalid={Boolean(fieldError('title'))} />
            {fieldError('title') && <span className="field-error">{fieldError('title')}</span>}
          </div>
          <div className="field">
            <label htmlFor="exam-description">Instructions (optional)</label>
            <textarea id="exam-description" rows={2} maxLength={5000} value={exam.description ?? ''} onChange={(e) => set({ description: e.target.value })} />
          </div>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="exam-format-select">Question types</label>
              <select id="exam-format-select" value={exam.format} onChange={(e) => changeFormat(e.target.value)}>
                {Object.entries(FORMAT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="exam-duration">Time limit (minutes)</label>
              <input id="exam-duration" type="number" min={1} max={300} value={exam.duration_minutes} onChange={(e) => set({ duration_minutes: e.target.value })}
                aria-invalid={Boolean(fieldError('duration_minutes'))} />
              {fieldError('duration_minutes') && <span className="field-error">{fieldError('duration_minutes')}</span>}
            </div>
            <div className="field">
              <label htmlFor="exam-course">Course (optional)</label>
              <select id="exam-course" value={exam.course_id} onChange={(e) => set({ course_id: e.target.value })}>
                <option value="">No course</option>
                {courses.map((c) => <option key={c.id} value={c.id}>{c.code} {c.title}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="exam-visibility">Who can take it?</label>
              <select id="exam-visibility" value={exam.visibility} onChange={(e) => set({ visibility: e.target.value })}>
                <option value="public">Public: everyone, with a leaderboard</option>
                <option value="private">Private: only me</option>
              </select>
            </div>
          </div>
        </section>

        {exam.questions.map((q, index) => (
          <QuestionEditor key={q.key} index={index} question={q} format={exam.format} count={exam.questions.length}
            errorFor={(field) => fieldError(`questions.${index}.${field}`)}
            onChange={(changes) => setQuestion(index, changes)} onRemove={() => removeQuestion(index)} onMove={(delta) => moveQuestion(index, delta)} />
        ))}

        <div className="actions add-question">
          {exam.format !== 'cq' && <button type="button" className="secondary" onClick={() => set({ questions: [...exam.questions, newMcq()] })}>＋ Add MCQ</button>}
          {exam.format !== 'mcq' && <button type="button" className="secondary" onClick={() => set({ questions: [...exam.questions, newCq()] })}>＋ Add CQ</button>}
          <span className="muted small">{exam.questions.length} questions · {totalMarks} marks</span>
        </div>

        <ErrorMessage message={error ? (error.status === 422 ? 'Please fix the highlighted fields.' : error.message) : null} />
        <div className="actions sticky-actions">
          <button type="submit" disabled={saving || exam.questions.length === 0}>{saving ? 'Saving…' : id ? 'Save changes' : 'Publish exam'}</button>
          <Link to={id ? `/exams/${id}` : '/exams'}>Cancel</Link>
        </div>
      </form>
    </main>
  )
}

function QuestionEditor({ index, question: q, format, count, errorFor, onChange, onRemove, onMove }) {
  const n = index + 1
  const setOption = (i, value) => onChange({ options: q.options.map((o, j) => (j === i ? value : o)) })
  const removeOption = (i) => onChange({
    options: q.options.filter((_, j) => j !== i),
    correct_option: q.correct_option === i ? null : q.correct_option > i ? q.correct_option - 1 : q.correct_option,
  })
  return (
    <section className="card question-editor" aria-label={`Question ${n}`}>
      <div className="question-head">
        <h2>Question {n} <span className={`format-tag ${q.type}`}>{q.type.toUpperCase()}</span></h2>
        <div className="actions">
          {format === 'mixed' && (
            <select aria-label={`Question ${n} type`} value={q.type} onChange={(e) => onChange(e.target.value === 'mcq'
              ? { type: 'mcq', options: q.options?.length ? q.options : ['', '', '', ''], correct_option: null }
              : { type: 'cq', model_answer: q.model_answer ?? '' })}>
              <option value="mcq">MCQ</option>
              <option value="cq">CQ</option>
            </select>
          )}
          <button type="button" className="secondary small-btn" onClick={() => onMove(-1)} disabled={index === 0} aria-label={`Move question ${n} up`}>↑</button>
          <button type="button" className="secondary small-btn" onClick={() => onMove(1)} disabled={index === count - 1} aria-label={`Move question ${n} down`}>↓</button>
          <button type="button" className="secondary danger small-btn" onClick={onRemove} disabled={count === 1} aria-label={`Remove question ${n}`}>✕</button>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`q${n}-prompt`}>Question</label>
        <textarea id={`q${n}-prompt`} rows={2} maxLength={5000} value={q.prompt} onChange={(e) => onChange({ prompt: e.target.value })} aria-invalid={Boolean(errorFor('prompt'))} />
        {errorFor('prompt') && <span className="field-error">{errorFor('prompt')}</span>}
      </div>
      {q.type === 'mcq' ? (
        <fieldset className="options-editor">
          <legend>Options (choose the correct one)</legend>
          {q.options.map((option, i) => (
            <div key={i} className="option-row">
              <input type="radio" name={`q${n}-correct`} checked={q.correct_option === i} onChange={() => onChange({ correct_option: i })}
                aria-label={`Option ${String.fromCharCode(65 + i)} is correct`} />
              <span className="option-letter" aria-hidden="true">{String.fromCharCode(65 + i)}</span>
              <input aria-label={`Question ${n} option ${String.fromCharCode(65 + i)}`} maxLength={500} value={option} onChange={(e) => setOption(i, e.target.value)} />
              {q.options.length > 2 && <button type="button" className="link-button" onClick={() => removeOption(i)} aria-label={`Remove option ${String.fromCharCode(65 + i)}`}>remove</button>}
            </div>
          ))}
          {q.options.length < 6 && <button type="button" className="link-button" onClick={() => onChange({ options: [...q.options, ''] })}>＋ Add option</button>}
          {(errorFor('options') || errorFor('correct_option')) && <p className="field-error">{errorFor('options') ?? errorFor('correct_option')}</p>}
        </fieldset>
      ) : (
        <div className="field">
          <label htmlFor={`q${n}-model`}>Model answer (used for marking and shown in the review)</label>
          <textarea id={`q${n}-model`} rows={3} maxLength={5000} value={q.model_answer} onChange={(e) => onChange({ model_answer: e.target.value })} />
        </div>
      )}
      <div className="form-grid">
        <div className="field">
          <label htmlFor={`q${n}-marks`}>Marks</label>
          <input id={`q${n}-marks`} type="number" min={1} max={100} value={q.marks} onChange={(e) => onChange({ marks: e.target.value })} aria-invalid={Boolean(errorFor('marks'))} />
          {errorFor('marks') && <span className="field-error">{errorFor('marks')}</span>}
        </div>
        <div className="field">
          <label htmlFor={`q${n}-explanation`}>Explanation (shown after submitting, optional)</label>
          <input id={`q${n}-explanation`} maxLength={5000} value={q.explanation} onChange={(e) => onChange({ explanation: e.target.value })} />
        </div>
      </div>
    </section>
  )
}
