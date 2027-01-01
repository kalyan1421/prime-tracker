// The single fan-out point for building/unit data.
//
// Every presentation tier — the 3D viewer, the 2D pin plan, the DOM unit list
// — reads units through here, so they cannot disagree about availability. It
// is also the only module that knows the shape of `properties.detail`, so the
// planned move to relational buildings/units tables is a change to this file
// and nothing else.

// The whole contract between a .glb and the app: a mesh named `unit-301` is
// the unit labelled "301". Anything else is scenery.
export const MESH_PREFIX = 'unit-'

// Enforced at upload. Over budget is rejected outright rather than warned
// about — a 40MB model does not degrade on a mid-range phone, it crashes it.
export const MODEL_MAX_BYTES = 8 * 1024 * 1024
export const MODEL_MAX_TRIANGLES = 150_000

const norm = (value) => String(value ?? '').trim().toLowerCase()

/** The unit label a mesh claims, or null if the mesh is scenery. */
export function meshUnitLabel(meshName) {
  const name = String(meshName ?? '').trim()
  if (!name.toLowerCase().startsWith(MESH_PREFIX)) return null
  return name.slice(MESH_PREFIX.length).trim()
}

export const getBuildings = (property) => property?.detail?.floorPlans?.buildings ?? []

/** Units carry their array index so callers can address them without labels,
 *  which are user-entered and not guaranteed unique. */
export const getUnits = (building) =>
  (building?.unitList ?? []).map((unit, index) => ({ ...unit, index }))

/**
 * The shape of a new unit, in one place.
 *
 * Both the "Add unit" button and tap-to-tag in the 3D model create units, and
 * a unit missing a field one of them sets would render as a blank row in the
 * other's form.
 */
export const makeUnit = (label = '') => ({
  label,
  status: 'available',
  tenant: '',
  size: '',
  // The ceiling height inside the unit, as typed — "24 ft", or just "24".
  // Replaced `floor` ("Ground", "Level 2"), which told a tenant nothing a
  // plan does not; rows written before still carry `floor`, unread.
  clearHeight: '',
  // Older free-text rate ("$28 / SF / yr"). Superseded by `leasePrice`, but a
  // unit that has one keeps showing it where it has no lease price.
  rate: '',
  // Three prices, each a plain number as text so the unit list can filter on
  // them. Lease price is per sq ft per year, the other two are totals. Prime
  // Tracker feeds all three (see TRACKED_FIELDS in admin/unitChecks.js); the
  // public API shows each only while its status says it is an offer, or the
  // unit's `publishRate` is ticked (public-property.ts).
  leasePrice: '',
  salePrice: '',
  soldPrice: '',
  frontage: '',
  description: '',
  x: null,
  y: null,
  // Tenant mark, shown on the unit in the 3D view once it is leased or
  // sold. Empty means the unit shows its number instead.
  logo: '',
  // The mark is pale artwork, so it is shown on a dark panel instead of white.
  logoDark: false,
  // How an available unit is offered (UNIT_OFFERS in unitStatus.js), what the
  // space is (Retail, Office, Office flex), and the smaller tags beside them.
  offer: '',
  use: '',
  tags: [],
  // Photographs of this specific unit — the storefront, the interior, the
  // dock. First one doubles as the unit's card thumbnail on the homepage,
  // which is why this is an array of plain URLs rather than objects: the
  // order is the only thing that carries meaning.
  //
  // Distinct from the property gallery. A property photograph shows the
  // plaza; these show the space being let, and a leased unit's photographs
  // are the whole reason its card is worth showing at all.
  images: [],
  // Both only ever surface on a leased or sold unit, where the tenant is the
  // subject of the card rather than an aside. `tenantCategory` is the trade
  // ("Coffee", "Dental"), which is what makes a tenant list read as a mix
  // rather than as a column of names.
  tenantUrl: '',
  tenantCategory: '',
  // Which named road this unit fronts, or '' for none set. Unset means
  // "inherit the building's own facingRoad" — see resolveFacingRoad() in
  // siteModel.js, which is what every caller should read instead of this
  // field directly.
  facingRoad: '',
  // True keeps this unit off the public website altogether — the API drops
  // the row before it is sent (public-property.ts), and the tracker sync
  // carries the flag over like any other website-owned field. The admin
  // shows it as "Show on website", which is the inverse. Absent or false
  // means shown, so every unit written before this existed still is.
  hidden: false,
})

