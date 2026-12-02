import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { addComment, buildThread, deleteComment, deletePost, getPost, updatePost } from '../api/feed.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import PostForm from '../feed/PostForm.jsx'
import VoteControl from '../feed/VoteControl.jsx'
import { useCatalog } from '../hooks/useCatalog.js'
import { useI18n } from '../i18n/I18nContext.jsx'
import { authorName, initials, timeAgo } from '../utils/format.js'

/** One post (/posts/:id) with votes and the threaded discussion. */
export default function PostPage() {
  const { id } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const { courses } = useCatalog()
  const { t, lang } = useI18n()
  const [post, setPost] = useState(null)
  const [error, setError] = useState(null)
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setPost(null)
    setError(null)
    getPost(id, { signal: controller.signal }).then(setPost).catch((e) => e?.name !== 'AbortError' && setError(e))
    return () => controller.abort()
  }, [id])

  // Jump to #comment-N (links from notifications) once the comments are on the page, and mark it:
  // CSS :target doesn't update when the app navigates without reloading.
  useEffect(() => {
    if (!post || !location.hash) return
    const element = document.getElementById(location.hash.slice(1))
    document.querySelectorAll('.comment.targeted').forEach((e) => e.classList.remove('targeted'))
    element?.classList.add('targeted')
    element?.scrollIntoView?.({ block: 'center' })
  }, [post, location.hash])

  if (error) {
    return <main className="container narrow"><p className="error" role="alert">{error.status === 404 ? t('post.gone') : t('post.load_error', { message: error.message })}</p><Link to="/discuss">{t('post.back')}</Link></main>
  }
  if (!post) return <main className="container narrow"><p className="muted" role="status">{t('common.loading')}</p></main>

  async function save(values) {
    const updated = await updatePost(post.id, values)
    setPost({ ...post, ...updated })
    setEditing(false)
  }

  async function remove() {
    try {
      await deletePost(post.id)
      navigate('/discuss')
    } catch (apiError) {
      setError(apiError)
    }
  }

  const comments = post.comments ?? []
  const addToThread = (comment) => setPost({ ...post, comments: [...comments, comment], comments_count: post.comments_count + 1 })
  const removeFromThread = (commentId, keptAsDeleted) => setPost({
    ...post,
    comments: keptAsDeleted
      ? comments.map((c) => (c.id === commentId ? { ...c, body: '[deleted]', author: null, is_owner: false } : c))
      : comments.filter((c) => c.id !== commentId),
    comments_count: keptAsDeleted ? post.comments_count : post.comments_count - 1,
  })

  const name = authorName(post.author, t)
  return (
    <main className="container narrow">
      <p className="crumbs"><Link to="/discuss">{t('nav.discuss')}</Link>{post.course && <> / {post.course.code}</>}</p>
      <article className="card article">
        {editing ? (
          <PostForm initial={post} courses={courses} submitLabel={t('common.save_changes')} onSave={save} onCancel={() => setEditing(false)} />
        ) : (
          <div className="article-head">
            <VoteControl post={post} onChange={(p) => setPost({ ...post, ...p })} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <h1 className="article-title">{post.title}</h1>
              <p className="byline">
                <span className="avatar sm" aria-hidden="true">{initials(name)}</span>
                <strong>{name}</strong> · {timeAgo(post.created_at, lang)}
                {post.updated_at !== post.created_at && ` · ${t('post.edited')}`}
                {post.course && <span className="chip">{post.course.code} {post.course.title}</span>}
              </p>
              <p className="article-body">{post.body}</p>
              {post.is_owner && !confirming && (
                <div className="actions">
                  <button type="button" className="secondary sm" onClick={() => setEditing(true)}>{t('common.edit')}</button>
                  <button type="button" className="secondary danger sm" onClick={() => setConfirming(true)}>{t('common.delete')}</button>
                </div>
              )}
              {confirming && (
                <div className="confirm" role="alertdialog" aria-label={t('post.delete_title')}>
                  <p>{t('post.delete_text')}</p>
                  <div className="actions">
                    <button type="button" className="danger" onClick={remove}>{t('common.yes_delete')}</button>
                    <button type="button" className="secondary" onClick={() => setConfirming(false)}>{t('common.cancel')}</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </article>

      <section className="card" id="comments" aria-labelledby="comments-heading">
        <h2 id="comments-heading">{t('common.comments', { count: post.comments_count })}</h2>
        <CommentForm postId={post.id} onAdded={addToThread} />
        <CommentThread postId={post.id} comments={buildThread(comments)} onAdded={addToThread} onRemoved={removeFromThread} />
      </section>
    </main>
  )
}

function CommentForm({ postId, parentId = null, onAdded, onCancel, autoFocus = false }) {
  const { t } = useI18n()
  const [body, setBody] = useState('')
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)

  async function submit(event) {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      onAdded(await addComment(postId, { body, parentId }))
      setBody('')
      onCancel?.()
    } catch (apiError) {
      setError(apiError.message)
    } finally {
      setSaving(false)
    }
  }

  const label = parentId ? t('post.your_reply') : t('post.add_comment')
  const fieldId = parentId ? `reply-to-${parentId}` : 'new-comment' // not comment-N: those ids are the comments' anchors
  return (
    <form onSubmit={submit} className="comment-form" noValidate>
      <label htmlFor={fieldId} className="visually-hidden">{label}</label>
      <textarea id={fieldId} rows={parentId ? 2 : 3} maxLength={5000} placeholder={label} value={body}
        onChange={(e) => setBody(e.target.value)} autoFocus={autoFocus} />
      <ErrorMessage message={error} />
      <div className="actions">
        <button type="submit" className={parentId ? 'sm' : undefined} disabled={saving || !body.trim()}>{saving ? t('common.sending') : parentId ? t('post.reply') : t('post.comment')}</button>
        {onCancel && <button type="button" className="secondary sm" onClick={onCancel}>{t('common.cancel')}</button>}
      </div>
    </form>
  )
}

function CommentThread({ postId, comments, onAdded, onRemoved, depth = 0 }) {
  const { t } = useI18n()
  if (comments.length === 0) return depth === 0 ? <p className="muted small">{t('post.no_comments')}</p> : null
  return (
    <ul className={depth === 0 ? 'thread' : 'thread nested'}>
      {comments.map((comment) => (
        <CommentItem key={comment.id} postId={postId} comment={comment} onAdded={onAdded} onRemoved={onRemoved} depth={depth} />
      ))}
    </ul>
  )
}

function CommentItem({ postId, comment, onAdded, onRemoved, depth }) {
  const { t, lang } = useI18n()
  const [replying, setReplying] = useState(false)
  const [error, setError] = useState(null)
  const deleted = comment.author === null && comment.body === '[deleted]'

  async function remove() {
    setError(null)
    try {
      await deleteComment(comment.id)
      onRemoved(comment.id, comment.replies.length > 0)
    } catch (apiError) {
      setError(apiError.message)
    }
  }

  return (
    <li id={`comment-${comment.id}`} className="comment">
      <p className="byline">
        <span className="avatar sm" aria-hidden="true">{initials(authorName(comment.author, t))}</span>
        <strong>{authorName(comment.author, t)}</strong> · {timeAgo(comment.created_at, lang)}
      </p>
      <p className={`comment-body${deleted ? ' muted' : ''}`}>{comment.body}</p>
      <div className="comment-actions small">
        {depth < 6 && !deleted && <button type="button" className="link-button" onClick={() => setReplying(!replying)}>{t('post.reply')}</button>}
        {comment.is_owner && <button type="button" className="link-button" onClick={remove}>{t('common.delete')}</button>}
        {error && <span className="error" role="alert">{error}</span>}
      </div>
      {replying && <CommentForm postId={postId} parentId={comment.id} onAdded={onAdded} onCancel={() => setReplying(false)} autoFocus />}
      <CommentThread postId={postId} comments={comment.replies} onAdded={onAdded} onRemoved={onRemoved} depth={depth + 1} />
    </li>
  )
}
