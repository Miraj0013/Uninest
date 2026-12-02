import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { createPost, listPosts } from '../api/feed.js'
import ErrorMessage from '../components/ErrorMessage.jsx'
import Pagination from '../components/Pagination.jsx'
import PostCard from '../feed/PostCard.jsx'
import PostForm from '../feed/PostForm.jsx'
import { useCatalog } from '../hooks/useCatalog.js'
import { usePolling } from '../hooks/usePolling.js'
import { useI18n } from '../i18n/I18nContext.jsx'

const idle = () => null

/** Discuss (/discuss): a forum — sort and course on the left, topics in a compact list. */
export default function FeedPage() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const sort = params.get('sort') === 'top' ? 'top' : 'new'
  const search = params.get('search') ?? ''
  const author = params.get('author') === 'me' ? 'me' : ''
  const courseId = params.get('course_id') ?? ''
  const page = Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1)
  const [writing, setWriting] = useState(false)
  const [searchText, setSearchText] = useState(search)
  const [posts, setPosts] = useState(null)
  const { courses } = useCatalog()
  const navigate = useNavigate()

  const { data, error, loading } = usePolling((signal) => listPosts({ page, sort, search, author, course_id: courseId }, { signal }),
    { key: params.toString(), nextDelay: idle })
  useEffect(() => setPosts(data?.data ?? null), [data])
  useEffect(() => setSearchText(search), [search])

  const setQuery = (changes) => {
    const next = new URLSearchParams(params)
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, String(value))
      else next.delete(key)
    }
    if (!('page' in changes)) next.delete('page')
    setParams(next)
  }

  async function publish(values) {
    const post = await createPost(values)
    navigate(`/posts/${post.id}`)
  }

  const views = [
    { key: 'new', label: t('discuss.newest'), icon: '🕒', active: sort === 'new' && !author, set: { sort: '', author: '' } },
    { key: 'top', label: t('discuss.top'), icon: '🔥', active: sort === 'top' && !author, set: { sort: 'top', author: '' } },
    { key: 'mine', label: t('discuss.mine'), icon: '✍', active: author === 'me', set: { sort: '', author: 'me' } },
  ]
  const replacePost = (updated) => setPosts((list) => list.map((p) => (p.id === updated.id ? updated : p)))
  return (
    <div className="container discuss">
      <nav className="side-nav" aria-label={t('discuss.views')}>
        <div role="tablist" aria-label={t('discuss.sort')} style={{ display: 'contents' }}>
          {views.map((v) => (
            <button key={v.key} type="button" role="tab" aria-selected={v.active} aria-current={v.active} onClick={() => setQuery(v.set)}>
              <span aria-hidden="true">{v.icon}</span>{v.label}
            </button>
          ))}
        </div>
        <h3>{t('common.courses')}</h3>
        <button type="button" aria-current={!courseId} onClick={() => setQuery({ course_id: '' })}>{t('common.all_courses')}</button>
        {courses.map((c) => (
          <button key={c.id} type="button" aria-current={courseId === String(c.id)} onClick={() => setQuery({ course_id: c.id })}>{c.code}</button>
        ))}
      </nav>

      <main>
        <div className="page-head">
          <div>
            <h1>{t('discuss.heading')}</h1>
            <p className="muted">{t('discuss.intro')}</p>
          </div>
          {!writing && <button type="button" onClick={() => setWriting(true)}>✎ {t('discuss.write')}</button>}
        </div>
        {writing && (
          <section className="card composer" aria-label={t('discuss.new_post')}>
            <PostForm courses={courses} onSave={publish} onCancel={() => setWriting(false)} />
          </section>
        )}
        <form role="search" className="toolbar" onSubmit={(e) => { e.preventDefault(); setQuery({ search: searchText.trim() }) }}>
          <div className="search-input">
            <label htmlFor="feed-search" className="visually-hidden">{t('discuss.search')}</label>
            <input id="feed-search" type="search" placeholder={t('discuss.search')} value={searchText} onChange={(e) => setSearchText(e.target.value)} />
          </div>
          <button type="submit" className="secondary">{t('common.search')}</button>
        </form>

        <ErrorMessage message={error ? t('discuss.load_error', { message: error.message }) : null} />
        {loading && posts === null && <p className="muted" role="status">{t('common.loading')}</p>}
        {posts && posts.length === 0 && (
          <div className="panel empty-state"><div className="empty-icon" aria-hidden="true">💬</div>
            <p>{search ? t('discuss.no_match') : author ? t('discuss.none_mine') : t('discuss.empty')}</p></div>
        )}
        {posts?.length > 0 && <ul className="topic-list">{posts.map((post) => <PostCard key={post.id} post={post} onChange={replacePost} />)}</ul>}
        <Pagination meta={data?.meta} onPage={(p) => setQuery({ page: String(p) })} label={t('discuss.pages')} />
      </main>
    </div>
  )
}
