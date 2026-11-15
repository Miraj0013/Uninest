import { Link } from 'react-router-dom'
import { authorName, initials, timeAgo } from '../utils/format.js'
import VoteControl from './VoteControl.jsx'

/** A post in the feed: votes, title, author, excerpt, comment count. */
export default function PostCard({ post, onChange }) {
  return (
    <article className="post-card">
      <VoteControl post={post} onChange={onChange} />
      <div className="post-main">
        <h2 className="post-title"><Link to={`/posts/${post.id}`}>{post.title}</Link></h2>
        <p className="post-meta muted small">
          <span className="avatar sm" aria-hidden="true">{initials(authorName(post.author))}</span>
          {authorName(post.author)} · {timeAgo(post.created_at)}
          {post.course && <> · <span className="chip">{post.course.code}</span></>}
        </p>
        <p className="post-body">{post.body}</p>
        <p className="small">
          {post.truncated && <><Link to={`/posts/${post.id}`}>Read more</Link> · </>}
          <Link to={`/posts/${post.id}#comments`}>💬 {post.comments_count} {post.comments_count === 1 ? 'comment' : 'comments'}</Link>
        </p>
      </div>
    </article>
  )
}
