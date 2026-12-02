import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { listNotifications, markAllNotificationsRead, markNotificationRead } from '../api/notifications.js'
import { usePolling } from '../hooks/usePolling.js'
import { useI18n } from '../i18n/I18nContext.jsx'
import { timeAgo } from '../utils/format.js'
import Icon from '../components/Icon.jsx'

/** Check for new notifications every 30 s (60 s after an error). */
export const NOTIFICATIONS_POLL_MS = 30_000
const nextDelay = ({ error }) => (error ? (error.status === 401 ? null : 60_000) : NOTIFICATIONS_POLL_MS)

const ICONS = { post_comment: '💬', comment_reply: '↩', exam_attempt: '📝' }

/** Bell with an unread count; opens a list of the latest notifications. */
export default function NotificationBell() {
  const { data, refresh } = usePolling((signal) => listNotifications({ signal }), { key: 'notifications', nextDelay })
  const [open, setOpen] = useState(false)
  const [unread, setUnread] = useState(null) // local override right after marking read
  const panelRef = useRef(null)
  const navigate = useNavigate()
  const { t, lang } = useI18n()

  useEffect(() => setUnread(null), [data])
  useEffect(() => {
    if (!open) return undefined
    const close = (event) => {
      if (event.type === 'keydown' ? event.key === 'Escape' : !panelRef.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])

  const items = data?.data ?? []
  const count = unread ?? data?.unread_count ?? 0

  async function openItem(item) {
    setOpen(false)
    if (!item.read) {
      try {
        const result = await markNotificationRead(item.id)
        setUnread(result.unread_count)
      } catch {
        // still navigate; the next refresh shows the real state
      }
      refresh()
    }
    navigate(item.url)
  }

  async function readAll() {
    setUnread(0)
    try {
      await markAllNotificationsRead()
    } finally {
      refresh()
    }
  }

  return (
    <div className="bell" ref={panelRef}>
      <button type="button" className="icon-btn" onClick={() => setOpen(!open)} aria-expanded={open}
        aria-label={count > 0 ? t('bell.label_unread', { count }) : t('bell.label')}>
        <Icon name="bell" />
        {count > 0 && <span className="bell-count" aria-hidden="true">{count > 99 ? '99+' : count}</span>}
      </button>
      {open && (
        <div className="bell-panel" role="dialog" aria-label={t('bell.label')}>
          <div className="bell-head">
            <strong>{t('bell.label')}</strong>
            {count > 0 && <button type="button" className="link-button" onClick={readAll}>{t('bell.read_all')}</button>}
          </div>
          {items.length === 0
            ? <p className="muted small bell-empty">{t('bell.empty')}</p>
            : (
              <ul className="bell-list">
                {items.map((item) => (
                  <li key={item.id}>
                    <button type="button" className={`bell-item${item.read ? '' : ' unread'}`} onClick={() => openItem(item)}>
                      <span className="bell-icon" aria-hidden="true">{ICONS[item.kind] ?? '•'}</span>
                      <span>
                        <span className="bell-title">{item.params?.actor ? t(`bell.kind.${item.kind}`, item.params) : item.title}</span>
                        <span className="muted small" style={{ display: 'block' }}>{timeAgo(item.created_at, lang)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
        </div>
      )}
    </div>
  )
}
