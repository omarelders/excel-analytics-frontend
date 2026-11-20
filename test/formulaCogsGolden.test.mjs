import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInitialState } from '../src/features/formulaCogs/formulaDefaults.js'
import { calculateFormulaBreakdown } from '../src/features/formulaCogs/cogsMath.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const GOLDEN_PATH = path.join(__dirname, 'fixtures', 'formulaCogsGolden.json')

test('calculateFormulaBreakdown matches golden fixture for defaults and measured fill with trace row', () => {
  const golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'))
  const state = createInitialState()
  const materialsById = new Map(state.materials.map((m) => [m.id, m]))

  const defaultBodyButter = calculateFormulaBreakdown(state.products.body_butter, materialsById)
  const defaultBodySplash = calculateFormulaBreakdown(state.products.body_splash, materialsById)
  const measuredFillWithTrace = calculateFormulaBreakdown(
    {
      ...state.products.body_splash,
      measuredFillWeight: 183,
      unitsInBatch: 4,
      packagingCost: 12,
      stickersCost: 3,
      sellingPrice: 220,
      rows: [
        ...state.products.body_splash.rows,
        { rowId: 'trace-extra', materialId: 'vit_e', phase: 'Cool Down', pct: 0.25, isTrace: true },
      ],
    },
    materialsById,
  )

  assert.deepStrictEqual(defaultBodyButter, golden.defaultBodyButter)
  assert.deepStrictEqual(defaultBodySplash, golden.defaultBodySplash)
  assert.deepStrictEqual(measuredFillWithTrace, golden.measuredFillWithTrace)
})
