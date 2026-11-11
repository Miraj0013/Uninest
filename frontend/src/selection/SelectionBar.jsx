import { Link } from 'react-router-dom'
import { useSelection } from './SelectionContext.jsx'

/** "3 selected for the AI assistant · Ask about them · Clear", shown while anything is selected. */
export default function SelectionBar() {
  const { count, clear } = useSelection()
  if (count === 0) return null
  return (
    <div className="selection-bar" role="region" aria-label="Selected materials">
      <span>{count} selected for the AI assistant</span>
      <span className="actions">
        <Link to="/assistant" className="button-link">Ask about {count === 1 ? 'it' : 'them'}</Link>
        <button type="button" className="secondary" onClick={clear}>Clear selection</button>
      </span>
    </div>
  )
}
