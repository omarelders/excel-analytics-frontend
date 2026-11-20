import { STORAGE_KEY, DEFAULT_MATERIALS, createInitialState } from './formulaDefaults.js'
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

  const hydratedMaterials = parsed.materials.map((m) => {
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
      },
      body_splash: {
        ...fallback.products.body_splash,
        ...parsed.products.body_splash,
        sellUnit: parsed.products.body_splash.sellUnit || 'ml',
        measuredFillWeight: parsed.products.body_splash.measuredFillWeight ?? null,
      },
    },
  }
}

export function createLocalRepository(explicitStorage) {
  function readStoredPayload() {
    const storage = resolveStorage(explicitStorage)
    if (!storage) return null
    try {
      const raw = storage.getItem(STORAGE_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      return hydratePersistedState(parsed)
    } catch {
      return null
    }
  }

  function hasStoredPayload() {
    return readStoredPayload() !== null
  }

  function load() {
    return readStoredPayload() ?? createInitialState()
  }

  function save(state) {
    const storage = resolveStorage(explicitStorage)
    if (!storage) return
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(state))
    } catch {
      // Ignore storage quota errors cleanly
    }
  }

  return {
    mode: 'local',
    load,
    save,
    readStoredPayload,
    hasStoredPayload,
  }
}

export const localRepository = createLocalRepository()
