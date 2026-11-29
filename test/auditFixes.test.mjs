import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractApiErrorMessage } from '../src/utils/errorFormat.js'
import { formatApiError, parseUtcDate, sanitizeExcelCell } from '../src/utils/pageHelpers.js'
import {
  STORAGE_KEY,
  DRAFT_STORAGE_KEY,
  createInitialState,
} from '../src/features/formulaCogs/formulaDefaults.js'
import { toDbRows } from '../src/features/formulaCogs/formulaMapper.js'
import { createLocalRepository } from '../src/features/formulaCogs/localRepository.js'
import { createRemoteRepository } from '../src/features/formulaCogs/remoteRepository.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value))
    },
    removeItem: (key) => {
      store.delete(key)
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

test('[M-7] error formatters always return strings for FastAPI 422 arrays, 409 objects, and SlowAPI 429', () => {
  const fastapi422 = {
    response: {
      status: 422,
      data: {
        detail: [
          { loc: ['body', 'title'], msg: 'Field required', type: 'missing' },
          { loc: ['body', 'audio_duration'], msg: 'Input should be finite', type: 'finite_number' },
        ],
      },
    },
  }
  const msg422 = extractApiErrorMessage(fastapi422, 'Fallback')
  assert.equal(typeof msg422, 'string')
  assert.match(msg422, /Field required/)
  assert.equal(typeof formatApiError(fastapi422, 'Fallback'), 'string')

  const slowapi429 = { response: { status: 429, data: { error: 'Rate limit exceeded: 1 per 1 minute' } } }
  assert.match(extractApiErrorMessage(slowapi429, 'Fallback'), /Rate limit exceeded/)
  assert.match(formatApiError(slowapi429, 'Fallback'), /Rate limit exceeded/)

  const conflict409 = { response: { status: 409, data: { detail: { code: 'CONFLICT', message: 'Modified elsewhere' } } } }
  assert.equal(extractApiErrorMessage(conflict409, 'Fallback'), 'Modified elsewhere')
})

test('[M-2, H-14] parseUtcDate handles space-separated UTC timestamps and sanitizeExcelCell blocks formula injection', () => {
  const legacy = parseUtcDate('2026-02-04 14:30:00.123456')
  assert.ok(legacy instanceof Date && !Number.isNaN(legacy.getTime()))
  assert.equal(legacy.toISOString(), '2026-02-04T14:30:00.123Z')

  const iso = parseUtcDate('2026-02-04T14:30:00Z')
  assert.equal(iso.toISOString(), '2026-02-04T14:30:00.000Z')
  assert.equal(parseUtcDate('not-a-date'), null)

  assert.equal(sanitizeExcelCell('=CMD()'), "'=CMD()")
  assert.equal(sanitizeExcelCell('+1+1'), "'+1+1")
  assert.equal(sanitizeExcelCell('-100'), "'-100")
  assert.equal(sanitizeExcelCell('@SUM(A1)'), "'@SUM(A1)")
  assert.equal(sanitizeExcelCell('\t=1'), "'\t=1")
  assert.equal(sanitizeExcelCell('Normal Client'), 'Normal Client')
  assert.equal(sanitizeExcelCell(125.5), 125.5)
})

test('[H-8, M-5] toDbRows latestPricesOnly caps price payload and clamps pct/density', () => {
  const state = createInitialState()
  state.materials[0].density = 0.000001
  state.products.body_butter.rows[0].pct = 150

  // Simulate 50 historical price rows for material 0
  const history = Array.from({ length: 50 }, (_, i) => ({
    id: `${state.materials[0].id}:p${i + 1}`,
    material_id: state.materials[0].id,
    pack_qty: 1000,
    pack_price: 100 + i,
    effective_from: `2026-11-01T00:00:${String(i).padStart(2, '0')}Z`,
    note: null,
  }))

  const rows = toDbRows(state, { previousRows: { material_prices: history }, latestPricesOnly: true })
  const mat0Prices = rows.material_prices.filter((p) => p.material_id === state.materials[0].id)
  assert.equal(mat0Prices.length, 1, 'latestPricesOnly must emit exactly 1 price row per material')
  assert.ok(rows.materials[0].density >= 0.0001)
  assert.equal(rows.formula_rows[0].pct, 100)
})

test('[H-8] editing before clicking Import preserves pre-migration STORAGE_KEY untouched', async () => {
  const preMigration = createInitialState()
  preMigration.products.body_butter.sellingPrice = 777
  const rawLegacy = JSON.stringify(preMigration)
  const storage = createMemoryStorage({ [STORAGE_KEY]: rawLegacy })
  const localRepo = createLocalRepository(storage)

  const repo = createRemoteRepository({
    baseUrl: '',
    localRepo,
    debounceMs: 500,
    fetchImpl: async () => makeJsonResponse(200, { has_data: false, updated_at: null }),
  })

  await repo.load()
  const accidentalEdit = createInitialState()
  accidentalEdit.products.body_butter.sellingPrice = 123
  repo.save(accidentalEdit)

  // Legacy pre-migration STORAGE_KEY must remain intact while draft goes to DRAFT_STORAGE_KEY
  assert.equal(storage.getItem(STORAGE_KEY), rawLegacy)
  assert.ok(storage.getItem(DRAFT_STORAGE_KEY), 'draft should be stored separately')
  repo.dispose()
})

test('[M-5] localRepository guards against corrupt non-array product rows', () => {
  const corrupt = createInitialState()
  corrupt.products.body_butter.rows = null
  const storage = createMemoryStorage({ [STORAGE_KEY]: JSON.stringify(corrupt) })
  const localRepo = createLocalRepository(storage)
  const loaded = localRepo.load()
  assert.ok(Array.isArray(loaded.products.body_butter.rows))
  assert.ok(loaded.products.body_butter.rows.length > 0)
})

test('[C-4, M-8, L-4] AuthContext purges Formula COGS keys and sw.js registers SPA fallback + narrowed /notifications', () => {
  const authSource = fs.readFileSync(path.join(ROOT, 'src/context/AuthContext.jsx'), 'utf8')
  assert.match(authSource, /goldroad_formula_cogs_v2/, 'AuthContext must purge Formula COGS storage keys')
  assert.match(authSource, /last_session_identity/, 'AuthContext must detect account switches')

  const swSource = fs.readFileSync(path.join(ROOT, 'src/sw.js'), 'utf8')
  assert.ok(swSource.includes("'/notifications/vapid-key'"), 'sw.js should narrow /notifications to /notifications/vapid-key')
  assert.match(swSource, /request\.mode\s*===\s*['"]navigate['"]/, 'sw.js must register SPA navigation fallback')
})
