import { useI18n } from '../i18n/I18nContext.jsx'

const level = (count) => (count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : count <= 6 ? 3 : 4)
const dayDate = (iso) => new Date(`${iso}T00:00:00`)

/** Longest run of active days, and the run that ends today (or yesterday, if today is still empty). */
export function streaks(days) {
  let best = 0
  let run = 0
  for (const d of days) {
    run = d.count > 0 ? run + 1 : 0
    best = Math.max(best, run)
  }
  let current = 0
  let i = days.length - 1
  if (i >= 0 && days[i].count === 0) i -= 1 // today isn't over yet
  for (; i >= 0 && days[i].count > 0; i -= 1) current += 1
  return { best, current }
}

/**
 * A Codeforces-style activity calendar: one column per week (Sunday on top), month names above,
 * Mon / Wed / Fri on the left, a Less → More legend, and totals with streaks underneath.
 * The grid stretches to the panel width, so the cells always line up.
 */
export default function Heatmap({ days = [] }) {
  const { t, num, lang } = useI18n()
  if (days.length === 0) return null
  const locale = lang === 'bn' ? 'bn-BD' : 'en-GB'
  const lead = dayDate(days[0].date).getDay() // empty cells before the first day, so rows are weekdays
  const cells = [...Array(lead).fill(null), ...days]
  const weeks = Math.ceil(cells.length / 7)

  // A month label above the first week that contains the 1st of that month (and above week 0).
  const months = []
  for (let w = 0; w < weeks; w += 1) {
    const week = cells.slice(w * 7, w * 7 + 7).filter(Boolean)
    const first = week.find((d) => dayDate(d.date).getDate() === 1) ?? (w === 0 ? week[0] : null)
    if (first) months.push({ week: w, label: dayDate(first.date).toLocaleDateString(locale, { month: 'short' }) })
  }
  // The leading partial month gets no label when the next month starts within two weeks (no overlap).
  if (months.length > 1 && months[0].week === 0 && months[1].week <= 2) months.shift()
  const weekday = (n) => new Date(2026, 10, 29 + n).toLocaleDateString(locale, { weekday: 'short' }) // 29 Nov 2026 is a Sunday
  const total = days.reduce((sum, d) => sum + d.count, 0)
  const active = days.filter((d) => d.count > 0).length
  const { best, current } = streaks(days)

  return (
    <div className="activity">
      <div className="activity-grid" style={{ '--weeks': weeks }} role="img" aria-label={t('heat.label', { count: total, days: days.length })}>
        <span className="activity-corner" />
        {Array.from({ length: weeks }, (_, w) => {
          const m = months.find((x) => x.week === w)
          return <span key={`m${w}`} className="activity-month" style={{ gridColumn: w + 2 }}>{m?.label ?? ''}</span>
        })}
        {[0, 1, 2, 3, 4, 5, 6].map((row) => (
          <span key={`d${row}`} className="activity-day" style={{ gridRow: row + 2 }}>{row % 2 === 1 ? weekday(row) : ''}</span>
        ))}
        {cells.map((day, i) => (
          <span key={day?.date ?? `pad${i}`} className={day ? `heat l${level(day.count)}` : 'heat pad'}
            style={{ gridColumn: Math.floor(i / 7) + 2, gridRow: (i % 7) + 2 }}
            title={day ? t('heat.cell', { count: day.count, date: dayDate(day.date).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' }) }) : undefined} />
        ))}
      </div>
      <div className="activity-legend">
        <span>{t('home.less')}</span>
        {[0, 1, 2, 3, 4].map((l) => <span key={l} className={`heat l${l}`} />)}
        <span>{t('home.more')}</span>
      </div>
      <dl className="activity-stats">
        <div><dt>{t('heat.total')}</dt><dd>{num(total)}</dd></div>
        <div><dt>{t('heat.active_days')}</dt><dd>{num(active)}</dd></div>
        <div><dt>{t('heat.best_streak')}</dt><dd>{t('heat.days', { count: best })}</dd></div>
        <div><dt>{t('heat.current_streak')}</dt><dd>{t('heat.days', { count: current })}</dd></div>
      </dl>
    </div>
  )
}
