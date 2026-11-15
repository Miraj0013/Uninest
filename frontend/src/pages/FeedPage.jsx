import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { FORMAT_LABELS, listExams } from '../api/exams.js'
import { createPost, listPosts } from '../api/feed.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import Pagination from '../components/Pagination.jsx'
import PostCard from '../feed/PostCard.jsx'
import PostForm from '../feed/PostForm.jsx'
import { useCatalog } from '../hooks/useCatalog.js'
import { usePolling } from '../hooks/usePolling.js'

const idle = () => null

/** Home (/): the community feed, Codeforces style, with recent exams on the side. */
export default function FeedPage() {
  const [params, setParams] = useSearchParams()
  const sort = params.get('sort') === 'top' ? 'top' : 'new'
  const search = params.get('search') ?? ''
  const author = params.get('author') === 'me' ? 'me' : ''
  const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1)
  const [writing, setWriting] = useState(false)
  const [searchText, setSearchText] = useState(search)
  const [posts, setPosts] = useState(null)
  const { courses } = useCatalog()
  const navigate = useNavigate()

  const { data, error, loading } = usePolling((signal) => listPosts({ page, sort, search, author }, { signal }),
    { key: params.toString(), nextDelay: idle })
  useEffect(() => setPosts(data?.data ?? null), [data])
  useEffect(() => setSearchText(search), [search])

  const setQuery = (changes) => {
    const next = new URLSearchParams(params)
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    if (!('page' in changes)) next.delete('page')
    setParams(next)
  }

  async function publish(values) {
    const post = await createPost(values)
    navigate(`/posts/${post.id}`)
  }

  const replacePost = (updated) => setPosts((list) => list.map((p) => (p.id === updated.id ? updated : p)))
  return (
    <div className="with-sidebar">
      <main className="feed">
        <div className="page-head">
          <h1>Community</h1>
          {!writing && <button type="button" onClick={() => setWriting(true)}>✎ Write a post</button>}
        </div>
        {writing && (
          <section className="card" aria-label="New post">
            <PostForm courses={courses} onSave={publish} onCancel={() => setWriting(false)} />
          </section>
        )}

        <div className="toolbar">
          <div className="tabs" role="tablist" aria-label="Sort posts">
            <button type="button" role="tab" aria-selected={sort === 'new' && !author} className={sort === 'new' && !author ? 'tab active' : 'tab'} onClick={() => setQuery({ sort: '', author: '' })}>Newest</button>
            <button type="button" role="tab" aria-selected={sort === 'top' && !author} className={sort === 'top' && !author ? 'tab active' : 'tab'} onClick={() => setQuery({ sort: 'top', author: '' })}>Top rated</button>
            <button type="button" role="tab" aria-selected={author === 'me'} className={author === 'me' ? 'tab active' : 'tab'} onClick={() => setQuery({ sort: '', author: 'me' })}>My posts</button>
          </div>
          <form role="search" className="search" onSubmit={(e) => { e.preventDefault(); setQuery({ search: searchText.trim() }) }}>
            <label htmlFor="feed-search" className="visually-hidden">Search posts</label>
            <input id="feed-search" type="search" placeholder="Search posts" value={searchText} onChange={(e) => setSearchText(e.target.value)} />
            <button type="submit" className="secondary">Search</button>
          </form>
        </div>

        <ErrorMessage message={error ? `Could not load posts: ${error.message}` : null} />
        {loading && posts === null && <p className="muted" role="status">Loading…</p>}
        {posts && posts.length === 0 && (
          <div className="empty card">
            <p>{search ? 'No posts match your search.' : author ? "You haven't posted yet." : 'No posts yet. Start the conversation!'}</p>
          </div>
        )}
        {posts?.map((post) => <PostCard key={post.id} post={post} onChange={replacePost} />)}
        <Pagination meta={data?.meta} onPage={(p) => setQuery({ page: String(p) })} label="Feed pages" />
      </main>
      <ExamSidebar />
    </div>
  )
}

/** Latest public exams, like a contest list next to the blog. */
function ExamSidebar() {
  const { data } = usePolling((signal) => listExams({ scope: 'public' }, { signal }), { key: 'sidebar-exams', nextDelay: idle })
  const exams = data?.data?.slice(0, 5) ?? []
  return (
    <aside className="sidebar" aria-label="Exam Studio">
      <section className="card side-card">
        <h2>Latest exams</h2>
        {exams.length === 0 && <p className="muted small">No public exams yet.</p>}
        <ul className="side-list">
          {exams.map((exam) => (
            <li key={exam.id}>
              <Link to={`/exams/${exam.id}`}>{exam.title}</Link>
              <span className="muted small"> · {FORMAT_LABELS[exam.format]} · {exam.duration_minutes} min</span>
            </li>
          ))}
        </ul>
        <p className="small"><Link to="/exams">Open Exam Studio →</Link></p>
      </section>
      <section className="card side-card">
        <h2>Study</h2>
        <ul className="side-list">
          <li><Link to="/library">Browse the library</Link></li>
          <li><Link to="/uploads">Upload a material</Link></li>
          <li><Link to="/exams/new">Create a practice exam</Link></li>
        </ul>
      </section>
    </aside>
  )
}
