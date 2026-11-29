import { API_BASE_URL } from '../../config/apiBaseUrl.js'
import { createInitialState } from './formulaDefaults.js'
import { toDbRows, toState } from './formulaMapper.js'
import { localRepository } from './localRepository.js'

export const DEFAULT_DEBOUNCE_MS = 700
const MAX_RETRY_ATTEMPTS = 8
const MAX_KEEPALIVE_BYTES = 60 * 1024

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
  const resolvedBase = String(baseUrl !== undefined ? baseUrl : API_BASE_URL).replace(/\/+$/, '')

  let serverUpdatedAt = null
  let lastDbSnapshot = null
  let hasServerData = false
  let conflict = false
  let loadedOffline = false
  let preserveLegacyStorage = false
  let pendingState = null
  let pendingForce = false
  let debounceTimer = null
  let retryTimer = null
  let retryAttempts = 0
  let inFlight = false
  let inFlightPromise = null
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

  const persistLocalDraft = (state) => {
    if (preserveLegacyStorage) {
      localRepo.saveDraft?.(state)
    } else {
      localRepo.save(state)
      localRepo.saveDraft?.(state)
    }
    localRepo.saveDraftMeta?.({
      dirty: true,
      baseUpdatedAt: serverUpdatedAt,
      savedAt: Date.now(),
    })
  }

  const clearDirtyDraft = () => {
    localRepo.clearDraftMeta?.()
    localRepo.clearDraft?.()
  }

  const readBestOfflineFallback = () => localRepo.readDraft?.() ?? localRepo.load()

  const scheduleRetry = () => {
    if (disposed || conflict || retryTimer !== null || !pendingState) return
    if (retryAttempts >= MAX_RETRY_ATTEMPTS) return
    const delay = Math.min(retryBaseMs * 2 ** retryAttempts, retryMaxMs)
    retryAttempts += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!disposed && pendingState && !conflict) {
        void flushSave()
      }
    }, delay)
  }

  async function load({ unitsInBatchByProduct = {}, discardDraft = false } = {}) {
    clearTimers()
    pendingState = null
    pendingForce = false
    needsResave = false
    retryAttempts = 0

    if (discardDraft) {
      clearDirtyDraft()
    }

    try {
      const res = await fetchImpl(`${resolvedBase}/api/formula-cogs`, {
        method: 'GET',
        credentials: 'include',
      })

      if (res.status === 401) {
        loadedOffline = true
        notifyUnauthorized()
        emit('offline', null)
        return {
          state: readBestOfflineFallback(),
          hasServerData: false,
          source: 'offline',
          updatedAt: null,
        }
      }

      if (!res.ok) {
        loadedOffline = true
        emit('offline', null)
        return {
          state: readBestOfflineFallback(),
          hasServerData: false,
          source: 'offline',
          updatedAt: null,
        }
      }

      const data = await res.json()
      loadedOffline = false

      const draftMeta = discardDraft ? null : localRepo.readDraftMeta?.()
      const draftState = draftMeta?.dirty ? localRepo.readDraft?.() : null

      if (data?.has_data) {
        serverUpdatedAt = data.updated_at ?? null
        lastDbSnapshot = data
        hasServerData = true
        conflict = false

        if (draftMeta?.dirty && draftState) {
          if (draftMeta.baseUpdatedAt === serverUpdatedAt) {
            pendingState = draftState
            pendingForce = false
            emit('saving', null)
            void flushSave()
            return {
              state: draftState,
              hasServerData: true,
              source: 'draft',
              updatedAt: serverUpdatedAt,
            }
          }

          conflict = true
          emit(
            'conflict',
            'Unsynced local changes conflict with newer server data. Reload to sync.',
          )
          return {
            state: draftState,
            hasServerData: true,
            source: 'conflict',
            updatedAt: serverUpdatedAt,
          }
        }

        clearDirtyDraft()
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

      if (localRepo.hasStoredPayload?.()) {
        preserveLegacyStorage = true
      }

      if (draftMeta?.dirty && draftState && draftMeta.baseUpdatedAt === null) {
        pendingState = draftState
        pendingForce = false
        emit('saving', null)
        void flushSave()
        return {
          state: draftState,
          hasServerData: false,
          source: 'draft',
          updatedAt: null,
        }
      }

      clearDirtyDraft()
      emit('saved', null)
      return {
        state: createInitialState(),
        hasServerData: false,
        source: 'defaults',
        updatedAt: null,
      }
    } catch {
      loadedOffline = true
      emit('offline', null)
      return {
        state: readBestOfflineFallback(),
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

    const run = (async () => {
      try {
        const dbRows = toDbRows(stateToSend, {
          previousRows: lastDbSnapshot,
          latestPricesOnly: true,
        })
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

        const isLatestState = pendingState === stateToSend

        if (res.status === 409) {
          const errBody = await readJsonSafe(res)
          const detail = errBody?.detail
          if (detail?.code === 'MATERIAL_IN_USE') {
            if (isLatestState) {
              needsResave = false
              clearTimers()
            }
            emit('offline', detail.message || 'Cannot delete material that is used in a formula.')
            return
          }
          conflict = true
          if (isLatestState) {
            pendingForce = false
            needsResave = false
            clearTimers()
          } else if (!pendingForce) {
            needsResave = false
            clearTimers()
          }
          emit(
            'conflict',
            detail?.message || 'Formula data was modified in another session. Reload to sync.',
          )
          return
        }

        if (res.status === 422) {
          if (isLatestState) {
            needsResave = false
            clearTimers()
          }
          emit('offline', 'Invalid formula input — fix values to sync')
          return
        }

        if (res.status === 401 || res.status === 403) {
          if (res.status === 401) {
            notifyUnauthorized()
          }
          emit('offline', res.status === 403 ? 'Access denied — unable to sync formula data' : null)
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
        loadedOffline = false
        conflict = false
        retryAttempts = 0

        if (pendingState === stateToSend && !needsResave) {
          pendingState = null
          pendingForce = false
          clearDirtyDraft()
          emit('saved', null)
        }
      } catch {
        if (!disposed) {
          emit('offline', null)
          scheduleRetry()
        }
      } finally {
        inFlight = false
        inFlightPromise = null
        if (!disposed && needsResave && pendingState && (!conflict || pendingForce)) {
          needsResave = false
          void flushSave()
        }
      }
    })()

    inFlightPromise = run
    return run
  }

  function save(state, { immediate = false, force = false } = {}) {
    persistLocalDraft(state)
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

  function retryPending({ unitsInBatchByProduct = {} } = {}) {
    if (disposed || inFlight) return null
    if (!pendingState) {
      if (loadedOffline) {
        return load({ unitsInBatchByProduct })
      }
      return null
    }
    if (conflict && !pendingForce) return null
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    return flushSave()
  }

  function flushOnUnload() {
    if (!pendingState || (conflict && !pendingForce)) {
      return false
    }

    persistLocalDraft(pendingState)
    clearTimers()

    try {
      const dbRows = toDbRows(pendingState, {
        previousRows: lastDbSnapshot,
        latestPricesOnly: true,
      })
      const body = JSON.stringify({
        expected_updated_at: serverUpdatedAt,
        force: pendingForce,
        ...dbRows,
      })
      if (body.length <= MAX_KEEPALIVE_BYTES) {
        void Promise.resolve(
          fetchImpl(`${resolvedBase}/api/formula-cogs`, {
            method: 'PUT',
            credentials: 'include',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body,
          }),
        ).catch(() => {})
        return true
      }
    } catch {
      // Dirty draft marker remains saved in localStorage for reload reconciliation
    }
    return false
  }

  async function importLocal(localState, { unitsInBatchByProduct = {} } = {}) {
    clearTimers()
    pendingState = null
    pendingForce = false
    needsResave = false

    if (inFlightPromise) {
      try {
        await inFlightPromise
      } catch {
        // Ignore error from superseded save before importing
      }
    }

    if (disposed) {
      return { imported: false, alreadyPopulated: false, offline: false, state: null }
    }

    try {
      emit('saving', null)
      const dbRows = toDbRows(localState, { latestPricesOnly: true })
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
      loadedOffline = false
      conflict = false
      pendingState = null
      pendingForce = false
      needsResave = false
      retryAttempts = 0
      clearTimers()
      clearDirtyDraft()
      emit('saved', null)

      return {
        imported: Boolean(data.imported),
        alreadyPopulated: Boolean(data.already_populated),
        offline: false,
        state: toState(data, { unitsInBatchByProduct }),
      }
    } catch {
      emit('offline', null)
      return { imported: false, alreadyPopulated: false, offline: true, state: null }
    }
  }

  function dispose({ flush = false } = {}) {
    if (flush && !disposed && pendingState && (!conflict || pendingForce)) {
      flushOnUnload()
    }
    disposed = true
    clearTimers()
  }

  return {
    mode: 'remote',
    debounceMs,
    load,
    save,
    flushSave,
    flushOnUnload,
    retryPending,
    importLocal,
    dispose,
    getSnapshotMeta: () => ({ serverUpdatedAt, hasServerData, conflict, loadedOffline }),
  }
}
