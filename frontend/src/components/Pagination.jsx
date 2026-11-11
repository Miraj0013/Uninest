/** Previous / "Page N of M" / Next, from Laravel's pagination `meta`. Hidden when there is one page. */
export default function Pagination({ meta, onPage, label = 'Pages' }) {
  if (!meta || meta.last_page <= 1) return null
  const page = meta.current_page
  return (
    <nav className="pagination" aria-label={label}>
      <button type="button" className="secondary" onClick={() => onPage(page - 1)} disabled={page <= 1}>Previous</button>
      <span>Page {page} of {meta.last_page}</span>
      <button type="button" className="secondary" onClick={() => onPage(page + 1)} disabled={page >= meta.last_page}>Next</button>
    </nav>
  )
}
