import { createInitialState } from './formulaDefaults.js'
import { computeCostPerUnit, toNonNegNum, toPositiveDensity } from './cogsMath.js'

function pickLatestPriceRow(priceRows) {
  let latest = null
  let latestTs = -Infinity
  for (const row of priceRows) {
    const ts = Date.parse(row.effective_from)
    const normalizedTs = Number.isFinite(ts) ? ts : 0
    if (!latest || normalizedTs >= latestTs) {
      latest = row
      latestTs = normalizedTs
    }
  }
  return latest
}

function nextPriceTimestamp(latest, now) {
  let ts = Date.parse(now)
  if (!Number.isFinite(ts)) ts = Date.now()
  if (latest) {
    const prevTs = Date.parse(latest.effective_from)
    if (Number.isFinite(prevTs) && ts <= prevTs) {
      ts = prevTs + 1
    }
  }
  return new Date(ts).toISOString()
}

function pickDraftVersion(versions, productId) {
  const matching = (versions || []).filter((v) => v.product_id === productId)
  if (matching.length === 0) return null
  const drafts = matching.filter((v) => v.status === 'draft')
  const pool = drafts.length > 0 ? drafts : matching
  return pool.reduce((best, cur) =>
    Number(cur.version_no ?? 1) >= Number(best.version_no ?? 1) ? cur : best,
  )
}

export function toDbRows(
  state,
  { previousRows = null, now = new Date().toISOString(), latestPricesOnly = false } = {},
) {
  const prevPricesByMat = new Map()
  for (const row of previousRows?.material_prices || []) {
    const list = prevPricesByMat.get(row.material_id) || []
    list.push({ ...row })
    prevPricesByMat.set(row.material_id, list)
  }

  const materials = []
  const material_prices = []

  for (const mat of state?.materials || []) {
    materials.push({
      id: mat.id,
      name: String(mat.name ?? ''),
      unit: mat.unit === 'ml' ? 'ml' : 'g',
      density: Math.max(0.0001, toPositiveDensity(mat.density, 1.0)),
      supplier: mat.supplier ?? null,
      is_active: mat.isActive ?? true,
    })

    const priorRows = prevPricesByMat.get(mat.id) || []
    const latest = pickLatestPriceRow(priorRows)
    const packQty = toNonNegNum(mat.packQty)
    const packPrice = toNonNegNum(mat.packPrice)

    const priceChanged =
      !latest || Number(latest.pack_qty) !== packQty || Number(latest.pack_price) !== packPrice

    if (!latestPricesOnly) {
      for (const prev of priorRows) {
        material_prices.push(prev)
      }
    }

    if (priceChanged) {
      const existingIds = new Set(priorRows.map((p) => p.id))
      let maxSeq = priorRows.length
      for (const p of priorRows) {
        const match = typeof p.id === 'string' && p.id.match(/:p(\d+)$/)
        if (match) {
          const parsed = Number(match[1])
          if (Number.isFinite(parsed) && parsed > maxSeq) {
            maxSeq = parsed
          }
        }
      }
      let seq = maxSeq + 1
      let priceId = `${mat.id}:p${seq}`
      while (existingIds.has(priceId)) {
        seq += 1
        priceId = `${mat.id}:p${seq}`
      }
      material_prices.push({
        id: priceId,
        material_id: mat.id,
        pack_qty: packQty,
        pack_price: packPrice,
        effective_from: nextPriceTimestamp(latest, now),
        note: null,
      })
    } else if (latestPricesOnly && latest) {
      material_prices.push(latest)
    }
  }

  const products = []
  const product_costs = []
  const formula_versions = []
  const formula_rows = []

  for (const prod of Object.values(state?.products || {})) {
    const measuredRaw = prod.measuredFillWeight
    const measuredFillG =
      measuredRaw === null || measuredRaw === undefined || measuredRaw === ''
        ? null
        : toNonNegNum(measuredRaw)

    products.push({
      id: prod.id,
      name: String(prod.name ?? ''),
      sell_unit: prod.sellUnit === 'ml' ? 'ml' : 'g',
      fill_amount: toNonNegNum(prod.pieceWeight),
      measured_fill_g: measuredFillG,
      selling_price: toNonNegNum(prod.sellingPrice),
    })

    product_costs.push(
      {
        id: `${prod.id}:packaging`,
        product_id: prod.id,
        label: 'packaging',
        amount_per_piece: toNonNegNum(prod.packagingCost),
      },
      {
        id: `${prod.id}:stickers`,
        product_id: prod.id,
        label: 'stickers',
        amount_per_piece: toNonNegNum(prod.stickersCost),
      },
    )

    const existingVersion = pickDraftVersion(previousRows?.formula_versions, prod.id)
    const version = existingVersion
      ? {
          id: existingVersion.id,
          product_id: prod.id,
          version_no: Number(existingVersion.version_no ?? 1),
          status: existingVersion.status || 'draft',
        }
      : {
          id: `${prod.id}:v1`,
          product_id: prod.id,
          version_no: 1,
          status: 'draft',
        }
    formula_versions.push(version)

    const rows = prod.rows || []
    rows.forEach((row, index) => {
      formula_rows.push({
        id: row.rowId,
        formula_version_id: version.id,
        material_id: row.materialId,
        phase: row.phase || 'Active',
        pct: Math.min(100, toNonNegNum(row.pct)),
        is_trace: Boolean(row.isTrace),
        note: row.note ?? null,
        sort_order: index,
      })
    })
  }

  return {
    materials,
    material_prices,
    products,
    product_costs,
    formula_versions,
    formula_rows,
  }
}

