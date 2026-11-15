import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import App from '../App.jsx'
import { AuthProvider } from '../auth/AuthContext.jsx'

/**
 * Render the whole app at `path`, like main.jsx does (MemoryRouter instead of the browser URL).
 * `extra` is rendered next to the app, inside the providers.
 */
export function renderApp(path = '/', extra = null) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        {extra}
        <App />
      </AuthProvider>
    </MemoryRouter>,
  )
}
