import {
  STORAGE_KEY,
  DRAFT_STORAGE_KEY,
  DRAFT_META_KEY,
  DEFAULT_MATERIALS,
  createInitialState,
} from './formulaDefaults.js'
import { computeCostPerUnit, toPositiveDensity } from './cogsMath.js'

const defaultMatById = new Map(DEFAULT_MATERIALS.map((m) => [m.id, m]))

function resolveStorage(explicitStorage) {
  if (explicitStorage !== undefined) return explicitStorage
  try {
    return typeof globalThis !== 'undefined' && globalThis.localStorage
      ? globalThis.localStorage
      : null
  } catch {
    return null
  }
}

function removeKey(storage, key) {
  if (!storage) return
  try {
    if (typeof storage.removeItem === 'function') {
      storage.removeItem(key)
    } else if (typeof storage.setItem === 'function') {
      storage.setItem(key, '')
    }
  } catch {
    // Ignore storage removal errors
  }
}

export function hydratePersistedState(parsed) {
  const fallback = createInitialState()
  if (
    !parsed ||
    !Array.isArray(parsed.materials) ||
    !parsed.products?.body_butter ||
    !parsed.products?.body_splash
  ) {
    return null
  }

  const hydratedMaterials = parsed.materials
    .filter((m) => m && typeof m === 'object')
    .map((m) => {
      const def = defaultMatById.get(m.id)
      const density = toPositiveDensity(m.density ?? def?.density, 1.0)
      return {
        ...def,
        ...m,
        density,
        costPerUnit: computeCostPerUnit(m.packPrice, m.packQty),
      }
    })

  return {
    activeProductId: parsed.activeProductId === 'body_splash' ? 'body_splash' : 'body_butter',
    materials: hydratedMaterials,
    products: {
      body_butter: {
        ...fallback.products.body_butter,
        ...parsed.products.body_butter,
        sellUnit: parsed.products.body_butter.sellUnit || 'g',
        measuredFillWeight: parsed.products.body_butter.measuredFillWeight ?? null,
        rows: Array.isArray(parsed.products.body_butter.rows)
          ? parsed.products.body_butter.rows
          : fallback.products.body_butter.rows,
      },
      body_splash: {
        ...fallback.products.body_splash,
        ...parsed.products.body_splash,
        sellUnit: parsed.products.body_splash.sellUnit || 'ml',
        measuredFillWeight: parsed.products.body_splash.measuredFillWeight ?? null,
        rows: Array.isArray(parsed.products.body_splash.rows)
          ? parsed.products.body_splash.rows
          : fallback.products.body_splash.rows,
      },
    },
  }
}

export function createLocalRepository(explicitStorage) {
  function readFromKey(key) {
    const storage = resolveStorage(explicitStorage)
    if (!storage) return null
    try {
      const raw = storage.getItem(key)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      return hydratePersistedState(parsed)
    } catch {
      return null
    }
  }

  function writeToKey(key, value) {
    const storage = resolveStorage(explicitStorage)
    if (!storage) return
    try {
      storage.setItem(key, JSON.stringify(value))
    } catch {
      // Ignore storage quota errors cleanly
    }
  }

  function readStoredPayload() {
    return readFromKey(STORAGE_KEY)
  }

  function hasStoredPayload() {
    return readStoredPayload() !== null
  }

  function load() {
    return readStoredPayload() ?? createInitialState()
  }

  function save(state) {
    writeToKey(STORAGE_KEY, state)
  }

  function readDraft() {
    return readFromKey(DRAFT_STORAGE_KEY)
  }

  function saveDraft(state) {
    writeToKey(DRAFT_STORAGE_KEY, state)
  }

  function clearDraft() {
    removeKey(resolveStorage(explicitStorage), DRAFT_STORAGE_KEY)
  }

  function readDraftMeta() {
    const storage = resolveStorage(explicitStorage)
    if (!storage) return null
    try {
      const raw = storage.getItem(DRAFT_META_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
      return null
    }
  }

  function saveDraftMeta(meta) {
    writeToKey(DRAFT_META_KEY, meta)
  }

  function clearDraftMeta() {
    removeKey(resolveStorage(explicitStorage), DRAFT_META_KEY)
  }

  return {
    mode: 'local',
    load,
    save,
    readStoredPayload,
    hasStoredPayload,
    readDraft,
    saveDraft,
    clearDraft,
    readDraftMeta,
    saveDraftMeta,
    clearDraftMeta,
  }
}

export const localRepository = createLocalRepository()