export function toState(dbRows, { activeProductId = 'body_butter', unitsInBatchByProduct = {} } = {}) {
  const fallback = createInitialState()

  const pricesByMat = new Map()
  for (const price of dbRows?.material_prices || []) {
    const list = pricesByMat.get(price.material_id) || []
    list.push(price)
    pricesByMat.set(price.material_id, list)
  }

  const materials = (dbRows?.materials || []).map((m) => {
    const latestPrice = pickLatestPriceRow(pricesByMat.get(m.id) || [])
    const packQty = latestPrice ? toNonNegNum(latestPrice.pack_qty) : 0
    const packPrice = latestPrice ? toNonNegNum(latestPrice.pack_price) : 0
    const mapped = {
      id: m.id,
      name: m.name,
      packQty,
      unit: m.unit === 'ml' ? 'ml' : 'g',
      density: toPositiveDensity(m.density, 1.0),
      packPrice,
      costPerUnit: computeCostPerUnit(packPrice, packQty),
    }
    if (m.supplier !== null && m.supplier !== undefined && m.supplier !== '') {
      mapped.supplier = m.supplier
    }
    if (m.is_active === false) {
      mapped.isActive = false
    }
    return mapped
  })

  const costsByProduct = new Map()
  for (const cost of dbRows?.product_costs || []) {
    const map = costsByProduct.get(cost.product_id) || new Map()
    map.set(cost.label, toNonNegNum(cost.amount_per_piece))
    costsByProduct.set(cost.product_id, map)
  }

  const rowsByVersion = new Map()
  for (const row of dbRows?.formula_rows || []) {
    const list = rowsByVersion.get(row.formula_version_id) || []
    list.push(row)
    rowsByVersion.set(row.formula_version_id, list)
  }

  const products = {}
  for (const p of dbRows?.products || []) {
    const costMap = costsByProduct.get(p.id) || new Map()
    const draftVersion = pickDraftVersion(dbRows?.formula_versions, p.id)
    const rawRows = draftVersion ? [...(rowsByVersion.get(draftVersion.id) || [])] : []
    rawRows.sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))

    products[p.id] = {
      id: p.id,
      name: p.name,
      sellUnit: p.sell_unit === 'ml' ? 'ml' : 'g',
      pieceWeight: toNonNegNum(p.fill_amount),
      measuredFillWeight:
        p.measured_fill_g === null || p.measured_fill_g === undefined
          ? null
          : toNonNegNum(p.measured_fill_g),
      unitsInBatch: unitsInBatchByProduct[p.id] ?? 1,
      packagingCost: costMap.get('packaging') ?? 0,
      stickersCost: costMap.get('stickers') ?? 0,
      sellingPrice: toNonNegNum(p.selling_price),
      rows: rawRows.map((r) => {
        const mappedRow = {
          rowId: r.id,
          materialId: r.material_id,
          phase: r.phase || 'Active',
          pct: Number(r.pct ?? 0),
          isTrace: Boolean(r.is_trace),
        }
        if (r.note !== null && r.note !== undefined) {
          mappedRow.note = r.note
        }
        return mappedRow
      }),
    }
  }

  if (!products.body_butter) {
    products.body_butter = fallback.products.body_butter
  }
  if (!products.body_splash) {
    products.body_splash = fallback.products.body_splash
  }

  return {
    activeProductId: activeProductId === 'body_splash' ? 'body_splash' : 'body_butter',
    materials,
    products,
  }
}

export function serializePersistedInputs(state) {
  return JSON.stringify(toDbRows(state, { now: '1970-01-01T00:00:00.000Z' }))
}