/**
 * The lowest unused label at or above 101, matching how the client numbers
 * retail units.
 *
 * Auto-numbering has to avoid collisions rather than just count: bindings are
 * keyed by label, so two units sharing one would make the second impossible to
 * bind — the existing duplicate-label warning says as much.
 */
export function nextUnitLabel(units) {
  const taken = new Set(units.map((unit) => norm(unit.label)).filter(Boolean))
  let n = 101
  while (taken.has(String(n))) n += 1
  return String(n)
}

/**
 * DOM id of a unit's form row, used by tap-to-tag to scroll the unit it just
 * created into view.
 *
 * Scoped by the building's folder because the admin renders every building on
 * one page: a bare `unit-form-0` would collide across buildings and
 * getElementById would land on the first one, sending the admin to a different
 * building's unit than the shape they tapped.
 */
export const unitFormId = (folder, index) =>
  `unit-form-${String(folder ?? 'b').replace(/[^a-zA-Z0-9]+/g, '-')}-${index}`

/**
 * Groups meshes that share plan vertices into blocks.
 *
 * Converter output has no notion of a unit: a retail block arrives as a dozen
 * separate wall panels of two triangles each. Binding one of those would tag a
 * sliver of wall rather than the shop the admin actually clicked, so tapping
 * has to act on the whole connected block.
 *
 * `items` is `[{ name, keys }]` where `keys` is a Set of quantised x|y vertex
 * strings. Returns mesh name -> group id.
 *
 * Panels that belong to no group (the full-footprint floor and ceiling slabs,
 * which touch every unit and would otherwise fuse the whole building into one
 * block) are expected to be filtered out by the caller before this is called.
 */
export function groupBySharedVertices(items) {
  const parent = items.map((_, i) => i)
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const union = (a, b) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[ra] = rb
  }

  const seen = new Map()
  items.forEach((item, i) => {
    for (const key of item.keys) {
      if (seen.has(key)) union(seen.get(key), i)
      else seen.set(key, i)
    }
  })

  const groupOf = new Map()
  items.forEach((item, i) => groupOf.set(item.name, `g${find(i)}`))
  return groupOf
}

export const getModel = (building) => building?.model ?? null
export const hasModel = (building) => Boolean(building?.model?.url)

export const findUnitByLabel = (units, label) => {
  const target = norm(label)
  if (!target) return null
  // An exact label first; failing that, a combined unit with this as one of its
  // parts. The site model binds a shape per bay (606, 608) while the unit list
  // holds a let of both as one unit ("606+608"), and without this both bays
  // dropped out of the unit and drew as bare building.
  return (
    units.find((unit) => norm(unit.label) === target) ??
    units.find((unit) => {
      const parts = unitLabelParts(unit.label)
      return parts.length > 1 && parts.some((part) => norm(part) === target)
    }) ??
    null
  )
}

export const findUnitIndexByLabel = (units, label) => findUnitByLabel(units, label)?.index ?? null

/**
 * Resolve every mesh in a model against the unit list.
 *
 * Used identically by the public viewer and the admin reconciliation screen,
 * which is the point — what an admin is shown is exactly what a visitor gets.
 *
 * `bindings` maps mesh name -> unit label and holds manual overrides only.
 * Name matches are never persisted; storing them would create a second source
 * of truth that drifts the moment a label is edited.
 */
