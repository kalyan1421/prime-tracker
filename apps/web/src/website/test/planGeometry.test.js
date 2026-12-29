// The info page's 2D plan: unit outlines from the site model, turned so the
// building's long side runs top to bottom, at one fixed size.
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { convexHull, layoutPlan, labelMode, splitFloors } from '../lib/planGeometry.js'

const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps

/** A w x h rectangle centred on (cx, cy), turned by `deg`. */
function rect(cx, cy, w, h, deg) {
  const r = (deg * Math.PI) / 180
  return [
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2],
  ].map(([x, y]) => [cx + x * Math.cos(r) - y * Math.sin(r), cy + x * Math.sin(r) + y * Math.cos(r)])
}

test('convexHull keeps the outline and drops interior and duplicate points', () => {
  const hull = convexHull([[0, 0], [4, 0], [4, 2], [0, 2], [2, 1], [1, 1], [4, 0]])
  assert.equal(hull.length, 4)
  for (const p of [[0, 0], [4, 0], [4, 2], [0, 2]]) assert.ok(hull.some((q) => q[0] === p[0] && q[1] === p[1]))
})

test('a diagonal building is turned so its long side is vertical', () => {
  // A 40 x 10 strip of four 10 x 10 units, laid at 25 degrees like Building 6.
  const shapes = [0, 1, 2, 3].map((i) => {
    const along = -15 + i * 10
    const r = (25 * Math.PI) / 180
    return { index: i, kind: 'unit', points: rect(100 + along * Math.cos(r), 50 + along * Math.sin(r), 10, 10, 25) }
  })
  const plan = layoutPlan(shapes, { pad: 0 })
  assert.ok(near(plan.width, 10, 1e-3), `width ${plan.width}`)
  assert.ok(near(plan.height, 40, 1e-3), `height ${plan.height}`)
  // Units stay in order along the length, each a 10 x 10 box.
  const boxes = plan.shapes.map((s) => s.box)
  for (const b of boxes) assert.ok(near(b.w, 10, 1e-3) && near(b.h, 10, 1e-3))
  const ys = boxes.map((b) => b.y)
  assert.ok(ys.every((y, i) => i === 0 || Math.abs(y - ys[i - 1]) > 9), 'stacked, not overlapping')
})

test('the plan is moved to the origin with the requested padding', () => {
  const plan = layoutPlan([{ index: 0, kind: 'unit', points: rect(500, 500, 4, 20, 0) }], { pad: 1 })
  assert.ok(near(plan.width, 6, 1e-6) && near(plan.height, 22, 1e-6))
  const xs = plan.shapes[0].polygon.map((p) => p[0])
  assert.ok(near(Math.min(...xs), 1))
})

test('the turn picks the smaller rotation, so an already-vertical building is left as it is', () => {
  const plan = layoutPlan([{ index: 0, kind: 'unit', points: rect(0, 0, 4, 20, 0) }], { pad: 0 })
  assert.ok(near(plan.rotation, 0, 1e-9) || near(Math.abs(plan.rotation), Math.PI, 1e-9))
})

test('several shapes of one unit are merged into one outline', () => {
  const plan = layoutPlan(
    [
      { index: 7, kind: 'unit', points: rect(0, 0, 10, 5, 0) },
      { index: 7, kind: 'unit', points: rect(0, 5, 10, 5, 0) },
    ],
    { pad: 0 },
  )
  assert.equal(plan.shapes.length, 1)
  assert.ok(near(plan.shapes[0].box.w * plan.shapes[0].box.h, 100, 1e-6))
})

test('no shapes, no plan', () => {
  assert.equal(layoutPlan([]), null)
})

test('labelMode fits what the box can hold', () => {
  assert.equal(labelMode(140, 70), 'full') // tenant on top, number and size below
  assert.equal(labelMode(89, 45), 'full') // a Building 6 unit on desktop: room for all three lines
  assert.equal(labelMode(160, 36), 'row') // one line: number, tenant, size
  assert.equal(labelMode(70, 44), 'compact') // number and size
  assert.equal(labelMode(30, 20), 'number')
})

test('two bays of one suite with another suite between them are drawn apart', () => {
  const bay = (index, x) => ({ index, kind: 'unit', points: rect(x, 0, 4, 20, 0) })
  assert.equal(layoutPlan([bay(0, 0), bay(1, 4), bay(0, 8)], { pad: 0 }).shapes.length, 3)
  assert.equal(layoutPlan([bay(0, 0), bay(0, 4), bay(1, 8)], { pad: 0 }).shapes.length, 2)
})

test('splitFloors puts upstairs units on a floor of their own', () => {
  const at = (name, low, high) => ({ name, low, high })
  const floors = splitFloors([at('1201', 0, 3.95), at('1209', 3.95, 7.9), at('1202', 0.1, 3.95), at('1210', 3.95, 7.9)])
  assert.deepEqual(floors.map((f) => f.map((s) => s.name)), [['1201', '1202'], ['1209', '1210']])
  assert.equal(splitFloors([at('a', 0, 4), at('b', 0.5, 9)]).length, 1)
  assert.deepEqual(splitFloors([]), [])
})
