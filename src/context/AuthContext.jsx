import { createContext, useState, useContext, useEffect, useCallback, useRef } from 'react'
import { API_BASE_URL } from '../config/apiBaseUrl'
import {
  clearCachedOfflineStores,
  clearOfflineStorage,
  discardSyncQueueEntriesFromOtherSessions,
} from '../utils/offlineStorage'
import { purgeAppCaches } from '../utils/cachePurge'
import { currentSessionIdentity, identityOfUser } from '../utils/sessionIdentity'
import { extractApiErrorMessage } from '../utils/errorFormat'

const AuthContext = createContext(null)

const LAST_SESSION_IDENTITY_KEY = 'last_session_identity'
const FORMULA_COGS_KEYS = [
  'goldroad_formula_cogs_v2',
  'goldroad_formula_cogs_v2_draft',
  'goldroad_formula_cogs_v2_meta',
]

const purgeAccountSwitchData = async () => {
  for (const key of FORMULA_COGS_KEYS) {
    localStorage.removeItem(key)
  }
  localStorage.removeItem('ideasNotesData')
  localStorage.removeItem('contentCalendarData')

  try {
    sessionStorage.clear()
  } catch (e) {
    console.error('SessionStorage clear error:', e)
  }

  try {
    await purgeAppCaches()
  } catch (e) {
    console.error('Cache purge error on account switch:', e)
  }

  try {
    await clearCachedOfflineStores()
  } catch (e) {
    console.error('Offline store purge error on account switch:', e)
  }
}

const bestEffortUnsubscribePush = async () => {
  if (
    typeof navigator === 'undefined' ||
    !navigator.serviceWorker ||
    typeof window === 'undefined' ||
    !('PushManager' in window)
  ) {
    return
  }

  let timeoutId = null
  try {
    const existingReg =
      typeof navigator.serviceWorker.getRegistration === 'function'
        ? await navigator.serviceWorker.getRegistration()
        : null
    if (!existingReg) {
      return
    }

    const registration = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('Service worker ready timeout')), 1500)
      }),
    ])
    const subscription = await registration?.pushManager?.getSubscription?.()
    if (!subscription) {
      return
    }

    const payload =
      typeof subscription.toJSON === 'function' ? subscription.toJSON() : subscription
    try {
      await fetch(`${API_BASE_URL}/notifications/unsubscribe`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
    } catch (err) {
      console.warn('Best-effort backend push unsubscribe failed:', err)
    }

    await subscription.unsubscribe().catch(() => {})
  } catch (err) {
    console.warn('Best-effort push unsubscribe skipped:', err)
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId)
    }
  }
}

const parseErrorResponse = async (response, fallbackMessage) => {
  const contentType = response.headers.get('content-type') || ''

  if (contentType.includes('application/json')) {
    try {
      const payload = await response.json()
      return extractApiErrorMessage(payload, fallbackMessage)
    } catch {
      return `${fallbackMessage} (${response.status})`
    }
  }

  try {
    const text = await response.text()
    if (text.includes('No such app')) {
      return 'API target is unavailable. Check frontend API proxy/backend URL.'
    }
  } catch {
    // Ignore body read failures and return status fallback
  }

  return `${fallbackMessage} (${response.status})`
}

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider')
  }
  return context
}

