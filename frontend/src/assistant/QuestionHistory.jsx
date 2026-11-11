import { useState } from 'react'
import { listQuestions } from '../api/questions.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import Pagination from '../components/Pagination.jsx'
import { usePolling } from '../hooks/usePolling.js'
import { PENDING_STATUSES } from './citations.js'

const STATUS_LABELS = { queued: 'Waiting', answering: 'Thinking', answered: 'Answered', refused: 'No answer found', failed: 'Failed' }
const STATUS_TONES = { queued: 'busy', answering: 'busy', answered: 'ok', refused: 'idle', failed: 'error' }

/** Your earlier questions, newest first. Click one to show it. */
export default function QuestionHistory({ activeId, onSelect, refreshKey }) {
  const [page, setPage] = useState(1)
  const { data, error, loading } = usePolling((signal) => listQuestions(page, { signal }), {
    key: `${page}-${refreshKey}`,
    nextDelay: ({ data: d, error: e }) => (e ? null : d?.data?.some((q) => PENDING_STATUSES.includes(q.status)) ? 5_000 : null),
  })
  const questions = data?.data ?? []

  return (
    <section className="card" aria-labelledby="history-heading">
      <h2 id="history-heading">Your questions</h2>
      <ErrorMessage message={error ? `Could not load your questions: ${error.message}` : null} />
      {loading && data === undefined && <p className="muted" role="status">Loading…</p>}
      {data && questions.length === 0 && <p className="muted">You haven&apos;t asked anything yet.</p>}
      <ul className="history">
        {questions.map((q) => (
          <li key={q.id}>
            <button type="button" className={`history-item${String(q.id) === String(activeId) ? ' current' : ''}`}
              aria-current={String(q.id) === String(activeId) ? 'true' : undefined} onClick={() => onSelect(q.id)}>
              <span className="history-question">{q.question}</span>
              <span className="small muted">
                <span className={`badge ${STATUS_TONES[q.status]}`}>{STATUS_LABELS[q.status] ?? q.status}</span>{' '}
                {new Date(q.created_at).toLocaleString()}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <Pagination meta={data?.meta} onPage={setPage} label="Question history pages" />
    </section>
  )
}
