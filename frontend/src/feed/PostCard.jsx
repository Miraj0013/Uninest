import { Link } from 'react-router-dom'
import { useI18n } from '../i18n/I18nContext.jsx'
import { authorName, initials, timeAgo } from '../utils/format.js'
import VoteControl from './VoteControl.jsx'

/** One topic row in Discuss: votes · title, excerpt, author · reply count. */
export default function PostCard({ post, onChange }) {
  const { t, num, lang } = useI18n()
  const name = authorName(post.author, t)
  return (
    <li className="topic">
      <VoteControl post={post} onChange={onChange} />
      <article>
        <h2 className="topic-title"><Link to={`/posts/${post.id}`}>{post.title}</Link></h2>
        <p className="topic-excerpt">{post.body}</p>
        <div className="topic-meta">
          <span className="avatar sm" aria-hidden="true">{initials(name)}</span>
          <span>{name}</span>
          <span>· {timeAgo(post.created_at, lang)}</span>
          {post.course && <span className="chip">{post.course.code}</span>}
          {post.truncated && <Link to={`/posts/${post.id}`}>· {t('discuss.read_more')}</Link>}
        </div>
      </article>
      <Link className="topic-count" to={`/posts/${post.id}#comments`} aria-label={t('common.comments', { count: post.comments_count })}>
        <strong>{num(post.comments_count)}</strong>{t('discuss.replies')}
      </Link>
    </li>
  )
}
