import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInitialState } from '../src/features/formulaCogs/formulaDefaults.js'
import { calculateFormulaBreakdown } from '../src/features/formulaCogs/cogsMath.js'
import {
  serializePersistedInputs,
  toDbRows,
  toState,
} from '../src/features/formulaCogs/formulaMapper.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const GOLDEN_PATH = path.join(__dirname, 'fixtures', 'formulaCogsGolden.json')

test('toState(toDbRows(defaultState)) deep-equals defaultState and stores inputs only', () => {
  const defaultState = createInitialState()
  const dbRows = toDbRows(defaultState, { now: '2026-11-20T12:00:00.000Z' })

  // No derived costPerUnit or totals stored in DB rows
  for (const mat of dbRows.materials) {
    assert.equal('costPerUnit' in mat, false)
    assert.equal('cost_per_unit' in mat, false)
  }
  for (const prod of dbRows.products) {
    assert.equal('totalUnitCogs' in prod, false)
    assert.equal('formulaCostPerPiece' in prod, false)
  }
  for (const ver of dbRows.formula_versions) {
    assert.equal(ver.status, 'draft')
    assert.equal(ver.version_no, 1)
  }

  const roundTripped = toState(dbRows)
  assert.deepStrictEqual(roundTripped, defaultState)

  // Golden COGS breakdown remains identical after round-trip
  const golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'))
  const materialsById = new Map(roundTripped.materials.map((m) => [m.id, m]))
  assert.deepStrictEqual(
    calculateFormulaBreakdown(roundTripped.products.body_butter, materialsById),
    golden.defaultBodyButter,
  )
  assert.deepStrictEqual(
    calculateFormulaBreakdown(roundTripped.products.body_splash, materialsById),
    golden.defaultBodySplash,
  )
})

test('round-trip preserves custom densities, trace flags, row order, measured fill weight, and stringified numerics', () => {
  const custom = createInitialState()
  custom.materials[0] = {
    ...custom.materials[0],
    density: 1.1234,
    packPrice: 199.5,
    costPerUnit: 199.5 / custom.materials[0].packQty,
  }
  custom.products.body_splash.measuredFillWeight = 183
  custom.products.body_splash.packagingCost = 14.5
  custom.products.body_splash.stickersCost = 2.75
  custom.products.body_splash.sellingPrice = 240
  // Reverse row order and flip trace flag on first item
  custom.products.body_splash.rows = [...custom.products.body_splash.rows]
    .reverse()
    .map((r, i) => (i === 0 ? { ...r, isTrace: true } : r))

  const dbRows = toDbRows(custom, { now: '2026-11-20T12:00:00.000Z' })

  // Simulate Postgres Numeric(12,4) / Numeric(7,4) stringified decimals & shuffled row return order
  const pgLikeRows = {
    ...dbRows,
    materials: dbRows.materials.map((m) => ({ ...m, density: m.density.toFixed(4) })),
    material_prices: dbRows.material_prices.map((p) => ({
      ...p,
      pack_qty: p.pack_qty.toFixed(4),
      pack_price: p.pack_price.toFixed(4),
    })),
    products: dbRows.products.map((p) => ({
      ...p,
      fill_amount: p.fill_amount.toFixed(4),
      measured_fill_g: p.measured_fill_g === null ? null : p.measured_fill_g.toFixed(4),
      selling_price: p.selling_price.toFixed(4),
    })),
    product_costs: dbRows.product_costs.map((c) => ({
      ...c,
      amount_per_piece: c.amount_per_piece.toFixed(4),
    })),
    formula_rows: [...dbRows.formula_rows]
      .reverse()
      .map((r) => ({ ...r, pct: r.pct.toFixed(4) })),
  }

  const hydrated = toState(pgLikeRows)
  assert.deepStrictEqual(hydrated, custom)
})

test('editing a material price appends a new material_prices row instead of overwriting', () => {
  const state1 = createInitialState()
  const db1 = toDbRows(state1, { now: '2026-11-20T10:00:00.000Z' })
  const initialCount = db1.material_prices.length

  // Saving unchanged state does not append duplicate price rows
  const dbUnchanged = toDbRows(state1, { previousRows: db1, now: '2026-11-20T10:05:00.000Z' })
  assert.equal(dbUnchanged.material_prices.length, initialCount)

  // Updating water's packPrice appends one row while preserving history
  const state2 = createInitialState()
  state2.materials = state2.materials.map((m) =>
    m.id === 'water' ? { ...m, packPrice: 80 } : m,
  )
  const db2 = toDbRows(state2, { previousRows: db1, now: '2026-11-20T10:10:00.000Z' })
  assert.equal(db2.material_prices.length, initialCount + 1)

  const waterPrices = db2.material_prices.filter((p) => p.material_id === 'water')
  assert.equal(waterPrices.length, 2)
  assert.equal(waterPrices[0].pack_price, 65)
  assert.equal(waterPrices[1].pack_price, 80)
  assert.ok(Date.parse(waterPrices[1].effective_from) > Date.parse(waterPrices[0].effective_from))

  // toState always selects the latest effective_from even if array order is reversed
  const reversedPricesState = toState({
    ...db2,
    material_prices: [...db2.material_prices].reverse(),
  })
  const waterAfter = reversedPricesState.materials.find((m) => m.id === 'water')
  assert.equal(waterAfter.packPrice, 80)
  assert.equal(waterAfter.costPerUnit, 80 / 5000)
})

test('serializePersistedInputs ignores UI-only fields like activeProductId and unitsInBatch', () => {
  const a = createInitialState()
  const b = createInitialState()
  b.activeProductId = 'body_splash'
  b.products.body_butter.unitsInBatch = 10

  assert.equal(serializePersistedInputs(a), serializePersistedInputs(b))

  b.products.body_butter.sellingPrice = 300
  assert.notEqual(serializePersistedInputs(a), serializePersistedInputs(b))
})
