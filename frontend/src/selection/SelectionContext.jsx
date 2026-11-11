import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../auth/AuthContext.jsx'

/** The AI service accepts at most 20 documents per question (Laravel enforces the same). */
export const MAX_SELECTED = 20

const SelectionContext = createContext(null)

/**
 * Documents chosen for the next question, kept above the routes so changing page
 * keeps them. Each entry is { id, title, original_name }. Milestone 9c adds the
 * checkboxes; 9b already removes deleted documents. Cleared when the user changes
 * (log out / log in), so one account never sees another's selection.
 */
export function SelectionProvider({ children }) {
  const { user } = useAuth()
  const [selected, setSelected] = useState(() => new Map())

  useEffect(() => {
    setSelected(new Map())
  }, [user?.id])

  const isSelected = useCallback((id) => selected.has(id), [selected])

  /** Select or unselect a document. Returns false if the limit stopped it. */
  const toggle = useCallback((document) => {
    if (!selected.has(document.id) && selected.size >= MAX_SELECTED) return false
    setSelected((current) => {
      const next = new Map(current)
      if (next.has(document.id)) next.delete(document.id)
      else if (next.size < MAX_SELECTED) next.set(document.id, { id: document.id, title: document.title, original_name: document.original_name })
      return next
    })
    return true
  }, [selected])

  const remove = useCallback((id) => {
    setSelected((current) => {
      if (!current.has(id)) return current
      const next = new Map(current)
      next.delete(id)
      return next
    })
  }, [])

  const clear = useCallback(() => setSelected(new Map()), [])

  const value = useMemo(
    () => ({ selected, count: selected.size, isSelected, toggle, remove, clear }),
    [selected, isSelected, toggle, remove, clear],
  )
  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>
}

export function useSelection() {
  const context = useContext(SelectionContext)
  if (context === null) {
    throw new Error('useSelection() must be used inside <SelectionProvider>')
  }
  return context
}
