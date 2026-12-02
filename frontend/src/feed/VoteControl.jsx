import { useState } from 'react'
import { votePost } from '../api/feed.js'
import { useI18n } from '../i18n/I18nContext.jsx'

/** ▲ score ▼. Clicking your current vote again removes it. You can't vote on your own post. */
export default function VoteControl({ post, onChange }) {
  const { t, num } = useI18n()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  async function vote(value) {
    const next = post.my_vote === value ? 0 : value
    setBusy(true)
    setError(null)
    try {
      const result = await votePost(post.id, next)
      onChange?.({ ...post, score: result.score, my_vote: result.my_vote })
    } catch (apiError) {
      setError(apiError.message)
    } finally {
      setBusy(false)
    }
  }

  const disabled = busy || post.is_owner
  const title = post.is_owner ? t('discuss.own_vote') : undefined
  return (
    <div className="vote" aria-label={t('discuss.votes')}>
      <button type="button" className={`vote-btn${post.my_vote === 1 ? ' on' : ''}`} onClick={() => vote(1)} disabled={disabled}
        aria-pressed={post.my_vote === 1} aria-label={t('discuss.upvote')} title={title}>▲</button>
      <span className={`vote-score${post.score > 0 ? ' pos' : post.score < 0 ? ' neg' : ''}`} aria-label={t('discuss.score', { score: post.score })}>{num(post.score)}</span>
      <button type="button" className={`vote-btn${post.my_vote === -1 ? ' on' : ''}`} onClick={() => vote(-1)} disabled={disabled}
        aria-pressed={post.my_vote === -1} aria-label={t('discuss.downvote')} title={title}>▼</button>
      {error && <span className="error small" role="alert">{error}</span>}
    </div>
  )
}