export function reconcile(meshNames, units, bindings = {}) {
  const overrides = new Map(Object.entries(bindings ?? {}).map(([mesh, label]) => [norm(mesh), label]))

  const matched = []
  const unmatched = []
  const claimed = new Set()

  for (const meshName of meshNames) {
    const claimedLabel = meshUnitLabel(meshName)
    const override = overrides.get(norm(meshName))

    // Scenery is not interactive *unless an admin explicitly bound it*. That
    // exception is what makes models from format converters usable at all:
    // they arrive with every object called `Node1`, `Node2`… so no mesh can
    // claim a unit by name, and without this the binding UI would have nothing
    // to offer and the model could never be made clickable.
    if (claimedLabel === null && override === undefined) continue

    const unit = findUnitByLabel(units, override ?? claimedLabel)
    if (unit) {
      matched.push({ meshName, unit })
      claimed.add(unit.index)
    } else if (claimedLabel !== null) {
      unmatched.push(meshName)
    }
    // A bound scenery mesh whose unit was later deleted simply reverts to
    // scenery. Listing it as "unmatched" would ask the admin to fix a shape
    // they never named — the stale binding is pruned on the next upload.
  }

  return {
    matched,
    unmatched,
    // Present in the CMS, absent from the model. Still fully functional in the
    // 2D plan and the unit list — it simply cannot be clicked in 3D.
    unmodelled: units.filter((unit) => !claimed.has(unit.index)),
  }
}

/** Mesh name -> unit, for the viewer's raycast lookup. */
export function unitsByMeshName(meshNames, units, bindings) {
  const map = new Map()
  for (const { meshName, unit } of reconcile(meshNames, units, bindings).matched) {
    map.set(meshName, unit)
  }
  return map
}

/** Compare a freshly parsed model against the one it would replace, so a
 *  re-upload can never silently break bindings the admin cannot see. */
export function diffModels(previousMeshNames = [], nextMeshNames = []) {
  const before = new Set(previousMeshNames.filter((n) => meshUnitLabel(n) !== null))
  const after = new Set(nextMeshNames.filter((n) => meshUnitLabel(n) !== null))
  return {
    retained: [...before].filter((n) => after.has(n)),
    removed: [...before].filter((n) => !after.has(n)),
    added: [...after].filter((n) => !before.has(n)),
  }
}

/** Drop bindings whose mesh no longer exists; keep every one that still
 *  resolves. Losing a binding should require the mesh to actually be gone. */
export function pruneBindings(bindings = {}, meshNames = []) {
  const present = new Set(meshNames.map(norm))
  return Object.fromEntries(Object.entries(bindings).filter(([mesh]) => present.has(norm(mesh))))
}

export const countByStatus = (units) =>
  units.reduce((acc, unit) => {
    const key = unit.status || 'available'
    acc[key] = (acc[key] ?? 0) + 1
    return acc
  }, {})

// Lives here rather than beside the compass that produces the bearings: the
// detail card and the comparison table both name a unit's aspect, and they
// must not reach into the 3D viewer's module to do it — that module carries
// three/fiber/drei and is lazy precisely so it never enters the main bundle.
const COMPASS_POINTS = [
  'North',
  'North-east',
  'East',
  'South-east',
  'South',
  'South-west',
  'West',
  'North-west',
]

/** A compass bearing in degrees as one of eight points, or null if unknown. */
export const bearingLabel = (bearing) =>
  Number.isFinite(bearing) ? COMPASS_POINTS[Math.round((((bearing % 360) + 360) % 360) / 45) % 8] : null

/**
 * The individual unit numbers inside a label.
 *
 * The client writes a suite that has been combined as one unit whose label
 * joins its parts — "101+102+103+106". Rendered as that raw string it is a
 * single unbreakable word: it cannot wrap, so it overflows the detail card's
 * heading and gets clipped. Splitting it lets every surface put break
 * opportunities between the parts and space them out to read as a set of
 * numbers rather than as one long number.
 *
 * A plain label simply comes back as a single-element array, so callers need
 * no special case.
 */
export const unitLabelParts = (label) =>
  String(label ?? '')
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)

/** The same, spaced for a single line of text — chips, lists, option labels. */
export const formatUnitLabel = (label) => unitLabelParts(label).join(' + ') || String(label ?? '')

/**
 * A unit's photographs, always an array.
 *
 * Every unit written before `images` existed simply has no key, and a unit
 * whose last photograph was removed in the admin can hold an array of empty
 * strings — both have to read as "no photographs" rather than as one broken
 * `<img>`. Callers get to treat the result as a list and nothing else.
 */
