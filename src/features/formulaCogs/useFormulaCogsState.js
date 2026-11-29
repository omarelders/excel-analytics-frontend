import { useState, useEffect, useCallback, useRef } from 'react'
import { useAuth } from '../../context/AuthContext'
import { API_BASE_URL } from '../../config/apiBaseUrl'
import { createInitialState } from './formulaDefaults'
import { computeCostPerUnit, toNonNegNum, toPositiveDensity } from './cogsMath'
import { isFormulaBackendEnabled } from './formulaRepository'
import { localRepository } from './localRepository'
import { createRemoteRepository } from './remoteRepository'
import { serializePersistedInputs } from './formulaMapper'

const MAX_SLUG_LEN = 80

function makeSlugId(name, existingIds) {
  const base =
    (
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'material'
    ).slice(0, MAX_SLUG_LEN)
  let candidate = base
  let suffix = 2
  while (existingIds.has(candidate)) {
    const tag = `_${suffix}`
    candidate = `${base.slice(0, MAX_SLUG_LEN - tag.length)}${tag}`
    suffix += 1
  }
  return candidate
}

function hasIncompleteEdits(state) {
  for (const mat of state?.materials || []) {
    if (!String(mat?.name ?? '').trim()) {
      return true
    }
    if (mat.packQty === '' || mat.packPrice === '' || mat.density === '') {
      return true
    }
  }

  for (const prod of Object.values(state?.products || {})) {
    if (
      prod.pieceWeight === '' ||
      prod.packagingCost === '' ||
      prod.stickersCost === '' ||
      prod.sellingPrice === ''
    ) {
      return true
    }
    for (const row of prod.rows || []) {
      if (row.pct === '') {
        return true
      }
    }
  }

  return false
}

