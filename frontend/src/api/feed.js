import { apiRequest } from './client.js'

/**
 * News feed (Laravel PostController). A post: { id, title, body, truncated, author: {id, name} | null,
 * is_owner, course, score, my_vote, comments_count, created_at, updated_at }; a single post also has
 * `comments` (flat list with parent_id; build the thread with buildThread).
 */
const id = (value) => encodeURIComponent(String(value))

function query(params) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') search.set(key, String(value).trim())
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

export function listPosts({ page = 1, sort, search, author, course_id: courseId } = {}, { signal } = {}) {
  return apiRequest(`/api/posts${query({ page, sort, search, author, course_id: courseId })}`, { signal })
}

export async function getPost(postId, { signal } = {}) {
  return (await apiRequest(`/api/posts/${id(postId)}`, { signal })).data
}

export async function createPost({ title, body, courseId }) {
  return (await apiRequest('/api/posts', { method: 'POST', body: { title, body, course_id: courseId || null } })).data
}

export async function updatePost(postId, { title, body, courseId }) {
  return (await apiRequest(`/api/posts/${id(postId)}`, { method: 'PUT', body: { title, body, course_id: courseId || null } })).data
}

export function deletePost(postId) {
  return apiRequest(`/api/posts/${id(postId)}`, { method: 'DELETE' })
}

/** value: 1, -1 or 0 (remove). Resolves with { score, my_vote }. */
export async function votePost(postId, value) {
  return (await apiRequest(`/api/posts/${id(postId)}/vote`, { method: 'POST', body: { value } })).data
}

export async function addComment(postId, { body, parentId = null }) {
  return (await apiRequest(`/api/posts/${id(postId)}/comments`, { method: 'POST', body: { body, parent_id: parentId } })).data
}

export function deleteComment(commentId) {
  return apiRequest(`/api/comments/${id(commentId)}`, { method: 'DELETE' })
}

/** Flat comments → roots with nested `replies`, oldest first (a reply to a missing comment becomes a root). */
export function buildThread(comments) {
  const byId = new Map(comments.map((c) => [c.id, { ...c, replies: [] }]))
  const roots = []
  for (const comment of byId.values()) {
    const parent = comment.parent_id ? byId.get(comment.parent_id) : null
    if (parent) parent.replies.push(comment)
    else roots.push(comment)
  }
  return roots
}
