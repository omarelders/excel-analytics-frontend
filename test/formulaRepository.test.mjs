import test from 'node:test'
import assert from 'node:assert/strict'
import { STORAGE_KEY, createInitialState } from '../src/features/formulaCogs/formulaDefaults.js'
import { createLocalRepository } from '../src/features/formulaCogs/localRepository.js'
import {
  getFormulaBackendFlag,
  getFormulaRepository,
  isFormulaBackendEnabled,
} from '../src/features/formulaCogs/formulaRepository.js'

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value))
    },
    dump: () => Object.fromEntries(store.entries()),
  }
}

test('VITE_FORMULA_BACKEND defaults to off and only enables on exact "on"', () => {
  assert.equal(getFormulaBackendFlag({}), 'off')
  assert.equal(getFormulaBackendFlag({ VITE_FORMULA_BACKEND: 'off' }), 'off')
  assert.equal(getFormulaBackendFlag({ VITE_FORMULA_BACKEND: 'false' }), 'off')
  assert.equal(getFormulaBackendFlag({ VITE_FORMULA_BACKEND: 'true' }), 'off')
  assert.equal(getFormulaBackendFlag({ VITE_FORMULA_BACKEND: '' }), 'off')
  assert.equal(isFormulaBackendEnabled({}), false)

  assert.equal(getFormulaBackendFlag({ VITE_FORMULA_BACKEND: 'on' }), 'on')
  assert.equal(getFormulaBackendFlag({ VITE_FORMULA_BACKEND: ' ON ' }), 'on')
  assert.equal(isFormulaBackendEnabled({ VITE_FORMULA_BACKEND: 'on' }), true)
})

test('localRepository returns defaults when storage is empty or malformed', () => {
  const defaults = createInitialState()

  const emptyRepo = createLocalRepository(createMemoryStorage())
  assert.equal(emptyRepo.mode, 'local')
  assert.equal(emptyRepo.hasStoredPayload(), false)
  assert.equal(emptyRepo.readStoredPayload(), null)
  assert.deepStrictEqual(emptyRepo.load(), defaults)

  const corruptRepo = createLocalRepository(createMemoryStorage({ [STORAGE_KEY]: '{not-json' }))
  assert.equal(corruptRepo.hasStoredPayload(), false)
  assert.deepStrictEqual(corruptRepo.load(), defaults)

  const wrongShapeRepo = createLocalRepository(
    createMemoryStorage({ [STORAGE_KEY]: JSON.stringify({ materials: [], products: {} }) }),
  )
  assert.equal(wrongShapeRepo.hasStoredPayload(), false)
  assert.deepStrictEqual(wrongShapeRepo.load(), defaults)
})

test('localRepository hydrates legacy/partial payloads and saves under exact STORAGE_KEY', () => {
  const base = createInitialState()
  const partialPayload = {
    activeProductId: 'body_splash',
    materials: base.materials.map((m) =>
      m.id === 'water'
        ? { id: m.id, name: m.name, packQty: 5000, unit: 'ml', packPrice: 100, costPerUnit: 999 }
        : m,
    ),
    products: {
      body_butter: {
        ...base.products.body_butter,
        sellUnit: '',
        measuredFillWeight: undefined,
      },
      body_splash: {
        ...base.products.body_splash,
        pieceWeight: 250,
        measuredFillWeight: 222,
      },
    },
  }

  const storage = createMemoryStorage({ [STORAGE_KEY]: JSON.stringify(partialPayload) })
  const repo = createLocalRepository(storage)

  assert.equal(repo.hasStoredPayload(), true)
  const loaded = repo.load()
  assert.equal(loaded.activeProductId, 'body_splash')

  const water = loaded.materials.find((m) => m.id === 'water')
  assert.equal(water.density, 1.0)
  assert.equal(water.costPerUnit, 100 / 5000)

  assert.equal(loaded.products.body_butter.sellUnit, 'g')
  assert.equal(loaded.products.body_butter.measuredFillWeight, null)
  assert.equal(loaded.products.body_splash.pieceWeight, 250)
  assert.equal(loaded.products.body_splash.measuredFillWeight, 222)

  // readStoredPayload/load never rewrote storage
  assert.equal(storage.getItem(STORAGE_KEY), JSON.stringify(partialPayload))

  // save writes under exact STORAGE_KEY and swallows quota errors
  repo.save(loaded)
  assert.deepStrictEqual(JSON.parse(storage.getItem(STORAGE_KEY)), loaded)

  const quotaRepo = createLocalRepository({
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError')
    },
  })
  assert.doesNotThrow(() => quotaRepo.save(loaded))
})

test('getFormulaRepository selects localRepo unless flag is on AND user is logged in', () => {
  const localRepo = createLocalRepository(createMemoryStorage())
  const remoteStub = { mode: 'remote', load: async () => {}, save: () => {} }
  const createRemote = () => remoteStub

  assert.equal(getFormulaRepository({ flag: 'off', isLoggedIn: true, localRepo, createRemote }), localRepo)
  assert.equal(getFormulaRepository({ flag: 'on', isLoggedIn: false, localRepo, createRemote }), localRepo)
  assert.equal(getFormulaRepository({ flag: 'on', isLoggedIn: true, localRepo, createRemote: null }), localRepo)
  assert.equal(getFormulaRepository({ flag: 'on', isLoggedIn: true, localRepo, createRemote }), remoteStub)
  assert.equal(getFormulaRepository({ flag: 'on', isLoggedIn: true, localRepo }).mode, 'remote')
})
