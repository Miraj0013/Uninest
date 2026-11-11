import MaterialBrowser from '../documents/MaterialBrowser.jsx'
import { useCatalog } from '../hooks/useCatalog.js'

/** "Explore materials" (/explore): every material students have shared, yours included. */
export default function ExplorePage() {
  const catalog = useCatalog()
  return (
    <main>
      <h1>Explore materials</h1>
      <p className="muted page-intro">Slides, notes and handouts shared by students. Filter by your course, section and teacher.</p>
      <MaterialBrowser scope="shared" catalog={catalog} listHeading="Shared materials"
        emptyText="No materials have been shared yet. Upload one from My materials to be the first." />
    </main>
  )
}