export const getUnitImages = (unit) =>
  (Array.isArray(unit?.images) ? unit.images : []).filter((url) => String(url ?? '').trim())

// A positive number from one end of a size, ignoring thousands separators and
// any unit text around it — "1,500", "2,000 sq ft". Null for anything else.
const parseArea = (text) => {
  const digits = String(text ?? '').replace(/[^\d.]/g, '')
  const n = digits ? Number(digits) : NaN
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * A unit's size as display text, or null when there is no usable number.
 *
 * Ranges stay ranges. Sizes are typed by hand and a divisible suite is
 * entered as "1,500-2,000"; stripping every non-digit from that whole string
 * ran the two ends together into 15,002,000 sq ft. Each end is read on its
 * own now, and a value that is not a range reads exactly as it always did.
 */
export const formatArea = (size) => {
  const text = String(size ?? '')
  // Hyphen, en and em dash, or "to". A leading minus is not a range — sizes
  // are never negative, and splitting it would leave an empty first end.
  const ends = text.split(/\s*(?:[-–—]|\bto\b)\s*/i).filter((part) => /\d/.test(part))
  if (ends.length === 2) {
    const [low, high] = ends.map(parseArea)
    if (low && high) {
      return low === high
        ? `${low.toLocaleString()} SF`
        : `${Math.min(low, high).toLocaleString()}–${Math.max(low, high).toLocaleString()} SF`
    }
  }
  const n = parseArea(text)
  return n ? `${n.toLocaleString()} SF` : null
}

// A positive number from a typed price — "$28", "28.50", "1,250,000", "$1.2M"
// is not understood and reads as no price. Null for anything else.
export const parsePrice = (value) => {
  const text = String(value ?? '').trim()
  if (!text) return null
  const n = Number(text.replace(/[^\d.]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
}

const dollars = (n, fractionDigits) =>
  n.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  })

/** "$30" or "$30.50 / SF / yr" — a whole number drops its cents. Null when there is no price. */
export const formatLeasePrice = (value) => {
  const n = parsePrice(value)
  return n === null ? null : `${dollars(n, Number.isInteger(n) ? 0 : 2)} / SF / yr`
}

/** "$1,250,000" for a sale or sold price. Null when there is no price. */
export const formatTotalPrice = (value) => {
  const n = parsePrice(value)
  return n === null ? null : dollars(n, Number.isInteger(n) ? 0 : 2)
}

/**
 * The older free-text `rate` as a price for the whole unit, or null. It holds
 * a yearly rate on some units and a sale total on others (POW Lewisville Phase
 * II's "$995,625"), with nothing saying which. No space here lets for $1,000 a
 * square foot, so a bare amount from there up is a sale.
 */
const rateAsTotal = (rate) => (/^\$?\s*[\d,]+(\.\d+)?$/.test(rate) && parsePrice(rate) >= 1000 ? formatTotalPrice(rate) : null)

/**
 * What a unit costs, as the lines a visitor reads. A unit holds up to three;
 * the API sends only those its status makes public, so whatever is here is
 * fair to show. The older free-text `rate` stands in for the price the unit
 * does not have, so a unit priced before the structured fields existed keeps
 * its price.
 */
export function unitPrices(unit) {
  const rate = String(unit?.rate ?? '').trim()
  const total = rateAsTotal(rate)
  return {
    lease: formatLeasePrice(unit?.leasePrice) ?? (total ? null : rate || null),
    sale: formatTotalPrice(unit?.salePrice) ?? total,
    sold: formatTotalPrice(unit?.soldPrice),
  }
}

/**
 * Ceiling height as display text. A bare number is feet — "24" → "24 ft" —
 * and anything else ("24 ft, 28 ft at the ridge") is already prose and kept.
 */
export const formatClearHeight = (value) => {
  const text = String(value ?? '').trim()
  if (!text) return null
  return /^\d+(\.\d+)?$/.test(text) ? `${text} ft` : text
}

export const formatBytes = (bytes) => {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return null
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`
}

/**
 * URL-safe form of a building or unit label — "Building 10" → "building-10",
 * "101+102+103+106" → "101-102-103-106". Labels rather than indexes, because an
 * index breaks the moment the client reorders the list, and these URLs are
 * ones people send each other.
 */
export const labelSlug = (label) =>
  String(label ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

/** The public page for one unit. */
export const unitPath = (propertySlug, buildingLabel, unitLabel) =>
  `/properties/${propertySlug}/units/${labelSlug(buildingLabel)}/${labelSlug(unitLabel)}`

// A unit's size as a plain number of square feet, or 0 when the field holds
// nothing usable. Sorting and the size tiers both need a number; `formatArea`
// above is the display form of the same field.
export const unitSF = (size) => {
  const n = Number(String(size ?? '').replace(/[^\d.]/g, ''))
  return Number.isFinite(n) ? n : 0
}

/**
 * Every unit in the portfolio as a flat list of `{ property, building, unit,
 * sf }` rows — the shape every unit-wise surface reads.
 *
 * Every unit, every status. A list carrying availability alone meant a plaza
 * that had let well showed four cards out of forty and read as an empty
 * portfolio — the opposite of what a full plaza is evidence of. A let unit
 * also has the thing an empty one doesn't: a tenant, a trade and photographs
 * of the space in use, which is what a prospect weighing the unit next door is
 * actually looking for.
 *
 * `building` rides along because the unit link needs it — unit labels are
 * unique only within a building, so a deep link naming "101" alone is
 * ambiguous the moment a property has two.
 */
export function collectUnits(properties) {
  const rows = []
  for (const property of properties ?? []) {
    for (const building of getBuildings(property)) {
      for (const unit of getUnits(building)) {
        rows.push({ property, building, unit, sf: unitSF(unit.size) })
      }
    }
  }
  // Available first, then by size smallest-first within each status. Mixing
  // statuses into one size-ordered list would bury what is actually bookable
  // among what isn't; ordering by status keeps the list selling while the rest
  // stays browsable behind it.
  //
  // Not UNIT_STATUSES' own order, which is the legend's (available, leased,
  // coming-soon, sold). Here the axis is how close a unit is to being
  // takeable, so "coming soon" belongs directly behind "available".
  const ORDER = ['available', 'for-sale-with-tenant', 'coming-soon', 'under-contract', 'leased', 'sold']
  const rank = (status) => {
    const i = ORDER.indexOf(status)
    return i === -1 ? ORDER.length : i
  }
  return rows.sort((a, b) => rank(a.unit.status) - rank(b.unit.status) || a.sf - b.sf)
}

/** Every unit in a property, with where it sits. */
export const listUnits = (property) =>
  getBuildings(property).flatMap((building, buildingIndex) =>
    getUnits(building).map((unit) => ({ building, buildingIndex, unit, unitIndex: unit.index })),
  )

/**
 * A unit by its slugged building and unit labels, or null. A run since listed one
 * by one ("707-to-714") opens at its first unit, so links people saved still work.
 */
export const findUnitBySlugs = (property, buildingSlugValue, unitSlugValue) => {
  const inBuilding = listUnits(property).filter((u) => labelSlug(u.building.building) === buildingSlugValue)
  const named = (slug) => inBuilding.find((u) => labelSlug(u.unit.label) === slug)
  const firstOfRun = String(unitSlugValue ?? '').match(/^(\d+)-to-\d+$/)?.[1]
  return named(unitSlugValue) ?? (firstOfRun && named(firstOfRun)) ?? null
}

/**
 * The identity a whole-site unit binding resolves by: its building and unit
 * labels, trimmed and case-folded. reconcileSite() in siteModel.js claims
 * units under exactly this key, and rekeySiteBindings() below matches by it,
 * so "Building 6"/"605" and " building 6 "/"605" are one unit everywhere.
 */
export const siteUnitKey = (buildingLabel, unitLabel) => `${norm(buildingLabel)}::${norm(unitLabel)}`

/**
 * Re-points a whole-site model's bindings after units or buildings change
 * identity. Pure: returns a new siteModel, or the one it was given when
 * nothing pointed at an old identity.
 *
 * The data it edits, all in `detail.siteModel`, keyed by mesh name:
 *   unitBindings[mesh]     = { buildingLabel, unitLabel }
 *   buildingBindings[mesh] = buildingLabel
 * Labels match trimmed and case-insensitively (see siteUnitKey); written
 * labels are the new ones exactly as given.
 *
 * `changes` is one change or a list of them:
 *   { type: 'renameUnit', building, from, to }
 *       unit bindings on (building, from) now point at `to`.
 *   { type: 'removeUnit', building, unit }
 *       unit bindings on (building, unit) are dropped, and each mesh is bound
 *       to its building instead (unless it already has a building binding),
 *       so the shape stays part of the building rather than going dead.
 *   { type: 'renameBuilding', from, to }
 *       unit and building bindings on building `from` now name `to`.
 *
 * Every `building` and `from` names an identity as the bindings hold it now —
 * before any change in the list — and the whole list is applied in one pass.
 * That is what makes a swap work: 605→606 with 606→605 exchanges the two
 * units' shapes, where applying them one after the other would merge them.
 *
 * Callers guard collisions: renaming onto a label another unit keeps would
 * merge two units' shapes. rekeyForSave() below does; the API side (the
 * tracker merge) should mirror this function and that guard, so a relabel
 * from either end keeps the shape.
 */
export function rekeySiteBindings(siteModel, changes) {
  const list = (Array.isArray(changes) ? changes : [changes]).filter(Boolean)
  if (!siteModel || !list.length) return siteModel

  const unitRenames = new Map() // siteUnitKey(building, from) -> to
  const unitRemovals = new Set() // siteUnitKey(building, unit)
  const buildingRenames = new Map() // norm(from) -> to
  for (const change of list) {
    const to = String(change.to ?? '').trim()
    if (change.type === 'renameUnit' && to && norm(change.from) !== norm(to)) {
      unitRenames.set(siteUnitKey(change.building, change.from), to)
    } else if (change.type === 'removeUnit') {
      unitRemovals.add(siteUnitKey(change.building, change.unit))
    } else if (change.type === 'renameBuilding' && to && norm(change.from) !== norm(to)) {
      buildingRenames.set(norm(change.from), to)
    }
  }

  const unitBindings = siteModel.unitBindings ?? {}
  const buildingBindings = siteModel.buildingBindings ?? {}
  const nextUnits = { ...unitBindings }
  const nextBuildings = { ...buildingBindings }
  const renameBuilding = (label) => buildingRenames.get(norm(label)) ?? label
  let changed = false

  for (const [mesh, label] of Object.entries(buildingBindings)) {
    const next = renameBuilding(label)
    if (next === label) continue
    nextBuildings[mesh] = next
    changed = true
  }
  for (const [mesh, bind] of Object.entries(unitBindings)) {
    const key = siteUnitKey(bind?.buildingLabel, bind?.unitLabel)
    const buildingLabel = renameBuilding(bind?.buildingLabel)
    if (unitRemovals.has(key)) {
      delete nextUnits[mesh]
      if (!norm(nextBuildings[mesh])) nextBuildings[mesh] = buildingLabel
      changed = true
      continue
    }
    const unitLabel = unitRenames.get(key) ?? bind?.unitLabel
    if (unitLabel === bind?.unitLabel && buildingLabel === bind?.buildingLabel) continue
    nextUnits[mesh] = { ...bind, buildingLabel, unitLabel }
    changed = true
  }

  return changed ? { ...siteModel, unitBindings: nextUnits, buildingBindings: nextBuildings } : siteModel
}

/**
 * The building after changing one of its units.
 *
 * Matching to the 3D model is by label, so renaming a unit would otherwise
 * break its link: `301` → `301A` leaves whatever shape was linked to `301`
 * matching nothing. Two cases, both handled: a shape named `unit-301` was
 * linked by *name* (nothing stored — the match was implicit), or some other
 * shape had been *manually* bound to `301` (an explicit `bindings` entry).
 * Either way, whatever mesh resolves to the old label is re-pointed at the
 * new one. Shared by the property editor and the Units section, so a rename
 * from either keeps the link.
 *
 * This runs on every keystroke, so it re-points as the label is typed. A form
 * that re-keys once at save instead (markOriginalLabels/rekeyForSave below)
 * passes `{ rebind: false }`, so the bindings it hands rekeyForSave are still
 * the ones the form loaded with.
 */
export function applyUnitChange(building, index, next, { rebind = true } = {}) {
  const units = building.unitList ?? []
  const previous = units[index]
  const unitList = units.map((unit, i) => (i === index ? next : unit))
  const model = building.model ?? null

  const wasLabel = String(previous?.label ?? '').trim().toLowerCase()
  const nowLabel = String(next?.label ?? '').trim()
  if (!rebind || !model?.url || !wasLabel || !nowLabel || wasLabel === nowLabel.toLowerCase()) {
    return { ...building, unitList }
  }

  const bindings = model.bindings ?? {}
  const explicitMatch = Object.entries(bindings).find(([, label]) => String(label ?? '').trim().toLowerCase() === wasLabel)
  const meshName =
    explicitMatch?.[0] ?? (model.meshNames ?? []).find((name) => (meshUnitLabel(name) ?? '').toLowerCase() === wasLabel)

  return {
    ...building,
    unitList,
    model: meshName ? { ...model, bindings: { ...bindings, [meshName]: nowLabel } } : model,
  }
}

/* ── re-keying at save ─────────────────────────────────────────────────
 *
 * Labels are edited a keystroke at a time, so re-keying bindings as they are
 * typed walks through every intermediate label: "1001" → "100" → "1002"
 * lands on another unit's label on the way, and "Building 10" → "Building 1"
 * on another building's. Any rule applied per keystroke either merges two
 * units' shapes there or strands them. Re-keying once, from each row's label
 * when the form loaded to its label at save, has no intermediate states.
 *
 * Wiring, for the property editor (PropertyEditPage), the building editor
 * inside it (BuildingBlock) and the Units page (unitsStore):
 *   - when the record loads into the form:  detail = markOriginalLabels(detail)
 *   - unit edits:  applyUnitChange(building, i, next, { rebind: false })
 *   - when saving:  send rekeyForSave(detail), never the marked detail —
 *     rekeyForSave strips the markers, which must not be persisted.
 * Not wired yet: those three files are being changed in a parallel PR.
 */

const ORIGINAL_NAME = '_originalName'
const ORIGINAL_LABELS = '_originalLabels'
const ORIGINAL_LABEL = '_originalLabel'

const withBuildings = (detail, buildings) => ({
  ...detail,
  floorPlans: { ...(detail?.floorPlans ?? {}), buildings },
})

const countOf = (values, value) => values.filter((v) => norm(v) === norm(value)).length

/**
 * Stamps every building and unit with the label it had when the form loaded,
 * so rekeyForSave() can tell a rename from a new row. The markers ride along
 * through edits — rows are spread, not rebuilt — and a row added in the form
 * simply has none.
 */
export function markOriginalLabels(detail) {
  const buildings = detail?.floorPlans?.buildings
  if (!Array.isArray(buildings)) return detail
  return withBuildings(
    detail,
    buildings.map((building) => ({
      ...building,
      [ORIGINAL_NAME]: building.building ?? '',
      [ORIGINAL_LABELS]: (building.unitList ?? []).map((unit) => unit?.label ?? ''),
      ...(building.unitList
        ? { unitList: building.unitList.map((unit) => ({ ...unit, [ORIGINAL_LABEL]: unit?.label ?? '' })) }
        : {}),
    })),
  )
}

// One pass over a per-building model's bindings, from the labels the form
// loaded with to the ones it saves. A shape matched by name (`unit-605`) gets
// an explicit binding, since its name no longer says which unit it is.
function rekeyModelBindings(model, renames) {
  const target = new Map(renames.map(({ from, to }) => [norm(from), to]))
  const bindings = model.bindings ?? {}
  const next = {}
  for (const [mesh, label] of Object.entries(bindings)) next[mesh] = target.get(norm(label)) ?? label
  const explicit = new Set(Object.keys(bindings).map(norm))
  for (const mesh of model.meshNames ?? []) {
    const claimed = meshUnitLabel(mesh)
    if (claimed === null || explicit.has(norm(mesh)) || !target.has(norm(claimed))) continue
    next[mesh] = target.get(norm(claimed))
  }
  return next
}

/**
 * The detail to save: every binding re-keyed from the labels the form loaded
 * with (see markOriginalLabels) to the labels being saved, in one pass, and
 * the markers stripped. Covers `detail.siteModel` (unit and building
 * bindings) and each building's own `model.bindings`.
 *
 * Swaps work: 605↔606 exchanges the two units' shapes. Collisions move
 * nothing: a rename whose old label was shared, or whose new label another
 * row holds, leaves the bindings as they were — two rows sharing a label is
 * already flagged in the editor, and only one of them could hold a shape. A
 * row with no marker is new and has nothing to re-key. A removed row's
 * bindings are left alone: reconcileSite() shows those shapes as their
 * building, and restoring the unit re-links them.
 */
export function rekeyForSave(detail) {
  const buildings = detail?.floorPlans?.buildings
  if (!Array.isArray(buildings)) return detail

  const originalNames = buildings.filter((b) => ORIGINAL_NAME in b).map((b) => b[ORIGINAL_NAME])
  const finalNames = buildings.map((b) => b.building)
  const siteChanges = []

  const saved = buildings.map((building) => {
    const { [ORIGINAL_NAME]: originalName, [ORIGINAL_LABELS]: originalLabels = [], ...rest } = building
    const marked = originalName !== undefined
    const name = String(building.building ?? '').trim()

    if (
      marked &&
      norm(originalName) &&
      name &&
      norm(originalName) !== norm(name) &&
      countOf(originalNames, originalName) === 1 &&
      countOf(finalNames, name) === 1
    ) {
      siteChanges.push({ type: 'renameBuilding', from: originalName, to: name })
    }

    const finalLabels = (building.unitList ?? []).map((unit) => unit?.label)
    const renames = []
    for (const unit of building.unitList ?? []) {
      const from = unit?.[ORIGINAL_LABEL]
      const to = String(unit?.label ?? '').trim()
      if (from === undefined || !norm(from) || !to || norm(from) === norm(to)) continue
      if (countOf(originalLabels, from) !== 1 || countOf(finalLabels, to) !== 1) continue
      renames.push({ from, to })
      if (marked) siteChanges.push({ type: 'renameUnit', building: originalName, from, to })
    }

    const out = { ...rest }
    if (rest.unitList) out.unitList = rest.unitList.map(({ [ORIGINAL_LABEL]: _marker, ...unit }) => unit)
    if (renames.length && rest.model?.url) out.model = { ...rest.model, bindings: rekeyModelBindings(rest.model, renames) }
    return out
  })

  const out = withBuildings(detail, saved)
  if (!detail.siteModel || !siteChanges.length) return out
  return { ...out, siteModel: rekeySiteBindings(detail.siteModel, siteChanges) }
}

const buildingNumber = (b) => {
  const n = Number(b?.number ?? String(b?.building ?? '').match(/\d+/)?.[0])
  return Number.isFinite(n) ? n : null
}

/**
 * Free units near the open building, for the card of a unit nobody can take:
 * the open building's own first, then the other buildings by how close their
 * numbers are (9 and 11 before 3), which on these plazas is also how close
 * they stand. Buildings with no number come last, in plan order.
 * Returns `{ unit, buildingLabel }` items.
 */
export function rankNearbyAvailable(buildings = [], focused = null) {
  if (!focused) return []
  const base = buildingNumber(focused)
  const others = buildings
    .filter((b) => b !== focused && b.building !== focused.building)
    .map((b, order) => {
      const n = buildingNumber(b)
      return { b, distance: base != null && n != null ? Math.abs(n - base) : 1000 + order }
    })
    .sort((a, z) => a.distance - z.distance)
    .map(({ b }) => b)
  return [focused, ...others].flatMap((b) =>
    getUnits(b)
      .filter((u) => (u.status || 'available') === 'available')
      .map((u) => ({ unit: u, buildingLabel: b.building })),
  )
}

/** A unit of 5,000 SF or more, most of a building: its mark is drawn larger on the plans. */
export const hasLargeMark = (unit) => Number(String(unit?.size ?? '').replace(/[^\d.]/g, '')) >= 5000
