/**
 * Geometry for the info page's 2D plan (BuildingPlan2D).
 *
 * The plan is drawn as SVG from the site model's own shapes rather than through
 * the 3D viewer: it never moves, it needs room inside each unit for the number,
 * size and tenant, and it should not wait on WebGL. Points are the model's
 * top-down footprint — world X across, world Z down, the same way the viewer's
 * plan view looks at it — and the whole building is turned so its long side runs
 * top to bottom, which is what lets a terrace of narrow units fill a tall frame
 * with boxes wide enough to read.
 */

const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

/** Convex hull, counter-clockwise (monotone chain). Duplicates and interior points dropped. */
export function convexHull(points) {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (pts.length < 3) return pts
  const lower = []
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop()
    lower.push(p)
  }
  const upper = []
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop()
    upper.push(p)
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1))
}

const rotate = ([x, y], r) => [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)]

function bounds(points) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of points) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY }
}

/**
 * The direction of the building's long side, in radians: from the smallest
 * rectangle around its outline, which for a rectangular footprint lies along one
 * of the outline's own edges.
 */
function longAxis(hull) {
  let best = null
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]
    const b = hull[(i + 1) % hull.length]
    const theta = Math.atan2(b[1] - a[1], b[0] - a[0])
    const box = bounds(hull.map((p) => rotate(p, -theta)))
    const area = box.w * box.h
    if (!best || area < best.area - 1e-9) best = { area, theta, alongIsLong: box.w >= box.h }
  }
  if (!best) return Math.PI / 2
  return best.alongIsLong ? best.theta : best.theta + Math.PI / 2
}

/** Into (-π/2, π/2]: the smaller of the two turns that make an axis vertical. */
function smallestTurn(r) {
  let t = r % Math.PI
  if (t > Math.PI / 2) t -= Math.PI
  if (t <= -Math.PI / 2) t += Math.PI
  return t
}

/**
 * The building's floors, lowest first, each a list of the shapes given
 * (`{ low, high }`). A shape is on the next floor up when it starts at or above
 * the ceiling of the lowest one left; most buildings come back as one floor.
 */
export function splitFloors(shapes = []) {
  const floors = []
  let rest = [...shapes].sort((a, b) => a.low - b.low)
  while (rest.length) {
    const { low, high } = rest[0]
    const ceiling = high - (high - low) * 0.1
    const floor = rest.filter((s) => s.low < ceiling || s.low === low)
    floors.push(floor)
    rest = rest.filter((s) => !floor.includes(s))
  }
  return floors
}

const FLOOR_NAMES = ['Ground floor', 'Second floor', 'Third floor']

/** What visitors read for a floor, counted from 0 at the ground. */
export const floorName = (floor) => FLOOR_NAMES[floor] ?? `Floor ${floor + 1}`

/** One suite can be two bays with somebody else's between them; those stay apart. */
function touching(groups) {
  const out = []
  for (const group of groups) {
    let merged = { ...group, box: bounds(group.points) }
    for (let i = 0; i < out.length; ) {
      const a = out[i].box
      const b = merged.box
      const slack = Math.min(a.w, a.h, b.w, b.h) * 0.25
      const apart =
        out[i].index !== merged.index ||
        a.minX > b.maxX + slack || b.minX > a.maxX + slack || a.minY > b.maxY + slack || b.minY > a.maxY + slack
      if (apart) {
        i += 1
        continue
      }
      const points = [...out[i].points, ...merged.points]
      merged = { ...merged, points, box: bounds(points) }
      out.splice(i, 1)
      i = 0
    }
    out.push(merged)
  }
  return out
}

/**
 * Lay a building out for drawing.
 *
 * `shapes` — `{ index, kind, points: [[x, y], ...] }`, any number per index (a
 * unit modelled as several blocks); blocks that touch become one outline.
 * Returns `{ width, height, rotation, shapes: [{ index, kind, polygon, box }] }` in
 * plan units, with the drawing moved to the origin and `pad` around it, or null
 * when there is nothing to draw.
 */
export function layoutPlan(shapes = [], { pad } = {}) {
  const drawn = shapes.filter((s) => s.points?.length)
  if (!drawn.length) return null

  const all = convexHull(drawn.flatMap((s) => s.points))
  const rotation = smallestTurn(Math.PI / 2 - longAxis(all))

  // Turned first, so "touching" is judged square to the building.
  const turned = touching(drawn.map(({ index, kind, points }) => ({ index, kind, points: points.map((p) => rotate(p, rotation)) }))).map(
    (g) => ({ ...g, polygon: convexHull(g.points) }),
  )
  const whole = bounds(turned.flatMap((g) => g.polygon))
  const margin = pad ?? Math.max(whole.w, whole.h) * 0.02
  const shift = ([x, y]) => [x - whole.minX + margin, y - whole.minY + margin]

  return {
    width: whole.w + margin * 2,
    height: whole.h + margin * 2,
    rotation,
    shapes: turned.map(({ index, kind, polygon }) => {
      const moved = polygon.map(shift)
      const b = bounds(moved)
      return { index, kind, polygon: moved, box: { x: b.minX, y: b.minY, w: b.w, h: b.h } }
    }),
  }
}

/**
 * What a unit's box has room for, from its size on screen in CSS pixels:
 * `full` — tenant on top, number and size beneath; `row` — all three on one line
 * in a wide, short box; `compact` — number and size; `number` — the number alone.
 */
export function labelMode(w, h) {
  if (w >= 72 && h >= 40) return 'full'
  if (w >= 130 && h >= 26) return 'row'
  if (w >= 56 && h >= 34) return 'compact'
  return 'number'
}