export function useFormulaCogsState() {
  const { user } = useAuth()
  const isRemoteMode = isFormulaBackendEnabled() && Boolean(user)

  const [state, setState] = useState(() =>
    isRemoteMode ? createInitialState() : localRepository.load(),
  )
  const [isLoading, setIsLoading] = useState(isRemoteMode)
  const [syncStatus, setSyncStatus] = useState(null)
  const [syncNotice, setSyncNotice] = useState(null)
  const [canImportLocal, setCanImportLocal] = useState(false)

  const remoteRepoRef = useRef(null)
  const hydratedRef = useRef(false)
  const importingRef = useRef(false)
  const lastSyncedFingerprintRef = useRef(null)
  const activeProductIdRef = useRef('body_butter')
  const unitsInBatchRef = useRef({})
  const knownMaterialIdsRef = useRef(new Set(state.materials.map((m) => m.id)))

  useEffect(() => {
    if (!isRemoteMode) {
      hydratedRef.current = false
      remoteRepoRef.current = null
      setIsLoading(false)
      return undefined
    }

    let cancelled = false
    hydratedRef.current = false
    setIsLoading(true)
    const repo = createRemoteRepository({
      baseUrl: API_BASE_URL,
      onStatusChange: ({ status, notice, hasServerData }) => {
        if (cancelled) return
        setSyncStatus(status)
        setSyncNotice(notice ?? null)
        if (status === 'saved' && hasServerData) {
          setCanImportLocal(false)
        }
      },
    })
    remoteRepoRef.current = repo

    repo
      .load({ unitsInBatchByProduct: unitsInBatchRef.current })
      .then((result) => {
        if (cancelled) return
        const merged = {
          ...result.state,
          activeProductId:
            activeProductIdRef.current === 'body_splash' ? 'body_splash' : 'body_butter',
        }
        lastSyncedFingerprintRef.current = serializePersistedInputs(merged)
        hydratedRef.current = true
        setState(merged)
        setCanImportLocal(
          !result.hasServerData &&
            result.source !== 'offline' &&
            localRepository.hasStoredPayload(),
        )
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false)
        }
      })

    const handleOnline = () => {
      Promise.resolve(repo.retryPending({ unitsInBatchByProduct: unitsInBatchRef.current })).then(
        (reloaded) => {
          if (cancelled || !reloaded?.state) return
          const merged = {
            ...reloaded.state,
            activeProductId:
              activeProductIdRef.current === 'body_splash' ? 'body_splash' : 'body_butter',
          }
          lastSyncedFingerprintRef.current = serializePersistedInputs(merged)
          hydratedRef.current = true
          setState(merged)
          setCanImportLocal(
            !reloaded.hasServerData &&
              reloaded.source !== 'offline' &&
              localRepository.hasStoredPayload(),
          )
        },
      )
    }

    const handlePageHide = () => {
      repo.flushOnUnload?.()
    }

    window.addEventListener('online', handleOnline)
    window.addEventListener('pagehide', handlePageHide)

    return () => {
      cancelled = true
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('pagehide', handlePageHide)
      repo.dispose({ flush: true })
      if (remoteRepoRef.current === repo) {
        remoteRepoRef.current = null
      }
    }
  }, [isRemoteMode])

  useEffect(() => {
    knownMaterialIdsRef.current = new Set(state.materials.map((m) => m.id))
    activeProductIdRef.current = state.activeProductId
    unitsInBatchRef.current = {
      body_butter: state.products.body_butter?.unitsInBatch ?? 1,
      body_splash: state.products.body_splash?.unitsInBatch ?? 1,
    }

    if (!isRemoteMode) {
      localRepository.save(state)
      return
    }

    if (!hydratedRef.current || !remoteRepoRef.current) return
    if (hasIncompleteEdits(state)) return
    const fingerprint = serializePersistedInputs(state)
    if (fingerprint === lastSyncedFingerprintRef.current) return
    lastSyncedFingerprintRef.current = fingerprint
    remoteRepoRef.current.save(state)
  }, [state, isRemoteMode])

  const setActiveProductId = useCallback((productId) => {
    setState((prev) => ({
      ...prev,
      activeProductId: productId === 'body_splash' ? 'body_splash' : 'body_butter',
    }))
  }, [])

  const updateProductField = useCallback((productId, field, value) => {
    setState((prev) => {
      const product = prev.products[productId]
      if (!product) return prev
      return {
        ...prev,
        products: {
          ...prev.products,
          [productId]: {
            ...product,
            [field]: value,
          },
        },
      }
    })
  }, [])

  const updateFormulaRow = useCallback((productId, rowId, patch) => {
    setState((prev) => {
      const product = prev.products[productId]
      if (!product) return prev
      return {
        ...prev,
        products: {
          ...prev.products,
          [productId]: {
            ...product,
            rows: product.rows.map((row) => (row.rowId === rowId ? { ...row, ...patch } : row)),
          },
        },
      }
    })
  }, [])

  const addFormulaRow = useCallback((productId, materialId, phase = 'Active') => {
    if (!materialId) return
    setState((prev) => {
      const product = prev.products[productId]
      if (!product) return prev
      const rowId = `row-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      const newRow = {
        rowId,
        materialId,
        phase,
        pct: 0,
        isTrace: false,
      }
      return {
        ...prev,
        products: {
          ...prev.products,
          [productId]: {
            ...product,
            rows: [...product.rows, newRow],
          },
        },
      }
    })
  }, [])

  const removeFormulaRow = useCallback((productId, rowId) => {
    setState((prev) => {
      const product = prev.products[productId]
      if (!product) return prev
      return {
        ...prev,
        products: {
          ...prev.products,
          [productId]: {
            ...product,
            rows: product.rows.filter((row) => row.rowId !== rowId),
          },
        },
      }
    })
  }, [])

  const updateMaterial = useCallback((materialId, patch) => {
    setState((prev) => ({
      ...prev,
      materials: prev.materials.map((mat) => {
        if (mat.id !== materialId) return mat
        const next = { ...mat, ...patch }
        const packPrice = next.packPrice === '' ? 0 : toNonNegNum(next.packPrice)
        const packQty = next.packQty === '' ? 0 : toNonNegNum(next.packQty)
        return {
          ...next,
          costPerUnit: computeCostPerUnit(packPrice, packQty),
        }
      }),
    }))
  }, [])

  const addMaterial = useCallback(({ name, packQty, unit, density, packPrice }) => {
    const trimmedName = String(name || '').trim()
    if (!trimmedName) return null
    const cleanQty = toNonNegNum(packQty) || 100
    const cleanPrice = toNonNegNum(packPrice)
    const cleanUnit = unit === 'ml' ? 'ml' : 'g'
    const cleanDensity = toPositiveDensity(density, 1.0)
    const createdId = makeSlugId(trimmedName, knownMaterialIdsRef.current)
    knownMaterialIdsRef.current.add(createdId)

    setState((prev) => {
      const prevIds = new Set(prev.materials.map((m) => m.id))
      const finalId = prevIds.has(createdId) ? makeSlugId(trimmedName, prevIds) : createdId
      knownMaterialIdsRef.current.add(finalId)
      const created = {
        id: finalId,
        name: trimmedName,
        packQty: cleanQty,
        unit: cleanUnit,
        density: cleanDensity,
        packPrice: cleanPrice,
        costPerUnit: computeCostPerUnit(cleanPrice, cleanQty),
      }
      return {
        ...prev,
        materials: [...prev.materials, created],
      }
    })
    return createdId
  }, [])

  const removeMaterial = useCallback((materialId) => {
    setState((prev) => {
      const isUsed = Object.values(prev.products).some((p) =>
        p.rows.some((r) => r.materialId === materialId),
      )
      if (isUsed) return prev
      return {
        ...prev,
        materials: prev.materials.filter((m) => m.id !== materialId),
      }
    })
  }, [])

  const reloadFromServer = useCallback(async () => {
    const repo = remoteRepoRef.current
    if (!repo) return
    const result = await repo.load({
      unitsInBatchByProduct: unitsInBatchRef.current,
      discardDraft: true,
    })
    const merged = {
      ...result.state,
      activeProductId:
        activeProductIdRef.current === 'body_splash' ? 'body_splash' : 'body_butter',
    }
    lastSyncedFingerprintRef.current = serializePersistedInputs(merged)
    hydratedRef.current = true
    setState(merged)
    setCanImportLocal(
      !result.hasServerData &&
        result.source !== 'offline' &&
        localRepository.hasStoredPayload(),
    )
  }, [])

  const importFromBrowser = useCallback(async () => {
    const repo = remoteRepoRef.current
    if (!repo || importingRef.current) return
    const localPayload = localRepository.readStoredPayload()
    if (!localPayload) {
      setCanImportLocal(false)
      return
    }
    importingRef.current = true
    try {
      const result = await repo.importLocal(localPayload, {
        unitsInBatchByProduct: unitsInBatchRef.current,
      })
      if (result.offline || !result.state) return
      const merged = {
        ...result.state,
        activeProductId:
          activeProductIdRef.current === 'body_splash' ? 'body_splash' : 'body_butter',
      }
      lastSyncedFingerprintRef.current = serializePersistedInputs(merged)
      hydratedRef.current = true
      setState(merged)
      setCanImportLocal(false)
    } finally {
      importingRef.current = false
    }
  }, [])

  const resetToDefaults = useCallback(() => {
    const freshBase = createInitialState()
    if (isRemoteMode && remoteRepoRef.current) {
      const fresh = {
        ...freshBase,
        activeProductId:
          activeProductIdRef.current === 'body_splash' ? 'body_splash' : 'body_butter',
      }
      lastSyncedFingerprintRef.current = serializePersistedInputs(fresh)
      setState(fresh)
      remoteRepoRef.current.save(fresh, { immediate: true, force: true })
      return
    }
    setState((prev) => ({
      ...freshBase,
      activeProductId: prev.activeProductId,
    }))
  }, [isRemoteMode])

  return {
    state,
    isLoading,
    isRemoteMode,
    syncStatus: isRemoteMode ? syncStatus : null,
    syncNotice: isRemoteMode ? syncNotice : null,
    canImportLocal: isRemoteMode && canImportLocal,
    reloadFromServer: isRemoteMode ? reloadFromServer : null,
    importFromBrowser: isRemoteMode ? importFromBrowser : null,
    setActiveProductId,
    updateProductField,
    updateFormulaRow,
    addFormulaRow,
    removeFormulaRow,
    updateMaterial,
    addMaterial,
    removeMaterial,
    resetToDefaults,
  }
}
