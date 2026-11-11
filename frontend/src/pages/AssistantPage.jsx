import { useCallback, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import AskForm from '../assistant/AskForm.jsx'
import QuestionHistory from '../assistant/QuestionHistory.jsx'
import QuestionView from '../assistant/QuestionView.jsx'
import { useSelection } from '../selection/SelectionContext.jsx'

/**
 * AI assistant (/assistant): ask about the selected materials, follow the answer, and look
 * through earlier questions. ?question=ID shows one question, so the Back button works.
 */
export default function AssistantPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const activeId = searchParams.get('question')
  const [historyKey, setHistoryKey] = useState(0)
  const [prefill, setPrefill] = useState(null)
  const selection = useSelection()

  const refreshHistory = useCallback(() => setHistoryKey((k) => k + 1), [])

  function handleAsked(question) {
    setSearchParams({ question: String(question.id) })
    refreshHistory()
  }

  // "Ask again" after a failure: same question, and the materials that are still available.
  function handleAskAgain(question) {
    selection.clear()
    question.documents.filter((d) => !d.deleted).forEach((d) => selection.toggle({ id: d.document_id, title: d.title, original_name: d.original_name }))
    setPrefill({ text: question.question })
  }

  return (
    <main>
      <h1>AI assistant</h1>
      <p className="muted page-intro">
        Answers come only from the materials you select, and every answer shows the pages it is based on.
        The assistant can make mistakes: check the sources.
      </p>
      <AskForm onAsked={handleAsked} prefill={prefill} />
      {activeId && <QuestionView key={activeId} id={activeId} onFinished={refreshHistory} onAskAgain={handleAskAgain} />}
      <QuestionHistory activeId={activeId} onSelect={(id) => setSearchParams({ question: String(id) })} refreshKey={historyKey} />
    </main>
  )
}
