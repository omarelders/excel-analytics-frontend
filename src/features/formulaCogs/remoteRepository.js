import { createInitialState } from './formulaDefaults.js'
import { toDbRows, toState } from './formulaMapper.js'
import { localRepository } from './localRepository.js'

export const DEFAULT_DEBOUNCE_MS = 700

const SAME_ORIGIN_API_HOSTS = new Set(['roadtoonemillion.me', 'www.roadtoonemillion.me'])

function resolveDefaultApiBaseUrl() {
  const env = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {}
  const forceExternal = env.VITE_FORCE_EXTERNAL_API === 'true'
  const envBase = String(env.VITE_API_URL || '').trim()
  if (!forceExternal && typeof window !== 'undefined' && window.location) {
    const host = window.location.hostname || ''
    if (SAME_ORIGIN_API_HOSTS.has(host) || host.endsWith('.vercel.app')) {
      return ''
    }
  }
  return envBase
}

function notifyUnauthorized() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event('auth-unauthorized'))
  }
}

async function readJsonSafe(response) {
  try {
    return await response.json()
  } catch {
    return null
  }
}

export function createRemoteRepository({
  fetchImpl = globalThis.fetch,
  baseUrl,
  localRepo = localRepository,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  retryBaseMs = 3000,
  retryMaxMs = 30000,
  onStatusChange = () => {},
} = {}) {
  const resolvedBase = String(baseUrl !== undefined ? baseUrl : resolveDefaultApiBaseUrl()).replace(
    /\/+$/,
    '',
  )

  let serverUpdatedAt = null
  let lastDbSnapshot = null
  let hasServerData = false
  let conflict = false
  let pendingState = null
  let pendingForce = false
  let debounceTimer = null
  let retryTimer = null
  let retryAttempts = 0
  let inFlight = false
  let needsResave = false
  let disposed = false

  const emit = (status, notice = null) => {
    if (!disposed) {
      onStatusChange({ status, notice, hasServerData })
    }
  }

  const clearTimers = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const scheduleRetry = () => {
    if (disposed || conflict || retryTimer !== null || !pendingState) return
    const delay = Math.min(retryBaseMs * 2 ** retryAttempts, retryMaxMs)
    retryAttempts += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!disposed && pendingState && !conflict) {
        void flushSave()
      }
    }, delay)
  }

  async function load({ unitsInBatchByProduct = {} } = {}) {
    clearTimers()
    pendingState = null
    pendingForce = false
    needsResave = false
    retryAttempts = 0

    try {
      const res = await fetchImpl(`${resolvedBase}/api/formula-cogs`, {
        method: 'GET',
        credentials: 'include',
      })

      if (res.status === 401) {
        notifyUnauthorized()
        emit('offline', null)
        return {
          state: localRepo.load(),
          hasServerData: false,
          source: 'offline',
          updatedAt: null,
        }
      }

      if (!res.ok) {
        emit('offline', null)
        return {
          state: localRepo.load(),
          hasServerData: false,
          source: 'offline',
          updatedAt: null,
        }
      }

      const data = await res.json()
      if (data?.has_data) {
        serverUpdatedAt = data.updated_at ?? null
        lastDbSnapshot = data
        hasServerData = true
        conflict = false
        emit('saved', null)
        return {
          state: toState(data, { unitsInBatchByProduct }),
          hasServerData: true,
          source: 'remote',
          updatedAt: serverUpdatedAt,
        }
      }

      serverUpdatedAt = null
      lastDbSnapshot = null
      hasServerData = false
      conflict = false
      emit('saved', null)
      return {
        state: createInitialState(),
        hasServerData: false,
        source: 'defaults',
        updatedAt: null,
      }
    } catch {
      emit('offline', null)
      return {
        state: localRepo.load(),
        hasServerData: false,
        source: 'offline',
        updatedAt: null,
      }
    }
  }

  async function flushSave() {
    if (disposed || !pendingState) return
    if (conflict && !pendingForce) return
    if (inFlight) {
      needsResave = true
      return
    }

    inFlight = true
    const stateToSend = pendingState
    const forceToSend = pendingForce
    needsResave = false

    try {
      const dbRows = toDbRows(stateToSend, { previousRows: lastDbSnapshot })
      const res = await fetchImpl(`${resolvedBase}/api/formula-cogs`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expected_updated_at: serverUpdatedAt,
          force: forceToSend,
          ...dbRows,
        }),
      })

      if (disposed) return

      if (res.status === 409) {
        const errBody = await readJsonSafe(res)
        const detail = errBody?.detail
        if (detail?.code === 'MATERIAL_IN_USE') {
          needsResave = false
          clearTimers()
          emit('offline', detail.message || 'Cannot delete material that is used in a formula.')
          return
        }
        conflict = true
        pendingForce = false
        needsResave = false
        clearTimers()
        emit(
          'conflict',
          detail?.message || 'Formula data was modified in another session. Reload to sync.',
        )
        return
      }

      if (res.status === 422) {
        needsResave = false
        clearTimers()
        emit('offline', 'Invalid formula input — fix values to sync')
        return
      }

      if (res.status === 401) {
        notifyUnauthorized()
        emit('offline', null)
        scheduleRetry()
        return
      }

      if (!res.ok) {
        emit('offline', null)
        scheduleRetry()
        return
      }

      const data = await res.json()
      serverUpdatedAt = data.updated_at ?? null
      lastDbSnapshot = data
      hasServerData = true
      conflict = false
      retryAttempts = 0

      if (pendingState === stateToSend && !needsResave) {
        pendingState = null
        pendingForce = false
        emit('saved', null)
      }
    } catch {
      if (!disposed) {
        emit('offline', null)
        scheduleRetry()
      }
    } finally {
      inFlight = false
      if (!disposed && needsResave && pendingState && (!conflict || pendingForce)) {
        needsResave = false
        void flushSave()
      }
    }
  }

  function save(state, { immediate = false, force = false } = {}) {
    // Always maintain localStorage as an immediate draft cache
    localRepo.save(state)
    if (disposed) return

    if (conflict && !force) {
      emit('conflict', 'Formula data was modified in another session. Reload to sync.')
      return
    }

    clearTimers()
    pendingState = state
    pendingForce = Boolean(force)
    emit('saving', null)

    if (immediate) {
      if (inFlight) {
        needsResave = true
      } else {
        void flushSave()
      }
      return
    }

    debounceTimer = setTimeout(() => {
      debounceTimer = null
      void flushSave()
    }, debounceMs)
  }

  function retryPending() {
    if (disposed || !pendingState || inFlight) return
    if (conflict && !pendingForce) return
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    void flushSave()
  }

  async function importLocal(localState) {
    try {
      emit('saving', null)
      const dbRows = toDbRows(localState)
      const res = await fetchImpl(`${resolvedBase}/api/formula-cogs/import`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expected_updated_at: null,
          force: false,
          ...dbRows,
        }),
      })

      if (res.status === 401) {
        notifyUnauthorized()
        emit('offline', null)
        return { imported: false, alreadyPopulated: false, offline: true, state: null }
      }

      if (!res.ok) {
        emit('offline', null)
        return { imported: false, alreadyPopulated: false, offline: true, state: null }
      }

      const data = await res.json()
      serverUpdatedAt = data.updated_at ?? null
      lastDbSnapshot = data
      hasServerData = true
      conflict = false
      pendingState = null
      pendingForce = false
      needsResave = false
      retryAttempts = 0
      clearTimers()
      emit('saved', null)

      return {
        imported: Boolean(data.imported),
        alreadyPopulated: Boolean(data.already_populated),
        offline: false,
        state: toState(data),
      }
    } catch {
      emit('offline', null)
      return { imported: false, alreadyPopulated: false, offline: true, state: null }
    }
  }

  function dispose() {
    disposed = true
    clearTimers()
  }

  return {
    mode: 'remote',
    debounceMs,
    load,
    save,
    flushSave,
    retryPending,
    importLocal,
    dispose,
    getSnapshotMeta: () => ({ serverUpdatedAt, hasServerData, conflict }),
  }
}
