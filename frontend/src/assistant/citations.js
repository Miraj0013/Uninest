/**
 * Turns an answer into plain-text pieces and citation markers, so React can render the
 * markers as links WITHOUT ever inserting the answer as HTML (it is model output from
 * student documents: untrusted). Recognises the same forms as the AI service:
 * [S1], [s1], [S1, S2], [S1; S2].
 */
const MARKER = /\[\s*(S\d+(?:\s*[,;]\s*S\d+)*)\s*\]/gi

/** @returns {Array<{ text: string } | { labels: string[] }>} */
export function splitAnswer(answer) {
  const parts = []
  let last = 0
  for (const match of (answer ?? '').matchAll(MARKER)) {
    if (match.index > last) parts.push({ text: answer.slice(last, match.index) })
    parts.push({ labels: match[1].split(/[,;]/).map((label) => label.trim().toUpperCase()) })
    last = match.index + match[0].length
  }
  if (last < (answer ?? '').length) parts.push({ text: answer.slice(last) })
  return parts
}

export const PENDING_STATUSES = ['queued', 'answering']

export function isFinished(question) {
  return question !== undefined && question !== null && !PENDING_STATUSES.includes(question.status)
}

/** What each refusal_reason means for a student (Laravel/AI service codes). */
export const REFUSAL_HINTS = {
  no_relevant_sources: "Nothing in the selected materials was close enough to your question. Try rephrasing it or selecting other materials."
    + ' Ask one specific question that names the topic, for example "What is the formula for the expected time in PERT?".'
    + ' The assistant answers questions from your materials; it does not write new content such as tests or essays.',
  model_refused: 'The assistant found related passages, but they do not answer this question. The passages are below.',
  no_citations: 'The assistant could not give an answer that points to the materials, so it was withheld. The passages it found are below and may still help.',
  only_invalid_citations: 'The assistant referred to passages it was not given, so the answer was withheld. The passages it found are below.',
}
