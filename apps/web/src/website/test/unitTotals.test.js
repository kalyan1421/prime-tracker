import assert from 'node:assert/strict'
import { test } from 'vitest'
import { countBuilding, countBuildings, withCountedTotals } from '../lib/unitTotals.js'

const row = (label, status) => ({ label, status })

test('a combined suite counts as its units, and a missing status as available', () => {
  assert.deepEqual(countBuilding({ unitList: [row('606+608', 'sold'), row('603')] }), { total: 3, available: 1, byStatus: { sold: 2, available: 1 } })
})

test('one tenant with a whole building: the typed count wins, in that tenant’s status', () => {
  assert.deepEqual(countBuilding({ units: 20, unitList: [row('101+112', 'leased')] }), { total: 20, available: 0, byStatus: { leased: 20 } })
})

test('a typed count never invents a status for a mixed building, nor hides rows', () => {
  assert.equal(countBuilding({ units: 9, unitList: [row('1', 'sold'), row('2', 'available')] }).total, 2)
  assert.equal(countBuilding({ units: 1, unitList: [row('1', 'sold'), row('2', 'sold')] }).total, 2)
})

test('a building with no rows yet keeps its typed figures', () => {
  assert.deepEqual(countBuilding({ units: '8', available: '3', unitList: [] }), { total: 8, available: 3, byStatus: {} })
  assert.equal(countBuildings([{ units: 8, available: 3 }, { unitList: [row('1')] }]).available, 4)
})

test('the property’s totals are counted from its rows', () => {
  const property = { buildings: 53, sold: 53, available: 0, detail: { floorPlans: { buildings: [{ unitList: [row('300', 'leased'), row('303')] }] } } }
  const counted = withCountedTotals(property)
  assert.deepEqual([counted.buildings, counted.sold, counted.available], [2, 1, 1])
})

test('land counts its lots, and a property with neither keeps what it says', () => {
  const land = withCountedTotals({ buildings: 0, detail: { lots: { rows: [{ lot: 'A3', status: 'available' }, { lot: 'B1', status: 'sold' }, {}] } } })
  assert.deepEqual([land.buildings, land.sold, land.available], [2, 1, 1])
  const other = { buildings: 4, sold: 1, available: 3, detail: {} }
  assert.equal(withCountedTotals(other), other)
})
