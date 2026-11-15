import { apiRequest } from './client.js'

/** The bell: { data: [{ id, kind, title, url, read, created_at }], unread_count }. */
export function listNotifications({ signal } = {}) {
  return apiRequest('/api/notifications', { signal })
}

export function markNotificationRead(notificationId) {
  return apiRequest(`/api/notifications/${encodeURIComponent(notificationId)}/read`, { method: 'POST' })
}

export function markAllNotificationsRead() {
  return apiRequest('/api/notifications/read-all', { method: 'POST' })
}
