import test from 'node:test'
import assert from 'node:assert/strict'
import { STORAGE_KEY, createInitialState } from '../src/features/formulaCogs/formulaDefaults.js'
import { createLocalRepository } from '../src/features/formulaCogs/localRepository.js'
import { getFormulaRepository } from '../src/features/formulaCogs/formulaRepository.js'
import { toDbRows } from '../src/features/formulaCogs/formulaMapper.js'
import {
  DEFAULT_DEBOUNCE_MS,
  createRemoteRepository,
} from '../src/features/formulaCogs/remoteRepository.js'

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value))
    },
  }
}

function makeJsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('remoteRepository default debounceMs is 700ms and flag=off never uses network', async () => {
  assert.equal(DEFAULT_DEBOUNCE_MS, 700)
  let fetchCalled = false
  const localRepo = createLocalRepository(createMemoryStorage())
  const repo = getFormulaRepository({
    flag: 'off',
    isLoggedIn: true,
    localRepo,
    createRemote: () =>
      createRemoteRepository({
        fetchImpl: async () => {
          fetchCalled = true
          return makeJsonResponse(200, { has_data: false })
        },
        localRepo,
      }),
  })
  assert.equal(repo.mode, 'local')
  const state = repo.load()
  repo.save(state)
  assert.equal(fetchCalled, false)
})

test('remoteRepository.load() handles remote data, empty server without touching localStorage, and offline fallback', async () => {
  // 1. Server has saved data
  const serverState = createInitialState()
  serverState.products.body_splash.measuredFillWeight = 183
  const serverPayload = {
    has_data: true,
    updated_at: '2026-11-20T12:00:00.000000Z',
    ...toDbRows(serverState, { now: '2026-11-20T12:00:00.000Z' }),
  }

  const statuses1 = []
  const remote1 = createRemoteRepository({
    baseUrl: '',
    localRepo: createLocalRepository(createMemoryStorage()),
    fetchImpl: async (url, init) => {
      assert.equal(url, '/api/formula-cogs')
      assert.equal(init.method, 'GET')
      assert.equal(init.credentials, 'include')
      return makeJsonResponse(200, serverPayload)
    },
    onStatusChange: (s) => statuses1.push(s.status),
  })
  const res1 = await remote1.load()
  assert.equal(res1.source, 'remote')
  assert.equal(res1.hasServerData, true)
  assert.equal(res1.state.products.body_splash.measuredFillWeight, 183)
  assert.equal(statuses1.at(-1), 'saved')

  // 2. Empty server returns defaults AND preserves existing localStorage untouched
  const rawLocal = JSON.stringify({
    ...createInitialState(),
    products: {
      ...createInitialState().products,
      body_butter: { ...createInitialState().products.body_butter, sellingPrice: 444 },
    },
  })
  const storage2 = createMemoryStorage({ [STORAGE_KEY]: rawLocal })
  const remote2 = createRemoteRepository({
    baseUrl: '',
    localRepo: createLocalRepository(storage2),
    fetchImpl: async () => makeJsonResponse(200, { has_data: false, updated_at: null }),
  })
  const res2 = await remote2.load()
  assert.equal(res2.source, 'defaults')
  assert.equal(res2.hasServerData, false)
  assert.deepStrictEqual(res2.state, createInitialState())
  assert.equal(storage2.getItem(STORAGE_KEY), rawLocal)

  // 3. Network failure falls back to local draft cache without throwing
  const statuses3 = []
  const remote3 = createRemoteRepository({
    baseUrl: '',
    localRepo: createLocalRepository(storage2),
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED')
    },
    onStatusChange: (s) => statuses3.push(s.status),
  })
  const res3 = await remote3.load()
  assert.equal(res3.source, 'offline')
  assert.equal(res3.hasServerData, false)
  assert.equal(res3.state.products.body_butter.sellingPrice, 444)
  assert.equal(statuses3.at(-1), 'offline')
})

test('remoteRepository.save() debounces rapid edits into a single PUT and handles 409 conflicts safely', async () => {
  const storage = createMemoryStorage()
  const localRepo = createLocalRepository(storage)
  const calls = []
  const statuses = []
  let serverVersion = 1

  const repo = createRemoteRepository({
    baseUrl: '',
    localRepo,
    debounceMs: 35,
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null })
      if (init.method === 'GET') {
        return makeJsonResponse(200, { has_data: false, updated_at: null })
      }
      if (serverVersion === 999) {
        return makeJsonResponse(409, {
          detail: { code: 'CONFLICT', message: 'Modified elsewhere' },
        })
      }
      serverVersion += 1
      return makeJsonResponse(200, {
        has_data: true,
        updated_at: `2026-11-20T12:00:0${serverVersion}.000000Z`,
        ...init.body ? JSON.parse(init.body) : {},
      })
    },
    onStatusChange: (s) => statuses.push(s),
  })

  await repo.load()

  // Rapid edits coalesce into 1 PUT with the latest value
  const edit1 = createInitialState()
  edit1.products.body_butter.sellingPrice = 111
  const edit2 = createInitialState()
  edit2.products.body_butter.sellingPrice = 222

  repo.save(edit1)
  repo.save(edit2)
  assert.equal(statuses.at(-1).status, 'saving')
  assert.equal(calls.filter((c) => c.method === 'PUT').length, 0)

  await wait(70)
  const puts = calls.filter((c) => c.method === 'PUT')
  assert.equal(puts.length, 1)
  assert.equal(puts[0].body.expected_updated_at, null)
  assert.equal(puts[0].body.products.find((p) => p.id === 'body_butter').selling_price, 222)
  assert.equal(statuses.at(-1).status, 'saved')

  // Simulate another session modifying server -> next edit gets 409 conflict
  serverVersion = 999
  const edit3 = createInitialState()
  edit3.products.body_butter.sellingPrice = 333
  repo.save(edit3)
  await wait(70)

  assert.equal(statuses.at(-1).status, 'conflict')
  assert.match(statuses.at(-1).notice, /Modified elsewhere/)
  const putCountAtConflict = calls.filter((c) => c.method === 'PUT').length

  // Further normal saves must NOT silently overwrite while conflicted
  const edit4 = createInitialState()
  edit4.products.body_butter.sellingPrice = 444
  repo.save(edit4)
  await wait(70)
  assert.equal(calls.filter((c) => c.method === 'PUT').length, putCountAtConflict)
  assert.equal(statuses.at(-1).status, 'conflict')

  // Confirmed force reset overwrites even after conflict
  serverVersion = 3
  repo.save(createInitialState(), { immediate: true, force: true })
  await wait(20)
  const lastPut = calls.filter((c) => c.method === 'PUT').at(-1)
  assert.equal(lastPut.body.force, true)
  assert.equal(statuses.at(-1).status, 'saved')

  repo.dispose()
})

