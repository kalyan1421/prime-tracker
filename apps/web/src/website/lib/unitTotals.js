// How many units a property has, and how many are free, counted from its rows.
//
// The record also stores three totals, and they drifted: Reagan Crossing said
// "Fully reserved" in its hero, "All 53 units" in the plan's panel and
// "Available 3" in the rows right under it. Counting once, where the records
// arrive (ContentContext), is what makes every page give the same answer.
import { unitLabelParts } from './units.js'

const statusOf = (row) => row?.status || 'available'

/**
 * `{ total, available, byStatus }` for one building, in suites: "606+608" is two.
 *
 * `building.units` is the count somebody typed. It wins only when it is larger,
 * for a building with no rows yet, or one tenant's whole building listed as a
 * single row; the units it adds take that one status.
 */
export function countBuilding(building) {
  const rows = building?.unitList ?? []
  const byStatus = {}
  for (const row of rows) {
    const status = statusOf(row)
    byStatus[status] = (byStatus[status] ?? 0) + Math.max(1, unitLabelParts(row.label).length)
  }
  let total = Object.values(byStatus).reduce((sum, n) => sum + n, 0)
  const typed = Number(building?.units) || 0
  const statuses = Object.keys(byStatus)
  if (typed > total && statuses.length === 1) {
    byStatus[statuses[0]] += typed - total
    total = typed
  }
  if (rows.length) return { total, available: byStatus.available ?? 0, byStatus }
  return { total: typed, available: Math.min(Number(building?.available) || 0, typed), byStatus }
}

/** The same over a list of buildings. */
export function countBuildings(buildings) {
  const out = { total: 0, available: 0, byStatus: {} }
  for (const building of buildings ?? []) {
    const count = countBuilding(building)
    out.total += count.total
    out.available += count.available
    for (const [status, n] of Object.entries(count.byStatus)) out.byStatus[status] = (out.byStatus[status] ?? 0) + n
  }
  return out
}

/**
 * The property with its three totals counted (`buildings` holds the unit total).
 * Land counts its lots. A property with neither keeps what the record says.
 */
export function withCountedTotals(property) {
  const buildings = property?.detail?.floorPlans?.buildings ?? []
  const lots = (property?.detail?.lots?.rows ?? []).filter((row) => row?.lot)
  let count = null
  if (buildings.some((b) => b?.unitList?.length)) count = countBuildings(buildings)
  else if (!buildings.length && lots.length) {
    count = { total: lots.length, available: lots.filter((row) => statusOf(row) === 'available').length }
  }
  if (!count) return property
  return { ...property, buildings: count.total, available: count.available, sold: count.total - count.available }
}
