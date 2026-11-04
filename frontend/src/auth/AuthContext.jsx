import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { onUnauthorized } from '../api/client.js'
import * as authApi from '../api/auth.js'

const AuthContext = createContext(null)

/**
 * Knows who is logged in. On start it asks GET /api/user; afterwards any request
 * that answers 401 (session expired) logs the user out here, and RequireAuth then
 * shows the login page.
 *
 * user: undefined = still checking, null = logged out, object = logged in.
 */
export function AuthProvider({ children }) {
  const [user, setUser] = useState(undefined)
  const [startupError, setStartupError] = useState(null)

  useEffect(() => {
    const controller = new AbortController()
    authApi.getCurrentUser({ signal: controller.signal })
      .then((current) => setUser(current))
      .catch((error) => {
        if (error?.name === 'AbortError') return
        setStartupError(error.message)
        setUser(null)
      })
    onUnauthorized(() => setUser(null))

    return () => {
      controller.abort()
      onUnauthorized(null)
    }
  }, [])

  const login = useCallback(async (credentials) => {
    const loggedIn = await authApi.login(credentials)
    setStartupError(null)
    setUser(loggedIn)
    return loggedIn
  }, [])

  const register = useCallback(async (details) => {
    const created = await authApi.register(details)
    setStartupError(null)
    setUser(created)
    return created
  }, [])

  const logout = useCallback(async () => {
    try {
      await authApi.logout()
    } finally {
      setUser(null) // even if the server couldn't be reached, forget the user here
    }
  }, [])

  const value = useMemo(
    () => ({ user, loading: user === undefined, startupError, login, register, logout }),
    [user, startupError, login, register, logout],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (context === null) {
    throw new Error('useAuth() must be used inside <AuthProvider>')
  }
  return context
}