export function AuthProvider({ children }) {
  // Read cached user from localStorage
  const cachedUser = (() => {
    try {
      const stored = localStorage.getItem('user_data')
      return stored ? JSON.parse(stored) : null
    } catch {
      return null
    }
  })()

  // Wait for session validation whenever there is no cached user
  const [user, setUser] = useState(cachedUser)
  const [loading, setLoading] = useState(!cachedUser)
  const authSeqRef = useRef(0)

  // Background validation - never shows loading screen on reload when cachedUser exists
  const validateSession = useCallback(async () => {
    const seq = ++authSeqRef.current

    try {
      const response = await fetch(`${API_BASE_URL}/api/auth/me`, {
        credentials: 'include',
      })

      if (seq !== authSeqRef.current) {
        return null
      }

      if (response.ok) {
        const data = await response.json()
        if (seq !== authSeqRef.current) {
          return null
        }

        const previousIdentity =
          currentSessionIdentity() || localStorage.getItem(LAST_SESSION_IDENTITY_KEY)
        const nextIdentity = identityOfUser(data)
        if (previousIdentity && nextIdentity && previousIdentity !== nextIdentity) {
          await purgeAccountSwitchData()
          if (seq !== authSeqRef.current) {
            return null
          }
        }

        if (nextIdentity) {
          localStorage.setItem(LAST_SESSION_IDENTITY_KEY, nextIdentity)
        }
        setUser(data)
        localStorage.setItem('user_data', JSON.stringify(data))
        return data
      }

      if (response.status === 401 || response.status === 403) {
        // Session expired or invalid. Preserve last_session_identity so a subsequent
        // login by a different account still detects the switch, and clear cached
        // user/notes/drafts. Removing `user_data` also closes the implicit path into
        // a cross-user replay (src/utils/sessionIdentity.js).
        const existingIdentity = currentSessionIdentity()
        if (existingIdentity) {
          localStorage.setItem(LAST_SESSION_IDENTITY_KEY, existingIdentity)
        }
        setUser(null)
        localStorage.removeItem('user_data')
        localStorage.removeItem('ideasNotesData')
        localStorage.removeItem('goldroad_formula_cogs_v2_draft')
        return null
      }

      // Transient 5xx / 429: retain cached user just like network error
      try {
        const stored = localStorage.getItem('user_data')
        return stored ? JSON.parse(stored) : null
      } catch {
        return null
      }
    } catch (error) {
      if (seq !== authSeqRef.current) {
        return null
      }
      console.error('Auth check failed:', error)
      // On network error, keep cached user (don't kick them out)
      try {
        const stored = localStorage.getItem('user_data')
        return stored ? JSON.parse(stored) : null
      } catch {
        return null
      }
    } finally {
      if (seq === authSeqRef.current) {
        setLoading(false)
      }
    }
  }, [])

  // Mark that the app has been opened this session and listen for 401 unauthorized events
  useEffect(() => {
    sessionStorage.setItem('app_opened', 'true')
    validateSession()

    const onUnauthorized = () => {
      authSeqRef.current += 1
      const existingIdentity = currentSessionIdentity()
      if (existingIdentity) {
        localStorage.setItem(LAST_SESSION_IDENTITY_KEY, existingIdentity)
      }
      localStorage.removeItem('user_data')
      localStorage.removeItem('ideasNotesData')
      localStorage.removeItem('goldroad_formula_cogs_v2_draft')
      setUser(null)
    }
    window.addEventListener('auth-unauthorized', onUnauthorized)
    return () => window.removeEventListener('auth-unauthorized', onUnauthorized)
  }, [validateSession])

  const login = async (username, password, rememberMe = false) => {
    authSeqRef.current += 1
    const previousIdentity =
      currentSessionIdentity() || localStorage.getItem(LAST_SESSION_IDENTITY_KEY)

    const formData = new FormData()
    formData.append('username', username)
    formData.append('password', password)
    formData.append('remember_me', rememberMe)

    const response = await fetch(`${API_BASE_URL}/api/auth/login`, {
      method: 'POST',
      credentials: 'include',
      body: formData,
    })

    if (!response.ok) {
      const message = await parseErrorResponse(response, 'Login failed')
      throw new Error(message)
    }

    const data = await response.json()

    // Validate cookie-based session immediately; avoids silent login loops.
    const validatedUser = await validateSession()
    if (!validatedUser) {
      throw new Error(
        'Login succeeded but the session cookie was not persisted. Check API domain/cookie configuration.'
      )
    }

    // Ensure account-switch purge runs even if validateSession did not see previousIdentity
    const nextIdentity = identityOfUser(validatedUser)
    if (previousIdentity && nextIdentity && previousIdentity !== nextIdentity) {
      await purgeAccountSwitchData()
      localStorage.setItem(LAST_SESSION_IDENTITY_KEY, nextIdentity)
      localStorage.setItem('user_data', JSON.stringify(validatedUser))
    }

    // The identity on this device just changed, and the offline queue is stamped with
    // the session that queued each entry. An entry stamped with any other identity
    // would replay under the cookie this login just established - user A's queued
    // shipment going out as user B - so those go now, at the boundary.
    //
    // This is not `clearOfflineStorage()`: entries this user queued themselves keep
    // their stamp and still replay, which is what "will sync when you are back
    // online" promised them. Logout still wipes the store outright, because there the
    // session is over rather than replaced.
    //
    // A failure here is logged and not thrown: a device whose IndexedDB just stopped
    // answering cannot be holding queue entries, and refusing the login would leave
    // the user signed out over a session the server has already created. The replay
    // itself is what refuses a foreign entry, so it does not depend on this running.
    try {
      await discardSyncQueueEntriesFromOtherSessions()
    } catch (error) {
      console.error('Error discarding offline changes from a previous session:', error)
    }

    return data
  }

  const logout = async () => {
    authSeqRef.current += 1
    let response

    // Best-effort push unsubscribe while session cookie is still active
    await bestEffortUnsubscribePush()

    try {
      response = await fetch(`${API_BASE_URL}/api/auth/logout`, {
        method: 'POST',
        credentials: 'include',
      })
    } catch (error) {
      // The server may never have heard the request, so the cookie can still be
      // valid: keep the session and everything on disk, and let the caller say
      // so. Purging here is what used to leave the user looking logged out over
      // a live session, which the next validateSession() then re-authenticated,
      // rewriting user_data over the purge.
      console.error('Logout error:', error)
      throw new Error(
        'Logout failed: the server could not be reached, so your session is still active and nothing was erased. Please try again.'
      )
    }

    // 401 is the server stating there is no session left to destroy, so the local
    // purge can proceed. Every other status leaves the cookie valid, and
    // presenting a logged-out state over it is the failure this prevents.
    if (!response.ok && response.status !== 401) {
      throw new Error(
        `Logout failed (${response.status}): the server did not end your session, so nothing was erased. Please try again.`
      )
    }

    authSeqRef.current += 1
    setUser(null)
    // Erase sensitive user and offline data
    localStorage.removeItem('user_data')
    localStorage.removeItem('authToken')
    localStorage.removeItem('contentCalendarData')
    localStorage.removeItem('ideasNotesData')
    localStorage.removeItem(LAST_SESSION_IDENTITY_KEY)
    for (const key of FORMULA_COGS_KEYS) {
      localStorage.removeItem(key)
    }
    try {
      sessionStorage.clear()
    } catch (e) {
      console.error('SessionStorage clear error:', e)
    }

    // Clear Cache Storage so customer and financial data are never retained.
    // Every cache the service worker owns is enumerated by name in
    // cachePurge.js - the workbox precache that lets the PWA boot offline is
    // preserved by not being one of them.
    await purgeAppCaches()

    // Clear offline IndexedDB data. The pending sync queue goes with it: its
    // entries are whole request bodies, and the session that would replay them
    // is the one this logout just ended. A queue that outlived the session
    // would replay this user's writes against the next user's.
    try {
      await clearOfflineStorage()
    } catch (err) {
      console.error('Error clearing offline storage:', err)
    }
  }

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, validateSession }}>
      {children}
    </AuthContext.Provider>
  )
}
