import { translate } from '../i18n/I18nContext.jsx'

/** "just now", "5 min ago", "3 h ago", "2 days ago", else the date — in the current language. */
export function timeAgo(iso, lang = 'en', now = Date.now()) {
  const then = Date.parse(iso ?? '')
  if (Number.isNaN(then)) return ''
  const seconds = Math.max(0, Math.round((now - then) / 1000))
  if (seconds < 60) return translate(lang, 'time.now')
  if (seconds < 3600) return translate(lang, 'time.minutes', { count: Math.floor(seconds / 60) })
  if (seconds < 86_400) return translate(lang, 'time.hours', { count: Math.floor(seconds / 3600) })
  const days = Math.floor(seconds / 86_400)
  if (days < 7) return translate(lang, 'time.days', { count: days })
  return new Date(then).toLocaleDateString(lang === 'bn' ? 'bn-BD' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

/** 754 → "12:34"; 3725 → "1:02:05". */
export function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

export const authorName = (author, t) => author?.name ?? (t ? t('common.deleted_user') : 'deleted user')

/** First letter(s) for an avatar circle. */
export function initials(name) {
  const parts = String(name ?? '?').trim().split(/\s+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase()
}