test('remoteRepository caches locally when offline and retries once network returns', async () => {
  const storage = createMemoryStorage()
  const localRepo = createLocalRepository(storage)
  let networkOnline = false
  const statuses = []

  const repo = createRemoteRepository({
    baseUrl: '',
    localRepo,
    debounceMs: 20,
    retryBaseMs: 40,
    retryMaxMs: 80,
    fetchImpl: async (_url, init) => {
      if (!networkOnline) {
        throw new Error('Offline')
      }
      if (init.method === 'GET') {
        return makeJsonResponse(200, { has_data: false, updated_at: null })
      }
      return makeJsonResponse(200, {
        has_data: true,
        updated_at: '2026-11-20T12:05:00.000000Z',
        ...JSON.parse(init.body),
      })
    },
    onStatusChange: (s) => statuses.push(s.status),
  })

  await repo.load()
  assert.equal(statuses.at(-1), 'offline')

  const edited = createInitialState()
  edited.products.body_splash.measuredFillWeight = 185
  repo.save(edited)
  await wait(50)

  // Local draft cache holds the edit while status is offline
  assert.equal(statuses.at(-1), 'offline')
  assert.equal(localRepo.load().products.body_splash.measuredFillWeight, 185)

  // Network returns -> retryPending syncs immediately
  networkOnline = true
  repo.retryPending()
  await wait(30)
  assert.equal(statuses.at(-1), 'saved')
  assert.equal(repo.getSnapshotMeta().hasServerData, true)

  repo.dispose()
})

test('remoteRepository.importLocal() is one-time, idempotent, leaves localStorage untouched, and degrades cleanly offline', async () => {
  const localState = createInitialState()
  localState.products.body_butter.sellingPrice = 375
  const rawLocalPayload = JSON.stringify(localState)
  const storage = createMemoryStorage({ [STORAGE_KEY]: rawLocalPayload })
  const localRepo = createLocalRepository(storage)

  let serverSnapshot = null
  let simulateOffline = false
  const statuses = []

  const repo = createRemoteRepository({
    baseUrl: '',
    localRepo,
    fetchImpl: async (url, init) => {
      if (simulateOffline) {
        throw new Error('Network down')
      }
      if (url.endsWith('/import') && init.method === 'POST') {
        const body = JSON.parse(init.body)
        if (serverSnapshot) {
          return makeJsonResponse(200, {
            imported: false,
            already_populated: true,
            ...serverSnapshot,
          })
        }
        serverSnapshot = {
          has_data: true,
          updated_at: '2026-11-20T13:00:00.000000Z',
          ...body,
        }
        return makeJsonResponse(200, {
          imported: true,
          already_populated: false,
          ...serverSnapshot,
        })
      }
      return makeJsonResponse(200, serverSnapshot || { has_data: false, updated_at: null })
    },
    onStatusChange: (s) => statuses.push(s.status),
  })

  // Empty server + existing local payload -> eligible for import
  const initialLoad = await repo.load()
  assert.equal(initialLoad.hasServerData, false)
  assert.equal(localRepo.hasStoredPayload(), true)

  // Offline import failure does not throw and leaves localStorage untouched
  simulateOffline = true
  const failedImport = await repo.importLocal(localRepo.readStoredPayload())
  assert.equal(failedImport.offline, true)
  assert.equal(failedImport.imported, false)
  assert.equal(statuses.at(-1), 'offline')
  assert.equal(storage.getItem(STORAGE_KEY), rawLocalPayload)

  // First online import succeeds and leaves localStorage byte-for-byte identical
  simulateOffline = false
  const firstImport = await repo.importLocal(localRepo.readStoredPayload())
  assert.equal(firstImport.offline, false)
  assert.equal(firstImport.imported, true)
  assert.equal(firstImport.alreadyPopulated, false)
  assert.equal(firstImport.state.products.body_butter.sellingPrice, 375)
  assert.equal(statuses.at(-1), 'saved')
  assert.equal(storage.getItem(STORAGE_KEY), rawLocalPayload)

  // Second call is idempotent (alreadyPopulated=true, does not overwrite server data)
  const differentState = createInitialState()
  differentState.products.body_butter.sellingPrice = 999
  const secondImport = await repo.importLocal(differentState)
  assert.equal(secondImport.imported, false)
  assert.equal(secondImport.alreadyPopulated, true)
  assert.equal(secondImport.state.products.body_butter.sellingPrice, 375)
  assert.equal(storage.getItem(STORAGE_KEY), rawLocalPayload)

  // Subsequent load reports hasServerData=true
  const reloadAfter = await repo.load()
  assert.equal(reloadAfter.hasServerData, true)
  repo.dispose()
})
