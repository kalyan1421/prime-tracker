import { Component, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Html, OrbitControls, OrthographicCamera, PerspectiveCamera, useGLTF, useProgress } from '@react-three/drei'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'
import { splitFloors } from '../../lib/planGeometry'
import { BUILDING_HEX, ROAD_HEX, SCENERY_HEX, planTag, unitStatusMeta, unitTag } from '../../lib/unitStatus'
import { logoGround } from '../UnitTags'
import { LAYER_HEX, siteLayer } from '../../lib/siteLayers'
import { bearingLabel, formatArea, formatBytes, formatUnitLabel, groupBySharedVertices, hasLargeMark, meshUnitLabel, unitsByMeshName } from '../../lib/units'
import { sized } from '../../lib/images'
import { useModelFile } from '../../lib/modelFile'
import { prefersReducedMotion } from '../../lib/webgl'
import { reportError } from '../../lib/reportError'
import { useTheme } from '../../context/ThemeContext'

// This whole module lands in its own lazy chunk — three + fiber + drei is
// ~600KB gzipped and must never touch the main bundle. Nothing here is
// imported statically by anything a first paint depends on.

const ISO_AZIMUTH = Math.PI / 4
const ISO_POLAR = THREE.MathUtils.degToRad(58)

// Must not start with the unit prefix, or the merged block would be mistaken
// for a leasable unit and turn up in the admin's unmatched list.
const MERGED_SCENERY = 'merged-scenery'

// What a building drops back to once the visitor has drilled into a
// different one. Dark enough to read as context rather than content,
// light enough that the site's shape is still legible.
// What everything outside the open building recedes to, per theme. It was one
// dark slate at 32% opacity, which over the dark page came out within a few
// shades of the page itself — the whole context read as black boxes, and the
// ground beneath them as a black void. Lighter on the dark theme and darker on
// the light one, so the context stays a ghost of the site rather than a hole in
// it.
const FOCUS_DIM = {
  dark: { hex: '#8a98a3', opacity: 0.4 },
  light: { hex: '#5d6a74', opacity: 0.3 },
}

// A shared constant, not a `= []` default. A fresh literal per render would
// change identity every time, and selection identity is what the material and
// framing effects key on — they would re-run on every render of any caller
// that does not pass a selection at all, which is the admin.
const NO_SELECTION = []

// How far a press may travel and still count as a tap that engages the
// viewer, in CSS pixels — under a finger's natural wobble, well short of a
// deliberate swipe.
const TAP_SLOP = 10

// Decoders for compressed models, both served from this origin — the CSP
// allows no third-party script or WASM host, and drei's defaults reach for
// one (gstatic) for Draco. Meshopt is three's own build, with its WASM inlined
// in the module: drei's bundled copy is older and cannot read the newer
// bitstream gltf-transform writes by default.
const DRACO_PATH = '/draco/'
const withMeshopt = (loader) => loader.setMeshoptDecoder(MeshoptDecoder)

/**
 * A plain float copy of a vertex attribute.
 *
 * `.clone()` is wrong twice over for what mergeScenery() does with it. On an
 * interleaved attribute — which meshopt and many exporters emit — it logs a
 * warning per call, 500-odd on Centro alone. And on a quantized one
 * (normalized int16, which gltf-transform writes) the copy keeps the integer
 * type, so baking world transforms into it clamps every vertex outside the
 * unit cube. Reading through getComponent() de-interleaves and de-quantizes
 * in one pass.
 */
function floatCopy(attribute) {
  if (!attribute.isInterleavedBufferAttribute && !attribute.normalized && attribute.array instanceof Float32Array) {
    return attribute.clone()
  }
  const { count, itemSize } = attribute
  const array = new Float32Array(count * itemSize)
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < itemSize; k++) array[i * itemSize + k] = attribute.getComponent(i, k)
  }
  return new THREE.BufferAttribute(array, itemSize)
}

/**
 * Collapses every non-unit mesh into a single geometry sharing one material.
 *
 * A site model carries far more scenery than units — parking bays, kerbs,
 * roads, landscaping — and because status colour is per-unit, every mesh
 * otherwise needs its own material and therefore its own draw call. Several
 * hundred draw calls of static ground is the difference between an orbit that
 * glides and one that stutters, and none of that geometry is interactive.
 *
 * Only meshes named `unit-*` stay individually addressable. That partition is
 * by *name*, not by whether the name resolved to a unit, so an unmatched
 * `unit-311` survives for the admin to bind and merging never has to re-run
 * when unit data changes.
 *
 * Returns null on any problem; the caller then keeps the scene as it was. A
 * merge that fails should cost performance, never correctness.
 */
function mergeScenery(meshes) {
  const scratch = []
  try {
    for (const mesh of meshes) {
      const source = mesh.geometry
      const position = source?.getAttribute('position')
      if (!position) return null

      // Rebuilt with only position and normal: models in the wild carry
      // inconsistent attribute sets (some meshes with UVs, some without) and
      // mergeGeometries refuses to merge those. Nothing here is textured, so
      // there is nothing to lose.
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', floatCopy(position))
      const normal = source.getAttribute('normal')
      if (normal) geometry.setAttribute('normal', floatCopy(normal))
      if (source.index) geometry.setIndex(source.index.clone())
      geometry.applyMatrix4(mesh.matrixWorld)
      if (!normal) geometry.computeVertexNormals()
      scratch.push(geometry)
    }

    // mergeGeometries needs every input to agree on being indexed or not.
    const allIndexed = scratch.every((geometry) => geometry.index)
    const prepared = allIndexed ? scratch : scratch.map((g) => (g.index ? g.toNonIndexed() : g))
    const merged = mergeGeometries(prepared, false)

    for (const geometry of prepared) if (geometry !== merged) geometry.dispose()
    if (!merged) return null

    // Same two-sided/flat-shaded treatment as the addressable meshes
    // below — the merged scenery is drawn from the same inconsistently
    // wound geometry, so without it the ground and kerbs tear open in
    // exactly the same way.
    const mesh = new THREE.Mesh(
      merged,
      new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, flatShading: true }),
    )
    mesh.name = MERGED_SCENERY
    mesh.matrixAutoUpdate = false
    return mesh
  } catch {
    for (const geometry of scratch) geometry.dispose()
    return null
  }
}

/**
 * The outer outline of a floor, as triangles — its holes closed.
 *
 * A floor here can have openings in it that no wall surrounds (a shaft, a
 * stairwell). Copying the floor's own triangles up to make a roof copies those
 * openings too, and from above each one is a dark slot in a roof that should be
 * whole. So the roof is built from the boundary instead: every edge used by one
 * triangle only, traced into loops, the biggest loop being the outline, then
 * triangulated on its own.
 *
 * Null when the boundary is not made of simple loops (a vertex shared by two
 * of them), where the caller keeps the floor's triangles as they are.
 */
function outlineTriangles(floor, [u, v]) {
  const key = (p) => `${p.getComponent(u).toFixed(3)}|${p.getComponent(v).toFixed(3)}`
  const at = new Map()
  const counts = new Map()
  const edge = (p, q) => {
    const kp = key(p)
    const kq = key(q)
    at.set(kp, p)
    at.set(kq, q)
    const id = kp < kq ? `${kp}>${kq}` : `${kq}>${kp}`
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  for (const t of floor) {
    edge(t.a, t.b)
    edge(t.b, t.c)
    edge(t.c, t.a)
  }

  const next = new Map()
  for (const [id, n] of counts) {
    if (n !== 1) continue
    const [kp, kq] = id.split('>')
    next.set(kp, [...(next.get(kp) ?? []), kq])
    next.set(kq, [...(next.get(kq) ?? []), kp])
  }
  if (!next.size || [...next.values()].some((around) => around.length !== 2)) return null

  const seen = new Set()
  let outline = null
  let largest = 0
  for (const start of next.keys()) {
    if (seen.has(start)) continue
    const loop = []
    let previous = null
    let current = start
    while (current && !seen.has(current)) {
      seen.add(current)
      loop.push(current)
      const [first, second] = next.get(current)
      const step = first !== previous ? first : second
      previous = current
      current = step
    }
    let twice = 0
    for (let i = 0; i < loop.length; i++) {
      const p = at.get(loop[i])
      const q = at.get(loop[(i + 1) % loop.length])
      twice += p.getComponent(u) * q.getComponent(v) - q.getComponent(u) * p.getComponent(v)
    }
    if (Math.abs(twice) > largest) {
      largest = Math.abs(twice)
      outline = loop
    }
  }
  if (!outline || outline.length < 3) return null

  const contour = outline.map((k) => new THREE.Vector2(at.get(k).getComponent(u), at.get(k).getComponent(v)))
  const faces = THREE.ShapeUtils.triangulateShape(contour, [])
  if (!faces.length) return null
  return faces.map(([i, j, k]) => ({ a: at.get(outline[i]), b: at.get(outline[j]), c: at.get(outline[k]) }))
}

/**
 * A roof for a shape that has none.
 *
 * Some of the site model's buildings arrive as a floor and walls and nothing
 * above them — Building 10 has four. Seen from above they are open boxes, and
 * what shows through the opening is the dimmed ground, which is the black box.
 * The roof is rebuilt from the floor: each downward-facing triangle copied up to
 * the top of the walls and turned over. A massing model's roof is its floor
 * outline, so this is the shape the modeller left out rather than a guess.
 *
 * Returns a new geometry, never touching the given one — it is shared with
 * useGLTF's cache — or null when the shape already has a roof.
 */
function capOpenTop(geometry, upAxis) {
  const position = geometry?.getAttribute('position')
  if (!position) return null
  const index = geometry.index
  const count = index ? index.count : position.count
  const vertexAt = (n) => (index ? index.getX(n) : n)

  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  const c = new THREE.Vector3()
  const normal = new THREE.Vector3()
  const triangles = []
  let top = -Infinity
  let bottom = Infinity
  for (let n = 0; n < count; n += 3) {
    a.fromBufferAttribute(position, vertexAt(n))
    b.fromBufferAttribute(position, vertexAt(n + 1))
    c.fromBufferAttribute(position, vertexAt(n + 2))
    normal.crossVectors(b.clone().sub(a), c.clone().sub(a))
    const area = normal.length() / 2
    const along = area > 0 ? normal.getComponent(upAxis) / (2 * area) : 0
    const height = (a.getComponent(upAxis) + b.getComponent(upAxis) + c.getComponent(upAxis)) / 3
    top = Math.max(top, a.getComponent(upAxis), b.getComponent(upAxis), c.getComponent(upAxis))
    bottom = Math.min(bottom, a.getComponent(upAxis), b.getComponent(upAxis), c.getComponent(upAxis))
    triangles.push({ a: a.clone(), b: b.clone(), c: c.clone(), area, along, height })
  }
  if (!(top > bottom)) return null

  // Floor: faces looking down in the lower half. Roof: anything facing up, or a
  // downward face up in the top half (a roof wound the wrong way round — drawn
  // regardless, as both sides are).
  const middle = (top + bottom) / 2
  let floorArea = 0
  let roofArea = 0
  const floor = []
  for (const t of triangles) {
    if (t.along > 0.7 || (t.along < -0.7 && t.height > middle)) roofArea += t.area
    else if (t.along < -0.7) {
      floorArea += t.area
      floor.push(t)
    }
  }
  if (!floor.length || roofArea > floorArea * 0.15) return null

  const plan = [0, 1, 2].filter((axis) => axis !== upAxis)
  const roof = outlineTriangles(floor, plan) ?? floor
  const out = new Float32Array((triangles.length + roof.length) * 9)
  let o = 0
  const put = (v) => {
    out[o++] = v.x
    out[o++] = v.y
    out[o++] = v.z
  }
  for (const t of triangles) {
    put(t.a)
    put(t.b)
    put(t.c)
  }
  for (const t of roof) {
    // Raised to the top of the walls, second and third corners swapped so the
    // face looks up.
    const up = (v) => v.clone().setComponent(upAxis, top)
    put(up(t.a))
    put(up(t.c))
    put(up(t.b))
  }
  const capped = new THREE.BufferGeometry()
  capped.setAttribute('position', new THREE.BufferAttribute(out, 3))
  capped.computeBoundingBox()
  capped.computeBoundingSphere()
  return capped
}

/**
 * Which way each unit of a whole-site model looks out, as a compass bearing.
 *
 * Out of its own building, not out of the site: measured against the centre of
 * the whole model every unit "faces" the same few directions as its neighbours
 * and none of them mean anything. Against its building, a unit on one side of a
 * two-row block sits on one side of the footprint's short axis and faces that
 * way. A unit in a single row has no side — it sits on the axis — and gets no
 * answer, rather than one made up.
 *
 * Measured in the model's own frame, with the admin's orientation briefly
 * undone, because the building's short side is a fact about the building; the
 * turn is then taken off the bearing so it reads against true north.
 */
function siteFacings(meshes, unitByMesh) {
  const turn = meshes.root.rotation.y
  meshes.root.rotation.y = 0
  meshes.root.updateMatrixWorld(true)

  const own = new Map()
  const blocks = new Map()
  const blockOf = new Map()
  for (const [name, entry] of unitByMesh) {
    if (entry.buildingIndex == null) continue
    const mesh = meshes.list.find((m) => m.name === name)
    if (!mesh) continue
    const box = new THREE.Box3().setFromObject(mesh)
    const block = blocks.get(entry.buildingIndex)
    if (block) block.union(box)
    else blocks.set(entry.buildingIndex, box.clone())
    if (entry.kind !== 'unit') continue
    const mine = own.get(entry.index)
    if (mine) mine.union(box)
    else own.set(entry.index, box.clone())
    blockOf.set(entry.index, entry.buildingIndex)
  }

  meshes.root.rotation.y = turn
  meshes.root.updateMatrixWorld(true)

  const facings = new Map()
  const size = new THREE.Vector3()
  const centre = new THREE.Vector3()
  const here = new THREE.Vector3()
  for (const [index, box] of own) {
    const block = blocks.get(blockOf.get(index))
    block.getSize(size)
    block.getCenter(centre)
    box.getCenter(here)
    const across = size.x < size.z ? 'x' : 'z'
    const offset = here[across] - centre[across]
    // Within a fifth of the short side of the middle is no side at all.
    if (!(size[across] > 0) || Math.abs(offset) < size[across] * 0.18) continue
    // The model's own axes, before the turn: +x east, +z south, -z north.
    const bearing = across === 'x' ? (offset > 0 ? 90 : 270) : offset > 0 ? 180 : 0
    facings.set(index, (bearing - THREE.MathUtils.radToDeg(turn) + 360) % 360)
  }
  return facings
}

/**
 * Moves `point` across the ground to the middle of `mesh` where it passes
 * closest. Worked on the triangles themselves: a straight road is a few very long
 * ones, whose centres can be hundreds of metres from the stretch being looked at.
 */
function nearestSurface(mesh, point) {
  const position = mesh.geometry?.getAttribute('position')
  if (!position) return
  const index = mesh.geometry.index
  const count = index ? index.count : position.count
  const flat = (n) => new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(n) : n).applyMatrix4(mesh.matrixWorld).setY(0)
  const faces = []
  for (let n = 0; n + 2 < count; n += 3) {
    const face = new THREE.Triangle(flat(n), flat(n + 1), flat(n + 2))
    if (face.getArea() > 1e-6) faces.push(face)
  }
  const from = new THREE.Vector3(point.x, 0, point.z)
  const spot = new THREE.Vector3()
  const near = new THREE.Vector3()
  let distance = Infinity
  for (const face of faces) {
    face.closestPointToPoint(from, spot)
    if (spot.distanceTo(from) < distance) {
      distance = spot.distanceTo(from)
      near.copy(spot)
    }
  }
  if (!Number.isFinite(distance)) return
  // That is the kerb. Walk on across the road and come back half way.
  const step = near.clone().sub(from)
  if (step.length() > 1e-6) {
    step.setLength(distance / 150)
    const on = (at) => faces.some((face) => face.containsPoint(at))
    const at = near.clone().addScaledVector(step, 1)
    let steps = 0
    while (steps < 150 && on(at)) {
      at.add(step)
      steps += 1
    }
    near.addScaledVector(step, steps / 2)
  }
  point.x = near.x
  point.z = near.z
}

/* ── model ─────────────────────────────────────────────────────────────── */

function Model({ url, units, bindings, siteEntries, dark, focusMeshes, isolateFocus, floor, labelKinds, rotation, selected, hoveredName, statusFilter, showLabels, compass, flaggedMeshes, onHover, onSelect, onMeshClick, onReady, onFrames, onFacings, onFloors }) {
  const { scene } = useGLTF(url, DRACO_PATH, false, withMeshopt)
  const invalidate = useThree((state) => state.invalidate)

  // Read as a boolean rather than taking the camera itself: this only decides
  // how labels are sized, and subscribing to the camera object would re-render
  // the whole model on any camera change.
  const isOrthographic = useThree((state) => state.camera.isOrthographicCamera === true)

  // Binding needs every shape to stay individually addressable; visitors need
  // the opposite. Derived as a boolean rather than depending on the callback
  // itself, whose identity changes on every arm/disarm and would rebuild the
  // whole scene graph mid-flow.
  const bindingMode = Boolean(onMeshClick)

  // Cloned because useGLTF caches the source scene globally — mutating it
  // would leak this building's status colours into every other viewer.
  const meshes = useMemo(() => {
    const root = scene.clone(true)
    root.updateMatrixWorld(true)

    // A mesh is addressable if it claims a unit by name *or* an admin has bound
    // it to one. The binding half is what makes converter output work at all:
    // those files name every object `Node1`, `Node2`… so no mesh can claim a
    // unit by name, and without this every one of them would be swept into the
    // merged scenery below — where it has no material of its own, cannot be
    // raycast, and so renders grey and ignores clicks. Binding then appeared to
    // work in the admin (which skips merging) and silently do nothing for
    // visitors, which is exactly backwards.
    const bound = new Set(Object.keys(bindings ?? {}).map((name) => name.trim().toLowerCase()))
    // Whole-site models resolve addressability against `siteEntries` (built
    // by reconcileSite()/toViewerEntries() in siteModel.js) instead of the
    // per-building unit-name convention — those exports have no naming
    // convention at all, only explicit admin bindings.
    const siteMeshNames = siteEntries ? new Set(siteEntries.map((entry) => entry.meshName)) : null
    const roadNames = new Set((siteEntries ?? []).filter((entry) => entry.kind === 'road').map((entry) => entry.meshName))
    const isAddressable = siteMeshNames
      ? (mesh) => siteMeshNames.has(mesh.name)
      : (mesh) => meshUnitLabel(mesh.name) !== null || bound.has(String(mesh.name ?? '').trim().toLowerCase())

    const unitMeshes = []
    const sceneryMeshes = []
    // Grass, asphalt, kerbs and the like, each already one mesh of its own.
    // Kept out of the merge so each can have its own colour — see siteLayers.js.
    const layerMeshes = []
    // Geometry made here — roofs — which nothing else will free.
    const capped = []
    root.traverse((object) => {
      if (!object.isMesh) return
      ;(isAddressable(object) ? unitMeshes : siteLayer(object.name) ? layerMeshes : sceneryMeshes).push(object)
    })

    // Bounds are recomputed from the actual vertex data before anything reads
    // them. GLTFLoader does not measure the geometry — it copies the bounding
    // box straight from each accessor's declared `min`/`max`, and the client's
    // CAD converter writes those in the *pre-conversion* Z-up space while
    // exporting the vertices already rotated to Y-up. Every reader downstream
    // (orientation detection, camera framing, per-unit focus, label placement)
    // would otherwise be working from a box that describes a model this file
    // does not contain: the site reads as 1678 x 2100 x 120 when it is really
    // 1678 x 120 x 2100, which tips the building onto its edge and aims the
    // camera at empty space.
    //
    // Geometry is shared with useGLTF's cached scene (clone does not copy it),
    // so this repairs the cache too — which is what we want, and is idempotent.
    for (const mesh of [...unitMeshes, ...layerMeshes, ...sceneryMeshes]) {
      mesh.geometry?.computeBoundingBox()
      mesh.geometry?.computeBoundingSphere()
    }

    // Orientation. These are massing models — a footprint pushed straight up —
    // so the extrusion axis is the one whose extent is far shorter than either
    // of the other two, and the model sits on it at zero. Which axis that is
    // varies by exporter: the same converter emits Z-up for some files and
    // Y-up for others, and writes no orientation hint either way. A model that
    // does not match this shape is left alone and assumed Y-up.
    const box = new THREE.Box3().setFromObject(root)
    const size = box.getSize(new THREE.Vector3())
    const extent = [size.x, size.y, size.z]
    const shortest = extent.indexOf(Math.min(...extent))
    const flanking = [0, 1, 2].filter((axis) => axis !== shortest)
    const isExtrusion =
      extent[shortest] > 0 &&
      extent[shortest] < Math.min(extent[flanking[0]], extent[flanking[1]]) / 2 &&
      Math.abs(box.min.getComponent(shortest)) < extent[shortest] * 0.05

    // Only a genuine Z-up file gets rotated. Rotating one that is already Y-up
    // is what stands the building on its edge.
    const upAxis = isExtrusion ? shortest : 1

    // Whole-site models only: two repairs to what the tagging handed us.
    if (siteMeshNames) {
      // A shape that is most of the model is the ground, however it was tagged.
      // Centro Plaza's Building 2 carries the slab under the whole plot, which
      // painted the ground in the building colour, answered every tap on the
      // ground with "Building 2", and made that building's fly-to frame the
      // entire site. Set back among the scenery — merged, grey, not
      // addressable — it is what it looks like. Measured from the geometry
      // rather than listed by name, so it holds for the next export too.
      const modelRadius = box.getBoundingSphere(new THREE.Sphere()).radius
      for (let i = unitMeshes.length - 1; i >= 0; i--) {
        const mesh = unitMeshes[i]
        // A road is as long as the site it runs through. That is no mistake.
        if (roadNames.has(mesh.name)) continue
        const sphere = mesh.geometry?.boundingSphere?.clone().applyMatrix4(mesh.matrixWorld)
        if (sphere && sphere.radius > modelRadius * OVERSIZE_SHARE) {
          unitMeshes.splice(i, 1)
          sceneryMeshes.push(mesh)
        }
      }
      // And a roof for any building the modeller left open. See capOpenTop.
      for (const mesh of unitMeshes) {
        if (roadNames.has(mesh.name)) continue
        const roofed = capOpenTop(mesh.geometry, upAxis)
        if (roofed) {
          mesh.geometry = roofed
          capped.push(roofed)
        }
      }
    }
    const zUp = upAxis === 2
    const planAxes = [0, 1, 2].filter((axis) => axis !== upAxis)

    // Blocks. A unit arrives as a dozen loose wall panels, so tapping has to
    // resolve to the whole connected block or it would tag a sliver of wall.
    // Keyed on the two *plan* axes — keying on the extrusion axis instead
    // collapses the model, since every wall in the building spans the same
    // floor-to-roof range and so shares a key with every other wall.
    //
    // Admin tagging only. Nothing a visitor does reads the blocks, and
    // building them walks every vertex of the scenery into a string key —
    // the single largest cost of opening the model on a phone.
    const [planA, planB] = planAxes.map((axis) => 'xyz'[axis])
    const siteArea = extent[planAxes[0]] * extent[planAxes[1]]
    // A slab covering most of the site — the ground plane, a podium roof —
    // touches every unit and would fuse the whole model into one block.
    // Measured by footprint rather than proxied by vertex count, so a unit's
    // own floor and ceiling still join their block and light up with it.
    const SPAN_FRACTION = 0.6
    const grouped = []
    for (const mesh of bindingMode ? sceneryMeshes : []) {
      const position = mesh.geometry?.getAttribute('position')
      if (!position) continue
      const keys = new Set()
      const v = new THREE.Vector3()
      let minA = Infinity
      let maxA = -Infinity
      let minB = Infinity
      let maxB = -Infinity
      for (let i = 0; i < position.count; i++) {
        v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld)
        const a = v[planA]
        const b = v[planB]
        if (a < minA) minA = a
        if (a > maxA) maxA = a
        if (b < minB) minB = b
        if (b > maxB) maxB = b
        keys.add(`${a.toFixed(2)}|${b.toFixed(2)}`)
      }
      if (siteArea > 0 && (maxA - minA) * (maxB - minB) > siteArea * SPAN_FRACTION) continue
      grouped.push({ name: mesh.name, keys })
    }
    const groupOf = groupBySharedVertices(grouped)
    const membersOf = new Map()
    for (const [name, gid] of groupOf) {
      if (!membersOf.has(gid)) membersOf.set(gid, [])
      membersOf.get(gid).push(name)
    }

    // Merging collapses the scenery into one object, which is right for a
    // visitor (one draw call instead of hundreds) and fatal while binding —
    // the individual shapes stop existing, so there is nothing left to click.
    const merged = !bindingMode && sceneryMeshes.length > 1 ? mergeScenery(sceneryMeshes) : null
    if (merged) {
      for (const mesh of sceneryMeshes) mesh.removeFromParent()
      root.add(merged)
    }

    // Applied to a wrapper, never to `root` itself: mergeScenery bakes each
    // mesh's matrixWorld into the merged geometry and parents the result back
    // under root, so a transform on root would land on that geometry twice.
    const stage = new THREE.Group()
    stage.add(root)
    if (zUp) stage.rotation.x = -Math.PI / 2
    // The admin's orientation, applied as a transform on the wrapper — never
    // to the geometry. The uploaded .glb is displayed exactly as delivered;
    // this only decides which way it faces on screen, and clearing the setting
    // puts it back where it was. Applied on the outer wrapper's Y so it stays
    // a turn about the *world* up whether or not the file needed the Z-up fix.
    const orientation = new THREE.Group()
    orientation.rotation.y = THREE.MathUtils.degToRad(rotation ?? 0)
    orientation.add(stage)
    orientation.updateMatrixWorld(true)

    return {
      root: orientation,
      list: [...unitMeshes, ...layerMeshes, ...(merged ? [merged] : sceneryMeshes)],
      merged,
      zUp,
      groupOf,
      membersOf,
      capped,
    }
    // `bindings` decides which meshes survive merging and `rotation` is baked
    // into the wrapper the bounds are measured from, so the scene graph has to
    // be rebuilt when either changes. Callers memoise `bindings` (a fresh
    // object every render would rebuild the graph continuously).
  }, [scene, bindingMode, bindings, siteEntries, rotation])

  // The merged geometry is built here rather than loaded, so nothing else will
  // free it.
  useEffect(
    () => () => {
      meshes.merged?.geometry.dispose()
      for (const geometry of meshes.capped) geometry.dispose()
    },
    [meshes],
  )

  // Mesh name -> resolved entry. `siteEntries` already IS that resolution
  // (reconcileSite() + toViewerEntries() in siteModel.js) for a whole-site
  // model; a per-building model still resolves it itself via the unit-name
  // convention + bindings map, exactly as before.
  const unitByMesh = useMemo(
    () =>
      siteEntries
        ? new Map(siteEntries.map((entry) => [entry.meshName, entry]))
        : unitsByMeshName(meshes.list.map((mesh) => mesh.name), units, bindings),
    [meshes, units, bindings, siteEntries],
  )

  // Every mesh gets its own material. The model's own materials are discarded
  // outright: the massing aesthetic is flat colour, and colour is owned by
  // live status data, not by whatever the modeller happened to assign.
  useLayoutEffect(() => {
    const created = meshes.list.map((mesh) => {
      // `side` and `flatShading` are both load-bearing, and both exist
      // because this line discards the model's own materials — colour
      // is owned by live status data, not by whatever the modeller
      // assigned. What that also throws away is the `doubleSided` flag
      // every material in the client's exports carries, and it carries
      // it for a reason: the walls are zero-thickness planes wound
      // inconsistently, so half of them face away from the camera and
      // are culled. The result is a black tear through the massing
      // where you see straight into the building.
      //
      // Flat shading covers the second half of the same defect. Some
      // meshes store NORMAL attributes pointing into the solid, so the
      // face is lit from behind and renders as a flat black rectangle.
      // Recomputing the normals would fix the direction but round off
      // every corner — most primitives here are welded, so the
      // recomputed normals average across faces. Flat shading ignores
      // the stored normals entirely and derives the face normal from
      // the derivative of position, which cannot be inverted, and is
      // the correct look for a massing model regardless.
      const material = new THREE.MeshStandardMaterial({
        roughness: 0.92,
        metalness: 0,
        side: THREE.DoubleSide,
        flatShading: true,
      })
      mesh.material = material
      mesh.castShadow = false
      mesh.receiveShadow = false
      return material
    })
    return () => created.forEach((material) => material.dispose())
  }, [meshes])

  // Which floor each unit is on, by mesh name, for buildings with more than one.
  const storeys = useMemo(() => {
    const byBuilding = new Map()
    if (bindingMode) return byBuilding
    const meshOf = new Map(meshes.list.map((mesh) => [mesh.name, mesh]))
    for (const [name, unit] of unitByMesh) {
      const mesh = meshOf.get(name)
      if (!mesh || (unit.kind && unit.kind !== 'unit')) continue
      const { min, max } = new THREE.Box3().setFromObject(mesh)
      const shapes = byBuilding.get(unit.buildingIndex) ?? []
      byBuilding.set(unit.buildingIndex, [...shapes, { name, low: min.y, high: max.y }])
    }
    const out = new Map()
    for (const shapes of byBuilding.values()) {
      const floors = splitFloors(shapes)
      if (floors.length < 2) continue
      floors.forEach((shapesHere, index) => shapesHere.forEach(({ name }) => out.set(name, { floor: index, floors: floors.length })))
    }
    return out
  }, [meshes, unitByMesh, bindingMode])

  useLayoutEffect(() => {
    onFloors?.(new Map([...storeys].map(([name, at]) => [unitByMesh.get(name).index, at])))
  }, [storeys, unitByMesh, onFloors])

  // One floor of a building is shown at a time: the one asked for, or the open
  // unit's, or the top one. A floor above it turns to glass in 3D and is taken
  // off in plan. Under the plan's floor the rest is taken off too: the ground
  // floor of a building is a little deeper than the one over it, and its edges
  // showed around the plan as strips of another unit's colour.
  const { glass, off } = useMemo(() => {
    const picked = new Map()
    for (const [name, { floor: at }] of storeys) {
      const unit = unitByMesh.get(name)
      if (!selected.has(unit.index)) continue
      const floors = picked.get(unit.buildingIndex) ?? new Set()
      picked.set(unit.buildingIndex, floors.add(at))
    }
    const above = new Set()
    const hidden = new Set()
    for (const [name, { floor: at, floors }] of storeys) {
      const here = picked.get(unitByMesh.get(name).buildingIndex)
      const asked = floor != null && focusMeshes?.has(name) ? Math.min(floor, floors - 1) : null
      const open = asked ?? (here?.size === 1 ? [...here][0] : floors - 1)
      if (at > open) (isOrthographic ? hidden : above).add(name)
      else if (at < open && isOrthographic) hidden.add(name)
    }
    return { glass: above, off: hidden }
  }, [storeys, unitByMesh, selected, floor, focusMeshes, isOrthographic])

  useLayoutEffect(() => {
    for (const mesh of meshes.list) {
      const unit = unitByMesh.get(mesh.name)
      const material = mesh.material
      if (!material) continue
      // Tapped through while it is glass, or not there at all.
      if (glass.has(mesh.name) || off.has(mesh.name)) mesh.raycast = () => {}
      else delete mesh.raycast

      // The ground keeps its colours whatever is open: it is what the open
      // building stands on. Only the other phase's buildings recede with the rest.
      const layer = unit ? null : siteLayer(mesh.name)
      if (layer && !(focusMeshes && layer === 'context')) {
        mesh.visible = true
        material.transparent = false
        material.opacity = 1
        material.color.set(LAYER_HEX[layer])
        material.emissive.setHex(0x000000)
        material.emissiveIntensity = 0
        continue
      }

      if (off.has(mesh.name)) {
        mesh.visible = false
        continue
      }

      // Drilled into one building: everything else recedes. Dimming
      // rather than hiding is the default because the site is the
      // thing that gives a building its position — hide the rest and
      // the visitor loses where they are standing. `isolateFocus`
      // offers the other reading for when the unit divisions matter
      // more than the context.
      if (focusMeshes && !focusMeshes.has(mesh.name)) {
        mesh.visible = !isolateFocus
        const dim = dark ? FOCUS_DIM.dark : FOCUS_DIM.light
        material.color.set(dim.hex)
        material.transparent = true
        material.opacity = dim.opacity
        material.emissive.setHex(0x000000)
        material.emissiveIntensity = 0
        continue
      }
      mesh.visible = true
      material.transparent = false
      material.opacity = 1

      if (!unit) {
        // Admin only: meshes named `unit-*` that resolve to nothing are lit up
        // so the admin can see which shape needs binding instead of hunting
        // for it by name.
        const flagged = flaggedMeshes?.has(mesh.name)
        // While binding, the block under the cursor lights up too. Whole block,
        // not the single panel: highlighting one wall of a shop would not tell
        // the admin what a tap is about to tag.
        const hoveredGroup = hoveredName ? meshes.groupOf.get(hoveredName) : undefined
        const isHovered =
          bindingMode &&
          hoveredName != null &&
          (mesh.name === hoveredName ||
            (hoveredGroup !== undefined && meshes.groupOf.get(mesh.name) === hoveredGroup))
        material.color.set(flagged ? '#fca42e' : SCENERY_HEX)
        material.emissive.set(flagged || isHovered ? '#fca42e' : '#000000')
        material.emissiveIntensity = flagged ? 0.35 : isHovered ? 0.55 : 0
        continue
      }

      // Roads and buildings on a whole-site model: interactive — a visitor
      // can see and select one — but never status-coloured. There is no
      // "available road" to filter by, and a building's colour only matters
      // before a visitor drills into one of its own units.
      if (unit.kind === 'road' || unit.kind === 'building') {
        const hex = unit.kind === 'road' ? ROAD_HEX : BUILDING_HEX
        const isSelected = selected.has(unit.index)
        const isHovered = mesh.name === hoveredName
        material.color.set(hex)
        material.emissive.set(isSelected || isHovered ? hex : '#000000')
        material.emissiveIntensity = isSelected ? 0.5 : isHovered ? 0.28 : 0
        continue
      }

      const meta = unitStatusMeta(unit.status)
      const excluded = statusFilter && unit.status !== statusFilter
      const isSelected = selected.has(unit.index)
      const isHovered = mesh.name === hoveredName

      if (glass.has(mesh.name)) {
        material.transparent = true
        material.opacity = 0.14
      }
      material.color.set(excluded ? meta.mutedHex : meta.hex)
      material.emissive.set(isSelected || isHovered ? meta.hex : '#000000')
      material.emissiveIntensity = isSelected ? 0.5 : isHovered ? 0.28 : 0
    }
    invalidate()
  }, [meshes, unitByMesh, selected, glass, off, hoveredName, statusFilter, flaggedMeshes, bindingMode, focusMeshes, isolateFocus, dark, invalidate])

  // Deliberately split from the frames effect below. Bounds drive the default
  // camera framing, so they must change only when the *model* changes — if
  // they were recomputed whenever unit data changed, every status edit or
  // binding change in the admin would yank the camera back to default
  // mid-flow.
  useEffect(() => {
    const box = new THREE.Box3().setFromObject(meshes.root)
    const sphere = box.getBoundingSphere(new THREE.Sphere())

    // The site's own box, measured with the orientation momentarily undone.
    // An axis-aligned box around a *turned* building is bigger than the
    // building and no longer follows its edges, so an apron sized from it
    // stops hugging the site the moment an orientation is set. Measuring
    // square to the building and then turning the apron with it keeps the plot
    // the same shape at every orientation.
    const turn = meshes.root.rotation.y
    meshes.root.rotation.y = 0
    meshes.root.updateMatrixWorld(true)
    const localBox = new THREE.Box3().setFromObject(meshes.root)
    meshes.root.rotation.y = turn
    meshes.root.updateMatrixWorld(true)

    onReady?.({
      meshNames: meshes.list.map((mesh) => mesh.name),
      bounds: {
        center: sphere.center.toArray(),
        radius: Math.max(sphere.radius, 1),
        turn,
        local: { min: localBox.min.toArray(), max: localBox.max.toArray() },
        // The box as well as the sphere: framing only needs a radius, but the
        // ground platform has to sit on the site's actual base and the pan
        // limits have to follow its actual footprint. A sphere around a long
        // thin site would put both in the wrong place.
        box: { min: box.min.toArray(), max: box.max.toArray() },
      },
    })
  }, [meshes, onReady])

  // Per-unit framing targets. These legitimately follow the unit data, since
  // a newly bound shape needs a frame the moment it is bound.
  useEffect(() => {
    // Unioned across the unit's whole block for the same reason as the labels:
    // framing a single wall panel of a shop flies the camera into the wall
    // instead of showing the shop.
    const boxes = new Map()
    for (const [name, unit] of unitByMesh) {
      const mesh = meshes.list.find((m) => m.name === name)
      if (!mesh) continue
      const box = new THREE.Box3().setFromObject(mesh)
      const existing = boxes.get(unit.index)
      if (existing) existing.union(box)
      else boxes.set(unit.index, box)
    }
    const frames = new Map()
    for (const [index, box] of boxes) {
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      frames.set(index, {
        center: sphere.center.toArray(),
        radius: Math.max(sphere.radius, 0.5),
        box: { min: box.min.toArray(), max: box.max.toArray() },
      })
    }
    onFrames?.(frames)

    // Which way each unit looks out.
    //
    // Derived from where the unit sits relative to the whole building, not
    // from wall normals: these are massing blocks whose walls are unwelded
    // zero-thickness planes with unreliable winding, so a normal is as likely
    // to point into the building as out of it. For a terrace — which is what
    // every one of these buildings is — the offset from the centre is exactly
    // the right answer, and it degrades honestly: a unit sitting dead centre
    // reports no aspect at all rather than a made-up one.
    if (siteEntries) {
      onFacings?.(siteFacings(meshes, unitByMesh))
      return
    }
    const site = new THREE.Box3().setFromObject(meshes.root).getCenter(new THREE.Vector3())
    const span = new THREE.Box3().setFromObject(meshes.root).getSize(new THREE.Vector3())
    const reach = Math.max(span.x, span.z)
    const facings = new Map()
    for (const [index, box] of boxes) {
      const centre = box.getCenter(new THREE.Vector3())
      const dx = centre.x - site.x
      const dz = centre.z - site.z
      // Ignore an offset too small to mean anything — at the centre of a
      // building every direction is equally wrong.
      if (reach <= 0 || Math.hypot(dx, dz) < reach * 0.06) continue
      // Screen-up in plan view is -Z, and the admin turns the model until that
      // is north, so a bearing off -Z is a compass bearing.
      const bearing = (THREE.MathUtils.radToDeg(Math.atan2(dx, -dz)) + 360) % 360
      facings.set(index, bearing)
    }
    onFacings?.(facings)
  }, [meshes, unitByMesh, siteEntries, onFrames, onFacings])

  // One label per *unit*, not per mesh. A unit bound by block owns a dozen or
  // more wall panels, and labelling each of them buries the model under a heap
  // of identical overlapping pills. The label belongs at the centre of the
  // whole block, so the boxes are unioned before a position is taken.
  const labels = useMemo(() => {
    if (!showLabels) return []
    // A whole site has a label for every building, road and unit it holds —
    // ninety-odd pills stacked over a plot read as noise, not as
    // information. `labelKinds` narrows them to whatever answers the
    // question being asked at this zoom: building names across the site,
    // unit numbers once inside one. Per-building models pass nothing and
    // label everything, as before.
    //
    // At site level a building is labelled from *every* shape that carries
    // it, its units' included. Filtering by kind alone skipped any building
    // whose shapes are all tagged as units — Buildings 6, 8, 9 and 10, most
    // of the inventory — so the overview named only the five strips.
    const byBuilding = Boolean(labelKinds?.includes('building') && !labelKinds.includes('unit'))
    const buildingTargets = new Map()
    const buildingTarget = (entry) => {
      if (!buildingTargets.has(entry.buildingIndex)) {
        buildingTargets.set(entry.buildingIndex, {
          index: entry.buildingIndex,
          kind: 'building',
          label: entry.building.building,
          building: entry.building,
        })
      }
      return buildingTargets.get(entry.buildingIndex)
    }

    const boxes = new Map()
    // What is for sale, as one box: a road is named where it passes this.
    const site = new THREE.Box3()
    for (const [name, entry] of unitByMesh) {
      const unit = byBuilding && entry.building && entry.buildingIndex != null ? buildingTarget(entry) : entry
      if (labelKinds && unit.kind && !labelKinds.includes(unit.kind)) continue
      // And nothing outside the building being drilled into, whose
      // labels would otherwise float over the dimmed context.
      if (focusMeshes && !focusMeshes.has(name)) continue
      // Only the floor on show is numbered.
      if (!byBuilding && (glass.has(name) || off.has(name))) continue
      const mesh = meshes.list.find((m) => m.name === name)
      if (!mesh) continue
      const box = new THREE.Box3().setFromObject(mesh)
      if (unit.kind !== 'road') site.union(box)
      const existing = boxes.get(unit.index)
      if (existing) existing.box.union(box)
      // A site-model entry wraps the unit record; a per-building one is the
      // record. Both are read here so the mark works in either viewer.
      else boxes.set(unit.index, { unit, box, logo: unit.logo ?? unit.unit?.logo ?? '', mesh })
    }
    // Lifted clear of the roof by a fraction of the block's own height rather
    // than a fixed 0.35. Model units vary by three orders of magnitude between
    // exports — 0.35 is a comfortable gap in a metres-scale model and invisible
    // in this one, where a unit is 120 tall — so the label sat *on* the roof and
    // read as part of the geometry.
    return [...boxes.values()].map(({ unit, box, logo, mesh }) => {
      const center = box.getCenter(new THREE.Vector3())
      // A road bends, so the middle of its box is usually somebody's lot, and it
      // runs on past the site, so its own middle is often out of the picture.
      if (unit.kind === 'road') {
        if (!site.isEmpty()) site.getCenter(center)
        nearestSurface(mesh, center)
      }
      const size = box.getSize(new THREE.Vector3())
      const lift = Math.max(size.y * 0.25, 0.35)
      return { unit, logo, position: [center.x, box.max.y + lift, center.z] }
    })
  }, [showLabels, unitByMesh, meshes, labelKinds, focusMeshes, glass, off])

  const pick = (event) => unitByMesh.get(event.object.name) ?? null

  // Occlusion tests raycast against this subtree.
  const modelRef = useRef(null)

  // drei scales an <Html> by `distanceFactor / distance`, so the factor has to
  // be in the model's own units or labels come out microscopic in a model
  // measured in millimetres and enormous in one measured in metres. Tied to the
  // default camera distance (~3x the bounding radius) so a label is close to
  // its natural size in the view the viewer opens at.
  const labelDistance = useMemo(() => {
    const sphere = new THREE.Box3().setFromObject(meshes.root).getBoundingSphere(new THREE.Sphere())
    return Math.max(sphere.radius * 3, 1)
  }, [meshes])

  // The label pills, by unit index, so the declutter pass can hide them
  // without React re-rendering the model.
  const labelNodes = useRef(new Map())

  // The hovered *unit*, not the hovered mesh — a label belongs to a unit, and
  // hovering any panel of a block should protect that block's label.
  const hoveredUnitIndex = hoveredName ? (unitByMesh.get(hoveredName)?.index ?? null) : null

  return (
    <group>
      <primitive
        ref={modelRef}
        object={meshes.root}
        onPointerMove={(event) => {
          // While a mouse button is held the user is orbitting or panning, not
          // hovering. Raycasting the whole scene on every move of a drag —
          // and re-rendering React for each hit — is enough to make the
          // rotation itself feel like it is stuttering.
          if (event.buttons !== 0) {
            onHover(null)
            return
          }

          const unit = pick(event)
          // Scenery in front of a unit correctly clears the hover rather than
          // letting the unit behind it stay lit — except while binding, where
          // the whole point is to see which unnamed shape is under the cursor.
          // `unit: null` marks it as a highlight with no tooltip.
          if (!unit) {
            if (bindingMode && !siteLayer(event.object.name)) {
              event.stopPropagation()
              onHover({
                name: event.object.name,
                unit: null,
                clientX: event.nativeEvent.clientX,
                clientY: event.nativeEvent.clientY,
              })
              return
            }
            onHover(null)
            return
          }
          event.stopPropagation()
          onHover({ name: event.object.name, unit, clientX: event.nativeEvent.clientX, clientY: event.nativeEvent.clientY })
        }}
        onPointerOut={() => onHover(null)}
        onClick={(event) => {
          // Letting go at the end of a drag is not a pick: turning the model used
          // to select whichever unit was under the pointer when it stopped.
          if (event.delta > TAP_SLOP) return
          // Admin click-to-bind: mirrors the arm-then-click pattern the 2D
          // pin picker already uses, so an admin who can place a pin already
          // knows how to bind a shape.
          //
          // On a whole-site model every tap is a tagging tap while binding,
          // tagged shape or not. Re-tagging, untagging and picking a unit out
          // of an already-tagged building all start on a shape that resolves,
          // and routing those to onSelect — a no-op in the admin — made all
          // three silently do nothing. A per-building model keeps a tagged
          // shape inert: its unit is several panels and only untagged scenery
          // is grouped into blocks, so a tap would re-bind one wall of a shop.
          if (onMeshClick && (siteEntries || !pick(event))) {
            event.stopPropagation()
            // Nobody means to sell the grass.
            if (siteLayer(event.object.name)) return
            // The whole connected block, so one tap tags the shop rather than
            // the one wall panel the ray happened to hit. Falls back to the
            // single mesh when the geometry has no separable block — a
            // building modelled as one continuous outline.
            const gid = meshes.groupOf.get(event.object.name)
            const block = (gid !== undefined && meshes.membersOf.get(gid)) || [event.object.name]
            onMeshClick(event.object.name, block)
            return
          }
          const unit = pick(event)
          if (unit) {
            event.stopPropagation()
            // Whether the tap *asked* to be additive. Whether it actually is
            // additive is the section's call — it owns compare mode, which
            // this viewer deliberately knows nothing about.
            const native = event.nativeEvent
            onSelect(unit.index, native.shiftKey || native.metaKey || native.ctrlKey)
          }
        }}
      />

      {labels.map(({ unit, logo, position }) => {
        // Every unit says what it is on offer as, in its status's colour, under the
        // tenant's mark, or its name if it has none. The open unit's label is ringed, so it can be
        // found. A site-model entry wraps the unit record; a per-building one is it.
        const record = unit.unit ?? unit
        const tag = !unit.kind || unit.kind === 'unit' ? { ...unitTag(record), short: planTag(record) } : null
        const name = logo ? '' : (record.tenant ?? '').trim()
        const isOpen = selected.size === 1 && selected.has(unit.index)
        const marks = unit.kind === 'building' ? buildingMarks(unit.building) : []
        return (
        <Html
          // The declutter pass measures a label once, so one whose contents
          // change has to be a new label.
          key={`${unit.index}:${tag?.short ?? ''}:${logo ? 'logo' : name}`}
          position={position}
          center
          // Hidden while the block it names is behind other geometry. Without
          // this every label draws on top of everything, so labels from blocks
          // at the back of the site float over blocks at the front — which
          // reads as the numbering being scrambled, since the label you see
          // over a block is often not that block's label.
          occlude={[modelRef]}
          // Labels shrink with distance instead of staying a fixed screen size.
          // At a fixed size a far label competes with a near one for attention;
          // scaling them makes each read as belonging to its own block.
          //
          // Perspective only. drei scales an <Html> by `distanceFactor / distance`
          // under a perspective camera but by `distanceFactor * camera.zoom`
          // under an orthographic one, and this factor is in world units — in
          // plan view that multiplied out to roughly 700x, so a single unit
          // number filled the whole viewer. Dropping it there is also simply
          // correct: a plan is orthographic, every block is equidistant, and
          // equidistant labels belong at one screen size.
          // Site models opt out of distance scaling entirely. drei scales
          // an <Html> by `distanceFactor / distance`, and `labelDistance`
          // is derived from the whole plot — so the moment the camera
          // flies down to one building the divisor collapses and a unit
          // number renders many times its intended size. That was
          // survivable when the camera never left the default framing;
          // it is not now that drilling in is the primary gesture. A
          // fixed screen size is also the honest answer here: once you
          // are inside a building every unit is the same distance away,
          // so scaling by distance conveys nothing.
          distanceFactor={isOrthographic || siteEntries ? undefined : labelDistance}
          // drei defaults these to a z-index of 16,777,271, which paints over
          // the navbar and the mobile nav overlay. Kept low here, and the
          // viewer container isolates its own stacking context as a backstop.
          zIndexRange={[20, 0]}
          style={{ pointerEvents: 'none' }}
        >
          {/* The wrapper stays on the unit; the card inside may be lifted clear of
              its neighbours by the declutter pass, and the stem says whose it is. */}
          <span
            ref={(node) => {
              if (node) labelNodes.current.set(unit.index, node)
              else labelNodes.current.delete(unit.index)
            }}
            data-level="full"
            className="group/label relative flex flex-col items-center"
          >
            {tag ? (
              <>
                <span aria-hidden data-stem className={`absolute left-1/2 top-1/2 w-0.5 -translate-x-1/2 ${tag.swatch}`} style={{ height: 0 }} />
                <span
                  data-card
                  className={`relative flex flex-col items-center overflow-hidden rounded-md shadow-[0_2px_10px_-2px_rgba(0,0,0,0.6)] ${isOpen ? 'ring-2 ring-white' : ''}`}
                >
                  {/* A box of one size whatever the artwork, so the label can be
                      measured before the picture arrives. 160px, not the 1920 the
                      CMS transform applies by default: a leased terrace can carry
                      twenty of these. */}
                  {logo && (
                    <span
                      className={`flex w-full items-center justify-center px-1.5 py-1 max-sm:py-0.5 group-data-[level=number]/label:hidden ${hasLargeMark(record) ? 'h-14 min-w-28 max-sm:h-10 max-sm:min-w-20' : 'h-8 min-w-[4.5rem] max-sm:h-6 max-sm:min-w-14'} ${logoGround(record)}`}
                    >
                      <img src={sized(logo, hasLargeMark(record) ? 300 : 160)} alt="" className={`max-h-full object-contain ${hasLargeMark(record) ? 'max-w-28 max-sm:max-w-20' : 'max-w-[4.5rem]'}`} />
                    </span>
                  )}
                  {name && (
                    <span
                      data-name
                      className="w-max max-w-[6rem] bg-white px-1.5 py-1 text-center font-site-body text-[10px] font-semibold leading-tight text-black max-sm:max-w-[4.75rem] max-sm:px-1 max-sm:py-0.5 max-sm:text-[9px] group-data-[level=number]/label:hidden"
                    >
                      <span className="line-clamp-2">{name}</span>
                    </span>
                  )}
                  <span className={`flex w-full items-center justify-center gap-1.5 whitespace-nowrap px-2 py-0.5 font-site-body text-[10px] font-bold max-sm:gap-1 max-sm:px-1 max-sm:text-[9px] ${tag.chip}`}>
                    {unit.label}
                    <span className="font-semibold group-data-[level=number]/label:hidden group-data-[level=short]/label:hidden">{tag.short}</span>
                  </span>
                </span>
              </>
            ) : (
              <span data-card className="flex flex-col items-center gap-1">
                <span className="whitespace-nowrap rounded-full bg-site-void/85 px-2 py-0.5 font-site-body text-[10px] font-bold tracking-[0.08em] text-site-bone max-sm:px-1.5 max-sm:text-[9px] max-sm:tracking-normal">
                  {unit.label}
                </span>
                {marks.length > 0 && (
                  <span className="flex gap-1 group-data-[level=number]/label:hidden">
                    {marks.map((mark) => (
                      <span key={mark.logo} className={`flex h-5 w-9 items-center justify-center rounded-sm p-0.5 shadow max-sm:h-4 max-sm:w-7 ${logoGround(mark)}`}>
                        <img src={sized(mark.logo, 160)} alt="" className="max-h-full max-w-full object-contain" />
                      </span>
                    ))}
                  </span>
                )}
              </span>
            )}
          </span>
        </Html>
        )
      })}

      {showLabels && (
        <LabelDeclutter
          labels={labels}
          nodes={labelNodes}
          selected={selected}
          hoveredIndex={hoveredUnitIndex}
          toolbar={Boolean(siteEntries)}
          flat={isOrthographic}
          compass={compass}
          distanceFactor={isOrthographic || siteEntries ? null : labelDistance}
        />
      )}
    </group>
  )
}

/* ── labels ────────────────────────────────────────────────────────────── */

/** The first few tenants' marks in a building, each once, for its name on the whole-site view. */
const buildingMarks = (building) =>
  [...new Map((building?.unitList ?? []).filter((u) => u?.logo && !u.hidden).map((u) => [u.logo, { logo: u.logo, logoDark: u.logoDark }])).values()].slice(0, 3)

/** A label's sizes, largest first, and how far its card may be lifted, in pixels. */
const LEVELS = ['full', 'short', 'number']
const LIFTS = [0, 22, 34, 50, 68, 102, 136]
/** How far a bare number may be moved within its unit to stay clear of the next one, before it is raised on a stem. */
const NUDGES = [0, 8, -8, 16, -16]

/**
 * Keeps unit labels from landing on top of each other.
 *
 * Every label first claims room for its smallest form, the unit's number in its
 * status's colour, so every unit in view is tagged. Then each in turn grows into
 * its fullest form that is clear of the rest: in place, or lifted above the
 * building on a stem.
 *
 *
 * Twenty units in a terrace put twenty pills within a few hundred pixels, and
 * every one of them overlapped its neighbours — the numbers became a smear
 * that was worse than no labels at all. There is no honest way to fit them, so
 * the ones that cannot be read are dropped and the rest stay legible.
 *
 * Two things make this cheap enough to run every frame. It writes `visibility`
 * straight to the DOM nodes instead of going through React, so an orbit does
 * not re-render the viewer sixty times a second; and it compares screen
 * positions rather than measuring rectangles, so it never forces a layout —
 * label size is computed from the one measurement taken on mount.
 */
function LabelDeclutter({ labels, nodes, selected, hoveredIndex, distanceFactor, toolbar, flat, compass }) {
  const camera = useThree((state) => state.camera)
  const size = useThree((state) => state.size)
  const point = useRef(new THREE.Vector3())
  const sizes = useRef(new WeakMap())

  useFrame(() => {
    if (!labels.length) return

    // The viewer's own buttons, compass and hint, as if they were labels already
    // placed: a pill half under a button reads as a mistake.
    const placed = [
      !compass && buttonsBelow(size.width)
        ? { x: 110, y: size.height - 30, halfWidth: 110, halfHeight: 30 }
        : { x: 35, y: size.height - 105, halfWidth: 25, halfHeight: 105 },
      ...(compass ? [{ x: size.width - 48, y: size.height - 62, halfWidth: 48, halfHeight: 62 }] : []),
      { x: size.width / 2, y: size.height - 30, halfWidth: 112, halfHeight: 18 },
      // The menus along the top of a whole-site view.
      ...(toolbar ? [{ x: 245, y: 32, halfWidth: 245, halfHeight: 28 }] : []),
    ]
    // Selected first, then hovered, then nearest the camera: when two labels
    // collide the one the visitor is dealing with — or the one in front —
    // survives, which is the opposite of letting draw order decide.
    const ordered = labels
      .map((label) => {
        point.current.set(...label.position)
        const distance = camera.position.distanceTo(point.current)
        point.current.project(camera)
        return {
          index: label.unit.index,
          distance,
          x: ((point.current.x + 1) / 2) * size.width,
          y: ((1 - point.current.y) / 2) * size.height,
          behind: point.current.z > 1,
          rank:
            (selected.has(label.unit.index) ? 0 : hoveredIndex === label.unit.index ? 1 : 2) * 1e9 +
            distance,
        }
      })
      .sort((a, b) => a.rank - b.rank)

    const growing = []
    for (const candidate of ordered) {
      const node = nodes.current.get(candidate.index)
      if (!node) continue

      // drei scales an <Html> by `distanceFactor / distance` under a
      // perspective camera and leaves it alone when no factor is given, which
      // is what plan view uses. Mirrored here so the collision box matches the
      // pill actually on screen at this distance.
      const scale = distanceFactor
        ? (1 / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov ?? 45) / 2) * candidate.distance)) *
          distanceFactor
        : 1
      // Each label's sizes, measured once. `offsetWidth` ignores the transform drei
      // applies, so these are unscaled and stay valid as the camera moves. drei
      // takes a label behind a building out of the layout: it has no size then,
      // and must not hold a place.
      if (node.parentElement?.parentElement?.style.display === 'none' || !node.isConnected) continue
      if (!sizes.current.has(node)) {
        const card = node.querySelector('[data-card]')
        const measured = LEVELS.map((level) => {
          node.dataset.level = level
          return [card.offsetWidth, card.offsetHeight]
        })
        if (!measured[0][0]) continue
        sizes.current.set(node, { measured, card, stem: node.querySelector('[data-stem]'), hasMark: Boolean(node.querySelector('[data-stem] ~ [data-card] :is(img, [data-name])')), lift: 0, shift: 0 })
      }
      const own = sizes.current.get(node)
      const box = (level, lift, shift = 0) => ({
        x: candidate.x + shift * scale,
        y: candidate.y - lift * scale,
        halfWidth: (own.measured[level][0] * scale) / 2 + 1,
        halfHeight: (own.measured[level][1] * scale) / 2 + 1,
        owner: candidate.index,
      })
      const fits = (it) =>
        it.x >= it.halfWidth &&
        it.x <= size.width - it.halfWidth &&
        it.y >= it.halfHeight &&
        !placed.some(
          (other) =>
            other.owner !== it.owner &&
            Math.abs(other.x - it.x) < it.halfWidth + other.halfWidth &&
            Math.abs(other.y - it.y) < it.halfHeight + other.halfHeight,
        )
      const nudge = candidate.behind
        ? undefined
        : [own.nudge ?? 0, ...NUDGES, ...(own.stem && !flat ? LIFTS.slice(1) : [])].find((by) => fits(box(LEVELS.length - 1, by)))
      const shown = nudge !== undefined
      node.style.visibility = shown ? 'visible' : 'hidden'
      if (!shown) continue
      own.nudge = nudge
      const smallest = box(LEVELS.length - 1, nudge)
      placed.push(smallest)
      growing.push({ node, own, box, fits, smallest, anchorY: candidate.y })
    }

    for (const { node, own, box, fits, smallest, anchorY } of growing) {
      // Where it already is comes first, so a label does not hop about in an orbit.
      // Only a mark or a name is worth raising a card for. On a plan there is no "above": a
      // raised card would sit on the next unit.
      const lifts = !own.hasMark || flat ? [0, own.nudge] : LIFTS.includes(own.lift) ? [own.lift, ...LIFTS] : LIFTS
      let level = LEVELS.length - 1
      let lift = own.nudge
      let shift = 0
      search: for (let l = 0; l < LEVELS.length - 1; l += 1) {
        // A raised card may also lean to either side, its stem at its edge, so
        // units one behind another on screen can each show their mark.
        const lean = own.measured[l][0] / 2 - 6
        const spots = lifts.flatMap((up) => (up > 0 && own.hasMark && !flat ? [0, lean, -lean].map((across) => [up, across]) : [[up, 0]]))
        spots.sort((a, b) => Number(b[0] === own.lift && b[1] === own.shift) - Number(a[0] === own.lift && a[1] === own.shift))
        for (const [up, across] of spots) {
          const it = box(l, up, across)
          // Its stem too: a line through a neighbour's number reads as crossing it out.
          // Measured from the number's own spot, already known to be clear.
          const foot = Math.min(anchorY, smallest.y)
          const half = Math.max(0, (foot - it.y - it.halfHeight) / 2)
          const stem = { ...it, x: smallest.x, y: foot - half, halfWidth: 2, halfHeight: half }
          if (!fits(it) || (half && !fits(stem))) continue
          level = l
          lift = up
          shift = across
          placed[placed.indexOf(smallest)] = it
          if (half) placed.push(stem)
          break search
        }
      }
      if (node.dataset.level !== LEVELS[level]) node.dataset.level = LEVELS[level]
      if (own.lift === lift && own.shift === shift) continue
      own.lift = lift
      own.shift = shift
      own.card.style.transform = lift || shift ? `translate(${shift}px, ${-lift}px)` : ''
      if (!own.stem) continue
      const rise = LIFTS.includes(lift) ? lift : 0
      own.stem.style.height = `${rise}px`
      own.stem.style.transform = `translate(-50%, ${-rise}px)`
    }
  })

  return null
}

/* ── compass ───────────────────────────────────────────────────────────── */

/**
 * A compass that follows the camera.
 *
 * Written straight to the DOM node's transform from the render loop rather
 * than held in React state: the azimuth changes every frame of an orbit, and
 * re-rendering the whole viewer sixty times a second to spin a needle would
 * cost more than the model does.
 *
 * Only meaningful once an admin has said which way north is, so the caller
 * does not render it until then.
 */
function CompassNeedle({ dialRef, headingRef, bounds }) {
  const camera = useThree((state) => state.camera)
  const controls = useThree((state) => state.controls)
  // Reused across frames — this runs every frame of an orbit, and three
  // vectors of garbage per frame is exactly the kind of allocation that shows
  // up as jitter on a mid-range phone.
  const base = useRef(new THREE.Vector3())
  const tip = useRef(new THREE.Vector3())
  const north = useRef(new THREE.Vector3(0, 0, -1))

  const update = useCallback(() => {
    const node = dialRef.current
    const center = bounds?.center
    if (!node || !center || center.length < 3) return
    // North projected into screen space, rather than derived from the camera's
    // azimuth: that would need special-casing for plan view, where the camera
    // looks straight down and its azimuth is degenerate. Projecting two points
    // and taking the angle between them is the same code for both cameras.
    //
    // The step is a fraction of the model so the two points stay far enough
    // apart to be numerically stable at this site's scale, where coordinates
    // run into the thousands.
    const step = Math.max(Number(bounds.radius) * 0.25, 1)
    base.current.set(center[0], center[1], center[2])
    tip.current.copy(base.current).addScaledVector(north.current, step)
    camera.updateMatrixWorld()
    base.current.project(camera)
    tip.current.project(camera)
    // NDC y points up, CSS rotation runs clockwise from up — which is what
    // atan2(dx, dy) already gives.
    const dx = tip.current.x - base.current.x
    const dy = tip.current.y - base.current.y
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.hypot(dx, dy) < 1e-7) {
      node.style.setProperty('--rose', '0deg')
      node.style.transform = 'rotate(var(--rose))'
      return
    }
    const angle = THREE.MathUtils.radToDeg(Math.atan2(dx, dy))
    node.style.transformOrigin = '50% 50%'
    // A variable rather than a bare rotation, so the letters on the rose can
    // read it and turn back against it — a compass card turns, its lettering
    // is meant to stay the right way up.
    node.style.setProperty('--rose', `${angle}deg`)
    node.style.transform = 'rotate(var(--rose))'

    // Which way the view is looking: north sits `angle` degrees clockwise of
    // screen-up, so screen-up is that far anticlockwise of north.
    const label = headingRef?.current
    if (label) {
      const heading = (((-angle) % 360) + 360) % 360
      const text = `View ${bearingLabel(heading)} ${Math.round(heading)}°`
      if (label.textContent !== text) label.textContent = text
    }
  }, [bounds, camera, dialRef, headingRef])

  // Demand rendering does not guarantee a frame for every control change.
  // OrbitControls emits the change event after it updates the camera, so use
  // it as the immediate DOM-update path and keep useFrame for damping/resize
  // updates that do not emit a discrete event.
  useEffect(() => {
    update()
    if (!controls) return undefined
    controls.addEventListener('change', update)
    return () => controls.removeEventListener('change', update)
  }, [controls, update])

  useFrame(update)
  return null
}

/* ── ground ────────────────────────────────────────────────────────────── */

/**
 * The platform the blocks stand on.
 *
 * The client's massing exports carry the buildings and nothing else — no site
 * slab, no podium — so the blocks hang in an empty void. That costs more than
 * looks: with no horizon in the frame, orbiting reads as the *model* spinning
 * rather than the camera moving around it, and a pan that carries the last
 * block off screen leaves nothing at all to navigate back by.
 *
 * Built here rather than merged into the model so it stays out of the bounding
 * box that frames the camera — an apron wider than the site would otherwise
 * pull the default view back and shrink the buildings inside it.
 */
/**
 * The apron the building stands on, and the survey grid ruled across it.
 *
 * Both colours are passed in rather than fixed, because the canvas is
 * transparent: whatever these are not covering is the container's own ground.
 * A slab dark enough to read as a site plan against the old dark page is a
 * black rectangle floating in the light one, which reads as a broken image
 * rather than as a drawing.
 *
 * The grid keeps roughly the same contrast against the apron in both, so the
 * plan reads as the same drawing rendered on different paper.
 */
const APRON = {
  dark: { slab: '#232a30', grid: '#4a555e' },
  // Light neutral paper with a considerably darker rule — the convention a
  // printed site plan already follows, and the reason this is not simply the
  // dark pair inverted.
  light: { slab: '#e4e7e9', grid: '#8a949c' },
}

function SiteGround({ bounds, dark = true }) {
  const apron = dark ? APRON.dark : APRON.light
  const site = useMemo(() => {
    // The square-to-the-building box, not the screen-aligned one — see the
    // note where it is measured.
    const min = bounds?.local?.min
    const max = bounds?.local?.max
    if (!min || !max || ![...min, ...max].every(Number.isFinite)) return null

    const spanX = max[0] - min[0]
    const spanZ = max[2] - min[2]
    const footprint = Math.max(spanX, spanZ)
    if (!(footprint > 0)) return null

    // The apron follows the site's own proportions rather than squaring it
    // off, and the setback is taken per axis rather than from the longer one.
    // A strip mall is three times longer than it is deep: a single setback
    // sized off its length is a tenth of the frontage but triples the depth,
    // which leaves the terrace marooned in a field. The floor keeps a very
    // shallow site from ending up with no visible apron at all.
    //
    // Every dimension here is a fraction of the model's own size — exports of
    // the same site arrive measured in metres and in millimetres, so a fixed
    // figure is invisible in one and enormous in the other.
    const setback = (span) => Math.max(span * 0.18, footprint * 0.05)
    const width = spanX + setback(spanX) * 2
    const depth = spanZ + setback(spanZ) * 2
    // Thin against the site, but never so thin it z-fights whatever ground a
    // future export does happen to carry.
    const thickness = Math.max(footprint * 0.004, (max[1] - min[1]) * 0.02)

    return {
      width,
      depth,
      thickness,
      // A cell *count* across the long axis, not a cell size: the grid is not
      // a scale bar, it is there so the eye has something to track while
      // panning, and a count reads the same whatever units the export uses.
      cell: Math.max(width, depth) / 16,
      // Top face a hair below the base of the buildings rather than flush with
      // it. These exports do carry a site slab — CENTRO's is a zero-thickness
      // plane at y=0 covering the whole plot — it just renders invisibly,
      // being flat and wound to face away from the camera. Invisible is not
      // absent: coplanar with this one it would z-fight the moment anything
      // (a double-sided material, a differently wound export) made it draw.
      // The offset is a fraction of the slab, far too small to read as a gap.
      center: [(min[0] + max[0]) / 2, min[1] - thickness * 0.52, (min[2] + max[2]) / 2],
      // The grid sits above that plane, so it reads against the apron either way.
      gridY: min[1] + thickness * 0.05,
    }
  }, [bounds])

  // Built by hand rather than with gridHelper, which is square-only: squaring
  // a rectangular apron either overhangs it or forces oblong cells, and oblong
  // cells read as the ground being stretched.
  const grid = useMemo(() => {
    if (!site) return null
    const { width, depth, cell } = site
    const columns = Math.max(2, Math.round(width / cell))
    const rows = Math.max(2, Math.round(depth / cell))
    const halfWidth = width / 2
    const halfDepth = depth / 2
    const points = []
    for (let i = 0; i <= columns; i++) {
      const x = -halfWidth + (width * i) / columns
      points.push(x, 0, -halfDepth, x, 0, halfDepth)
    }
    for (let i = 0; i <= rows; i++) {
      const z = -halfDepth + (depth * i) / rows
      points.push(-halfWidth, 0, z, halfWidth, 0, z)
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
    return geometry
  }, [site])

  useEffect(() => () => grid?.dispose(), [grid])

  if (!site) return null

  return (
    // Turned by the same angle as the model, so the plot stays square to the
    // building it belongs to rather than to the screen.
    <group rotation-y={bounds?.turn ?? 0}>
      <mesh position={site.center}>
        <boxGeometry args={[site.width, site.thickness, site.depth]} />
        <meshStandardMaterial color={apron.slab} roughness={1} metalness={0} />
      </mesh>
      <lineSegments geometry={grid} position={[site.center[0], site.gridY, site.center[2]]}>
        <lineBasicMaterial color={apron.grid} transparent opacity={0.35} depthWrite={false} />
      </lineSegments>
    </group>
  )
}

/* ── camera ────────────────────────────────────────────────────────────── */

/**
 * How far a perspective camera must sit to fit a sphere of `radius` on screen.
 *
 * Fits whichever axis is tighter rather than always the vertical one. This
 * viewer is taller than it is wide on a desktop, so the horizontal field of
 * view is the narrower of the two, and a wide terrace fitted to the vertical
 * FOV runs off both sides — which is the "the units don't fit" case.
 *
 * Shared by the focus framing and the zoom floor below, which have to agree:
 * a floor computed independently of the framing is how the camera ends up
 * clamped further out than the distance it was just asked to fly to.
 */
function fitDistance(radius, camera, size) {
  const aspect = size.height > 0 ? size.width / size.height : 1
  const vFov = THREE.MathUtils.degToRad(camera.fov ?? 42)
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect)
  return radius / Math.sin(Math.min(vFov, hFov) / 2)
}

/**
 * How a viewer that has been told to frame the whole plaza, not the whole
 * model, sits: a share of the distance that would just fit the buildings'
 * bounding sphere. Under 1 for the reason TERRACE_FIT is — the sphere is sized
 * by the plot's longest run, while what the camera has to cover is the flat
 * footprint seen from an angle. Empirical, tuned against Centro Plaza.
 */
const HOME_FIT = 0.82

// The largest share of the whole model a single shape may be and still count as
// a building or a unit. Beyond it the shape is the ground: a slab under the whole
// site that was tagged as a building by mistake. Used to keep it out of the
// camera's default frame, and out of the buildings altogether — see Model.
const OVERSIZE_SHARE = 0.35

/**
 * The frame that holds every frame in `picked` — as a sphere to fly the camera
 * to, and as the box it grew from, which plan view needs for its fit.
 */
function unionFrames(picked) {
  const box = new THREE.Box3()
  const center = new THREE.Vector3()
  for (const frame of picked) {
    center.set(...frame.center)
    box.expandByPoint(center.clone().subScalar(frame.radius))
    box.expandByPoint(center.clone().addScalar(frame.radius))
  }
  const sphere = box.getBoundingSphere(new THREE.Sphere())
  return {
    center: sphere.center.toArray(),
    radius: Math.max(sphere.radius, 0.5),
    box: { min: box.min.toArray(), max: box.max.toArray() },
  }
}

/** The frame that shows all of `picked` at once, from the shapes themselves rather than the spheres around them. */
function wholeFrame(picked) {
  const box = new THREE.Box3()
  for (const { box: shape } of picked) box.union(new THREE.Box3(new THREE.Vector3(...shape.min), new THREE.Vector3(...shape.max)))
  const size = box.getSize(new THREE.Vector3())
  return {
    center: box.getCenter(new THREE.Vector3()).toArray(),
    // Half the footprint's diagonal: what the building sweeps as it is turned.
    radius: Math.max(Math.hypot(size.x, size.y, size.z) / 2, 0.5),
    width: Math.max(size.x, 0.001),
    depth: Math.max(size.z, 0.001),
    whole: true,
  }
}

// The menus' row along the top of the view, in pixels, kept clear in plan view.
const MENU_ROW = 64
// The view's own buttons: a column down the left, or, on a phone and with no
// compass in the way, a row along the bottom where they cover no unit.
const BUTTON_ROW = 60
const buttonsBelow = (width) => width < 600

/**
 * Where the camera rests before anything is picked. With a `home` — the
 * buildings, without the miles of road and ground a whole-site export carries
 * around them — it fits those; without one it fits the whole model, as it
 * always has.
 */
function defaultDistance(bounds, home, camera, size) {
  if (home) return fitDistance(home.radius, camera, size) * HOME_FIT
  const fov = THREE.MathUtils.degToRad(camera.fov ?? 45)
  return (bounds.radius / Math.sin(fov / 2)) * 1.05
}

/**
 * What flying to `focus` asks of the camera: how far out it sits, and, in plan
 * view, how far it is zoomed in. One function because the fly-to and the zoom
 * limit have to agree — a limit worked out on its own is how the camera ends
 * up clamped somewhere other than the frame it was just sent to.
 */
function focusGoal(focus, { siteRadius, isPlan, planFit, canvas, camera, fitAspect = false }) {
  // A whole building stays inside the view at every angle it can be turned to.
  if (focus.whole) {
    return {
      distance: isPlan ? siteRadius * 4 : fitDistance(focus.radius, camera, canvas) * 0.95,
      zoom: isPlan ? Math.min((canvas.width * 0.9) / focus.width, ((canvas.height - MENU_ROW - (buttonsBelow(canvas.width) ? BUTTON_ROW : 0)) * 0.94) / focus.depth) : null,
    }
  }
  // Was 1.15, which cropped. `focus.radius` is a bounding *sphere*, and for
  // a long shallow terrace that radius is already about its half-length — so
  // scaling the site fit by siteRadius/focusRadius already lands near "this
  // building fills the frame", and zooming a further 15% in on top pushed
  // both ends of it off screen. A building cropped at both ends is the one
  // thing this view exists to avoid.
  //
  // Empirical, like the sibling constants below, and checked against the two
  // shapes Centro has: Building 1, a tall narrow stack, and Building 6, a
  // wide twenty-unit terrace. Both sit fully in frame at this value with a
  // little of their surroundings for context; much above ~0.7 and the tall
  // one starts losing its ends again.
  const PLAN_FILL = 0.62
  const zoom = isPlan
    ? Math.min(planFit * (siteRadius / Math.max(focus.radius, 1e-6)) * PLAN_FILL, planFit * 24)
    : null
  // Overhead in plan, so the only thing that changes is which part of
  // the site is under the camera.
  const fit = fitDistance(focus.radius, camera, canvas)
  // Well under 1. `focus.radius` is a bounding *sphere*, and these
  // buildings are long, shallow terraces seen from an isometric angle:
  // the sphere is sized by the length, while what the camera actually
  // has to cover is the much smaller projected footprint. Fitting the
  // sphere therefore reserves roughly half the frame for empty ground
  // and leaves the building looking distant. The factor is empirical —
  // tuned against Centro Plaza's terraces — which is why it is a named
  // constant rather than buried in the expression.
  const TERRACE_FIT = 0.5
  // That factor was tuned on a canvas wider than it is tall, where the vertical
  // axis is the tight one and a terrace runs along the loose one. Narrow the
  // canvas — a plan sharing the row with its detail panel — and the terrace's
  // length lands on the tight axis instead, where half the distance crops both
  // ends. So with `fitAspect` the factor eases back towards a full fit as the
  // canvas narrows: unchanged at 1.3:1 and wider, 0.85 at 4:5 and narrower.
  // Opt-in, so the per-building plans and the admin keep the framing they
  // were tuned with.
  const aspect = canvas.height > 0 ? canvas.width / canvas.height : 1
  const terraceFit = fitAspect
    ? TERRACE_FIT + (0.85 - TERRACE_FIT) * THREE.MathUtils.clamp((1.3 - aspect) / 0.5, 0, 1)
    : TERRACE_FIT
  // A floor on how tight the frame may close, and the reason it exists is
  // the opposite of the factor above. Cropping is right for a terrace, which
  // fills the frame with context of its own; it is wrong for one small unit.
  // Fitted that tightly a shop is an anonymous coloured plane — no
  // neighbours, no end of the building, no road — so the visitor cannot tell
  // which unit they picked or where in the site it sits. The floor is a
  // share of the site rather than an absolute, so it scales with exports
  // measured in metres or in millimetres, and it only bites when the site is
  // far larger than the thing being framed: a whole-site model focusing one
  // unit. Per-building models, where a unit is already a sizeable fraction
  // of the model, keep the framing they had.
  const CONTEXT_RADIUS = siteRadius * 0.075
  const distance = isPlan
    ? siteRadius * 4
    : Math.max(fit, fitDistance(CONTEXT_RADIUS, camera, canvas)) * terraceFit
  return { distance, zoom }
}

function CameraRig({ bounds, focus, home, fixedZoom, mode, navMode, resetSignal, fullscreen, onDragStart, onDragEnd }) {
  const controls = useRef(null)
  const camera = useThree((state) => state.camera)
  const size = useThree((state) => state.size)
  const invalidate = useThree((state) => state.invalidate)
  // `zoom` is null except while focusing in plan view, where it is what
  // "moving closer" means for an orthographic camera.
  const goal = useRef({ target: new THREE.Vector3(), distance: 0, zoom: null, active: false })

  // Fit plan view from the actual X/Z footprint rather than its bounding
  // sphere. A sphere around a rectangular site reserves empty corners and
  // leaves the plan looking unnecessarily small. Four percent keeps labels
  // and perimeter edges clear without turning into visible dead space.
  const planFitZoom = useMemo(() => {
    const min = bounds?.box?.min
    const max = bounds?.box?.max
    if (!min || !max || !size.width || !size.height) return 1
    const width = Math.max(max[0] - min[0], 0.001)
    const depth = Math.max(max[2] - min[2], 0.001)
    return Math.min(size.width / (width * 1.04), size.height / (depth * 1.04))
  }, [bounds, size.width, size.height])

  // The same fit, for the buildings alone. Never below the whole-model fit, so
  // a home bigger than the model (a stray frame) cannot zoom the plan out
  // past what the zoom-out limit allows.
  const homeFitZoom = useMemo(() => {
    if (!home?.box || !size.width || !size.height) return planFitZoom
    const width = Math.max(home.box.max[0] - home.box.min[0], 0.001)
    const depth = Math.max(home.box.max[2] - home.box.min[2], 0.001)
    // Looser than the whole-model fit's 4%: a picker sits over the top of the
    // plan and the compass over a corner, and a building tucked under either
    // is one the visitor cannot read.
    return Math.max(planFitZoom, Math.min(size.width / (width * 1.22), size.height / (depth * 1.22)))
  }, [home, planFitZoom, size.width, size.height])

  const frameDefault = useCallback(() => {
    if (!bounds || !controls.current) return
    const target = new THREE.Vector3(...(home ?? bounds).center)
    controls.current.target.copy(target)

    // Clip planes sized from the model rather than fixed. A fixed far plane
    // cannot work here: exports arrive measured in anything from metres to
    // millimetres, and at 5000 this site — 1678 x 120 x 2100 — fell entirely
    // outside it. Plan view, which sits at 4x the radius, rendered an empty
    // frame, and pulling back to the 6x zoom limit in 3D made the buildings
    // vanish. Both read as the model failing to load.
    //
    // The far plane clears the furthest the controls can travel (6x radius)
    // plus the far side of the model itself, with headroom; the near plane
    // stays a small fraction of the radius so the depth buffer keeps enough
    // precision to separate one block from the next.
    camera.far = Math.max(bounds.radius * 12, 100)
    // radius/400, not radius/2000. A depth buffer spends most of its
    // precision close to the camera, so what matters is the near:far
    // *ratio*, and /2000 against a far of radius*12 is a 24,000:1
    // spread. On a per-building model that is survivable; on a whole
    // site — a 900-unit plot of shallow, near-coplanar slabs — it puts
    // the ground and everything sitting on it into the same depth
    // bucket, and the model renders as interleaved stripes of tarmac
    // and roof. /400 keeps the ratio near 4,800:1, which is clean, and
    // still lets the camera come closer than any unit is wide.
    camera.near = Math.max(bounds.radius / 400, 0.05)

    if (mode === '2d') {
      camera.position.set(target.x, target.y + bounds.radius * 4, target.z + 0.001)
      camera.zoom = homeFitZoom
    } else {
      const distance = defaultDistance(bounds, home, camera, size)
      camera.position.copy(target).add(new THREE.Vector3().setFromSphericalCoords(distance, ISO_POLAR, ISO_AZIMUTH))
    }

    // Unconditional: both branches now change clip planes, and the 2D branch
    // additionally changes zoom.
    camera.updateProjectionMatrix()

    goal.current.active = false
    controls.current.update()
    invalidate()
  }, [bounds, home, camera, size, mode, invalidate, homeFitZoom])

  const frameDefaultRef = useRef(frameDefault)
  frameDefaultRef.current = frameDefault

  // Deliberately NOT depending on `frameDefault`: it closes over the canvas
  // size, so every resize — a scrollbar appearing, entering fullscreen, a
  // phone rotating — used to re-run this and snap the camera back to default,
  // which reads as the view zooming out on its own.
  //
  // `camera` *is* a dependency, and has to be. Switching mode mounts a
  // different camera and drei's `makeDefault` swaps it into the store during
  // layout effects — after this component has rendered but before this effect
  // runs. On `mode` alone the effect therefore fired holding the *outgoing*
  // camera, so the newly mounted one was never positioned, zoomed or given
  // clip planes: it sat at the R3F default looking at the origin, with the
  // site a thousand units off screen. Plan view rendered an empty frame every
  // time. Re-running on the camera swap is what makes the ortho view exist.
  //
  // `homeKey` is the home's numbers rather than the home: frames are rebuilt
  // whenever unit data changes, with the same geometry in them, and a new
  // object each time would snap the camera back to default on every update.
  const homeKey = home ? `${home.center.map((n) => n.toFixed(1))}|${home.radius.toFixed(1)}` : ''
  useEffect(() => {
    frameDefaultRef.current()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bounds, mode, camera, resetSignal, homeKey])


  // Read through refs so the effect below can *use* the canvas size without
  // *re-running* on it. This is the same trap the default-framing effect above
  // documents: `size` and `planFitZoom` change on every resize, and a resize
  // is not a request to re-frame anything.
  //
  // The consequence of depending on them was worse here than there, because
  // this effect assigns `camera.zoom` outright in plan view. Anything that
  // resizes the canvas — a scrollbar appearing, entering fullscreen, a phone
  // rotating, or just the mobile URL bar hiding on scroll and changing what
  // `100dvh` means — therefore recomputed the fitted zoom and threw away
  // whatever zoom the visitor had set, which reads as the plan zooming itself
  // back in while they are trying to look at something.
  const planFitZoomRef = useRef(planFitZoom)
  planFitZoomRef.current = planFitZoom
  const sizeRef = useRef(size)
  sizeRef.current = size

  // Framing a unit deliberately keeps the viewer's current orbit angle and
  // only moves the target and distance. Snapping to a canonical angle throws
  // away the orientation they just chose, which reads as the app fighting them.
  //
  // A view that opens on a unit starts there. Flying needs somewhere to fly from,
  // and a camera that has not drawn yet has shown the visitor nothing.
  const placed = useRef(null)
  useEffect(() => {
    if (!controls.current) return
    const opening = placed.current !== camera
    if (bounds) placed.current = camera
    if (!focus) return
    const target = new THREE.Vector3(...focus.center)
    const siteRadius = bounds?.radius ?? 10

    // Plan view used to opt out of focusing entirely, and for a single
    // building that was right: every unit is already on screen, so flying
    // to one only takes the others away. A whole site is the opposite
    // case — drilling into a building is the entire point of the view,
    // and the plan is where a leasing map is actually read. An
    // orthographic camera cannot approach anything, so "closer" here
    // means zoom: scaled off the fit that frames the whole site, so a
    // building a tenth of the plot ends up filling roughly the frame.
    const isPlan = mode === '2d'
    const { distance, zoom } = focusGoal(focus, {
      siteRadius,
      isPlan,
      planFit: planFitZoomRef.current,
      canvas: sizeRef.current,
      camera,
      fitAspect: fixedZoom,
    })

    // Centred in the space under the menus, not behind them.
    if (isPlan && focus.whole) target.z -= (MENU_ROW - (buttonsBelow(size.width) ? BUTTON_ROW : 0)) / 2 / zoom

    if (opening || prefersReducedMotion()) {
      goal.current.active = false
      const direction = isPlan
        ? new THREE.Vector3(0, 1, 0.00025)
        : camera.position.clone().sub(controls.current.target).normalize()
      controls.current.target.copy(target)
      camera.position.copy(target).addScaledVector(direction, distance)
      if (zoom != null) {
        camera.zoom = zoom
        camera.updateProjectionMatrix()
      }
      controls.current.update()
    } else {
      goal.current = { target, distance, zoom, active: true, fresh: true }
    }
    invalidate()
    // `planFitZoom` and `size` are deliberately absent — see the refs above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, bounds, camera, mode, invalidate, focus?.whole ? resetSignal : 0])

  // Damping needs a *continuous* stream of frames to decay smoothly, but
  // frameloop="demand" only draws when something asks it to. Without this,
  // orbit and zoom advance one frame per input event and then stall, which is
  // what makes them feel steppy rather than fluid. Each control change opens a
  // ~0.75s window of frames; once the user stops, the window closes and the
  // GPU goes fully idle again, so the render-on-demand budget still holds.
  const settle = useRef(0)

  // Memoised because drei re-subscribes the controls' event listeners whenever
  // these props change identity — inline arrows would tear down and re-add
  // them on every render.
  const cancelEasing = useCallback(() => {
    goal.current.active = false
    onDragStart?.()
  }, [onDragStart])
  const keepFramesComing = useCallback(() => {
    settle.current = 45
  }, [])

  // How far the orbit target may travel from the site. Panning is the only
  // control with no natural limit — rotation wraps and zoom is already clamped
  // — so without this a single drag carries the buildings off screen and the
  // only way back is the recenter button. The margin is generous enough to put
  // any corner of the site comfortably in frame and tight enough that the
  // model never leaves it.
  const panLimit = useMemo(() => {
    const min = bounds?.box?.min
    const max = bounds?.box?.max
    if (!min || !max || ![...min, ...max].every(Number.isFinite)) return null
    const margin = (bounds.radius ?? 1) * 0.35
    return {
      min: min.map((value) => value - margin),
      max: max.map((value) => value + margin),
    }
  }, [bounds])

  useFrame((_, delta) => {
    const control = controls.current
    if (!control) return

    if (settle.current > 0) {
      settle.current -= 1
      invalidate()
    }

    // In plan view, pan travel is derived from the live orthographic frustum.
    // At the fitted zoom one axis normally has no travel at all; zooming in
    // creates only enough travel to reach the newly cropped edges. This keeps
    // the site in the viewport instead of letting it drift into empty ground.
    let activePanLimit = panLimit
    if (mode === '2d' && bounds?.box?.min && bounds?.box?.max) {
      const min = bounds.box.min
      const max = bounds.box.max
      const centerX = (min[0] + max[0]) / 2
      const centerY = (min[1] + max[1]) / 2
      const centerZ = (min[2] + max[2]) / 2
      const modelHalfWidth = (max[0] - min[0]) / 2
      const modelHalfDepth = (max[2] - min[2]) / 2
      const visibleHalfWidth = size.width / (2 * Math.max(camera.zoom, 0.001))
      const visibleHalfDepth = size.height / (2 * Math.max(camera.zoom, 0.001))
      const travelX = Math.max(0, modelHalfWidth - visibleHalfWidth)
      const travelZ = Math.max(0, modelHalfDepth - visibleHalfDepth)
      activePanLimit = {
        min: [centerX - travelX, centerY, centerZ - travelZ],
        max: [centerX + travelX, centerY, centerZ + travelZ],
      }
    }
    // Applied as a correction to both target and camera rather than by
    // rejecting the pan outright: moving them together holds the orbit angle
    // and distance exactly, so overshooting the edge feels like the view
    // resting against a wall instead of the camera swinging.
    if (activePanLimit) {
      const target = control.target
      const clamped = ['x', 'y', 'z'].map((axis, i) =>
        THREE.MathUtils.clamp(target[axis], activePanLimit.min[i], activePanLimit.max[i]),
      )
      if (clamped[0] !== target.x || clamped[1] !== target.y || clamped[2] !== target.z) {
        camera.position.add(
          new THREE.Vector3(clamped[0] - target.x, clamped[1] - target.y, clamped[2] - target.z),
        )
        target.set(clamped[0], clamped[1], clamped[2])
        control.update()
        invalidate()
      }
    }

    if (!goal.current.active) return

    // By the clock, not by the frame: a fixed share of the way each frame took a
    // slow phone many times longer to arrive. The first frame after a pause
    // carries the whole pause as its delta, so it counts as one ordinary frame.
    const elapsed = goal.current.fresh ? 1 / 60 : Math.min(delta, 0.1)
    goal.current.fresh = false
    const ease = 1 - (1 - 0.14) ** (elapsed * 60)

    control.target.lerp(goal.current.target, ease)
    // Straight down in plan: the camera's own offset degenerates when it
    // is already overhead, and normalising a near-zero vector yields NaN,
    // which puts the camera nowhere and blanks the view.
    const direction = goal.current.zoom != null
      ? new THREE.Vector3(0, 1, 0.00025).normalize()
      : camera.position.clone().sub(control.target).normalize()
    const distance = THREE.MathUtils.lerp(camera.position.distanceTo(control.target), goal.current.distance, ease)
    camera.position.copy(control.target).addScaledVector(direction, distance)

    // Orthographic "approach" — see the focus effect.
    let zoomSettled = true
    if (goal.current.zoom != null && camera.isOrthographicCamera) {
      camera.zoom = THREE.MathUtils.lerp(camera.zoom, goal.current.zoom, ease)
      camera.updateProjectionMatrix()
      zoomSettled = Math.abs(camera.zoom - goal.current.zoom) < goal.current.zoom * 0.005
    }
    control.update()

    if (
      zoomSettled &&
      control.target.distanceTo(goal.current.target) < 0.02 &&
      Math.abs(distance - goal.current.distance) < 0.02
    ) {
      goal.current.active = false
    }
    invalidate()
  })

  const radius = bounds?.radius ?? 10

  // How close the camera may come. It has to clear the *tightest* thing the
  // viewer can be asked to frame, which on a whole-site model is nothing like
  // a fraction of the site.
  //
  // This was `radius * 0.4`, tuned when every model here was a single
  // building — where the site radius and the thing being looked at are the
  // same order of magnitude, so 0.4 is genuinely close. A whole-site export
  // broke that assumption: Centro Plaza measures 1678 x 120 x 2100, so the
  // floor landed at ~538 while focusing one terrace asked for ~140. The
  // camera stopped roughly four times further out than the frame it had just
  // been given, and no amount of scrolling closed the gap — which is what
  // "I need to zoom more to see the units" was.
  //
  // So the floor follows the focus when there is one, at a quarter of the
  // framed distance, leaving real travel to push past the automatic frame and
  // read a unit up close. With nothing focused it falls back to a small
  // fraction of the site. Both stay well clear of the near plane, which
  // `frameDefault` puts at `radius / 400`.
  //
  // `fixedZoom` replaces all of that with one rule: the closest the camera may
  // come is the frame it is resting at — the buildings by default, the open
  // building or unit once one is picked. Zooming out is free, up to
  // `maxDistance`; zooming back in stops at the frame, so a scroll can neither
  // lose the visitor in a wall nor leave them further in than the view
  // they were given. A hair under, so the easing that settles on the frame
  // is never clamped against it.
  const zoomInLimit = useMemo(() => {
    if (!fixedZoom || !bounds) return null
    if (focus) {
      const goal = focusGoal(focus, { siteRadius: radius, isPlan: mode === '2d', planFit: planFitZoom, canvas: size, camera, fitAspect: true })
      // The whole building is the resting view; one unit can still be looked at closely.
      return focus.whole ? { distance: goal.distance * 0.3, zoom: goal.zoom && goal.zoom * 4 } : goal
    }
    return { distance: defaultDistance(bounds, home, camera, size), zoom: homeFitZoom }
  }, [fixedZoom, bounds, focus, home, radius, mode, planFitZoom, homeFitZoom, size, camera])

  const minDistance = useMemo(() => {
    if (zoomInLimit) return zoomInLimit.distance * 0.97
    const siteFloor = radius * 0.02
    if (!focus) return siteFloor
    return Math.min(siteFloor, fitDistance(focus.radius, camera, size) * 0.25)
  }, [zoomInLimit, radius, focus, camera, size])

  // Which gesture the primary drag performs. Plan view is forced to pan
  // whatever the toggle says: rotation is disabled there, so leaving the
  // primary drag bound to it makes the one obvious gesture do nothing at all.
  const panFirst = navMode === 'pan' || mode === '2d'

  // three-stdlib's OrbitControls writes `touch-action: none` onto the element
  // it listens on (R3F's event layer, inside the viewer) every time it
  // connects, which overrides anything set on the container: a phone could
  // not scroll the page past the viewer at all. Re-applied after every render
  // rather than once, because the controls reconnect when they remount on a
  // mode switch, and child effects (the connect) run before this one.
  useEffect(() => {
    const element = controls.current?.domElement
    if (element) element.style.touchAction = fullscreen ? 'none' : 'pan-y'
  })

  // Damping keeps the camera gliding after the hand has stopped. That drift
  // is motion the visitor did not make, which is what reduced motion asks us
  // not to add — so with it set, the camera stops where the gesture stops.
  // The focus fly-to above already jumps instead of easing for the same
  // reason.
  const damp = !prefersReducedMotion()

  return (
    <OrbitControls
      key={mode}
      ref={controls}
      makeDefault
      enableDamping={damp}
      dampingFactor={0.08}
      rotateSpeed={0.65}
      zoomSpeed={0.8}
      zoomToCursor
      enableRotate={mode === '3d'}
      // World-space panning, not screen-space: a site is explored by sliding
      // along the ground, and screen-space panning would lift the camera off
      // the ground plane the moment the view is tilted.
      screenSpacePanning={false}
      // Panning is otherwise buried on the right button and on two fingers,
      // which no visitor discovers. The toggle promotes it to the primary
      // drag and demotes rotation to the secondary one, so both gestures stay
      // reachable in either mode.
      mouseButtons={{
        LEFT: panFirst ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: panFirst ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN,
      }}
      touches={{
        ONE: panFirst ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE,
        TWO: panFirst && mode === '3d' ? THREE.TOUCH.DOLLY_ROTATE : THREE.TOUCH.DOLLY_PAN,
      }}
      // The moment the user touches the controls, abandon any in-flight camera
      // easing. Otherwise selecting a unit and then immediately grabbing to
      // rotate leaves the easing still pulling distance toward its goal every
      // frame — which feels exactly like the view zooming itself out from
      // under you.
      onStart={cancelEasing}
      onEnd={onDragEnd}
      onChange={keepFramesComing}
      // Clamped so the camera can never end up beneath the site looking up
      // through the ground, which is disorienting and impossible to recover
      // from without the reset button.
      minPolarAngle={mode === '2d' ? 0 : 0.15}
      maxPolarAngle={mode === '2d' ? 0 : THREE.MathUtils.degToRad(80)}
      // Wide enough that there is real travel in both directions: the default
      // framing sits at ~2.9x radius, so the old 4x ceiling gave almost no
      // room to pull back.
      minZoom={mode === '2d' ? planFitZoom : 0}
      maxZoom={mode === '2d' ? (zoomInLimit ? Math.max(zoomInLimit.zoom ?? 0, planFitZoom) * 1.03 : planFitZoom * 6) : Infinity}
      minDistance={minDistance}
      maxDistance={radius * 6}
    />
  )
}

/* ── failure handling ──────────────────────────────────────────────────── */

// Inside the Canvas, so a model that fails to load or parse is caught here
// rather than tearing down the renderer. The caller decides what to show —
// the sections swap in their fallback with a Retry (see useViewerState).
class ModelErrorBoundary extends Component {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error) {
    this.props.onError?.(error, 'load')
  }

  render() {
    return this.state.failed ? null : this.props.children
  }
}

/* ── viewer ────────────────────────────────────────────────────────────── */

export default function ModelViewer({
  url,
  units,
  bindings,
  // Whole-site models pass their own resolution (reconcileSite() +
  // toViewerEntries() in siteModel.js) instead of `units`/`bindings` — see
  // the Model() component's `unitByMesh` for how the two paths converge.
  siteEntries,
  // Mesh names belonging to the building currently drilled into. Everything
  // outside the set recedes — dimmed to context, or hidden entirely when
  // `isolateFocus` is set. Null means "show the whole site equally".
  focusMeshes = null,
  isolateFocus = false,
  // The floor to show of the building drilled into, from 0 at the ground. Null
  // follows the open unit.
  floor = null,
  // Which entry kinds get a label pill. Null labels everything.
  labelKinds = null,
  // Bumped by the parent to re-frame the whole model — used when the
  // visitor steps back out of a building to the site as a whole, which
  // clears `focus` and would otherwise leave the camera where it was.
  resetToken = 0,
  // Entry indexes the camera frames before anything is picked, in place of the
  // whole model. A whole-site export is mostly road and ground — Centro
  // Plaza's is a mile of it around a plaza a tenth the size — so framing the
  // model's own bounds leaves the buildings a speck in the middle of the view.
  // Null keeps the old behaviour, which is right for a single-building model.
  homeIndexes = null,
  // Entry indexes to keep in view whatever is selected: a unit's own page shows
  // its whole building, with the unit lit up in it.
  wholeIndexes = null,
  // The compass and the direction under it.
  compass = true,
  // Stops the zoom-in at the frame the camera is resting at; zooming out stays
  // free. Off by default: the admin tags units close up, and needs to.
  fixedZoom = false,
  // Drawn inside the viewer's own container, so it survives fullscreen. The
  // caller positions it.
  toolbar = null,
  // A whole-site export carries its own ground slab, so the viewer's apron
  // would sit inside it and z-fight. Set for site models, never for the
  // per-building ones, which genuinely have no ground of their own.
  groundless = false,
  selection = NO_SELECTION,
  onSelect,
  statusFilter,
  flaggedMeshes,
  onMeshClick,
  onModelReady,
  onCaptureReady,
  onFacings,
  // Told which floor each unit is on: a Map of entry index to `{ floor, floors }`,
  // holding only the units of buildings with more than one.
  onFloors,
  onError,
  // Degrees clockwise about the world up. A display transform only — see the
  // note where it is applied. `null` means the admin has not set an
  // orientation, which is what suppresses the compass: a compass that points
  // at an unverified north is worse than no compass.
  orientation = null,
  defaultMode = '2d',
  height = 'h-[420px] md:h-[560px]',
  // Forces the site apron's palette instead of following the visitor's theme.
  // The admin passes `true`: its panels are dark whatever the site theme is, so
  // an editor in light mode would otherwise get a pale plan in a dark chrome.
  darkGround,
  // Both only dress the loading overlay: the still the visitor pressed on
  // stays on screen under it, and the size says why the wait is a wait.
  poster = null,
  fileSize = null,
  // What the visitor is choosing between: units in a building, lots on land.
  noun = 'unit',
}) {
  const containerRef = useRef(null)
  const { isDark } = useTheme()
  const groundIsDark = darkGround ?? isDark
  const [hovered, setHovered] = useState(null)
  const [showLabels, setShowLabels] = useState(true)
  // Plan view first. A leasing map answers "which unit, and is it free" before
  // it answers "what does it look like", and a top-down plan answers the first
  // question immediately — no orbiting to work out what you are looking at.
  // 3D is one tap away for the second question. The admin overrides this.
  const [mode, setMode] = useState(defaultMode)
  // Rotate stays the default *within* 3D: it is what reads as "3D". Plan view
  // overrides this to pan regardless, since rotation is disabled there.
  const [navMode, setNavMode] = useState('orbit')
  const [resetSignal, setResetSignal] = useState(0)
  // Folded into the same signal the recenter button uses, so there is one
  // path back to the default framing rather than two.
  const firstReset = useRef(true)
  useEffect(() => {
    if (firstReset.current) { firstReset.current = false; return }
    setResetSignal((n) => n + 1)
  }, [resetToken])
  const [frames, setFrames] = useState(null)
  // Compass bearing each unit faces, once the model has measured them.
  const [facings, setFacings] = useState(null)
  const handleFacings = useCallback(
    (next) => {
      setFacings(next)
      onFacings?.(next)
    },
    [onFacings],
  )
  const [bounds, setBounds] = useState(null)
  // Which model has finished loading, rather than a boolean, so an admin who
  // replaces the file gets the overlay again instead of a blank canvas.
  const [readyUrl, setReadyUrl] = useState(null)
  // And which one failed. The public sections unmount the viewer on failure
  // and show their own fallback; the admin's previews keep it mounted, so the
  // viewer has to say so itself rather than leave the overlay up forever.
  const [failure, setFailure] = useState(null)
  const failed = failure?.url === url
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [dragging, setDragging] = useState(false)

  // Whether the visitor has tapped the viewer, which is when a phone is told
  // how to move it. One finger up or down always scrolls the page, tapped or
  // not: the viewer is half a phone's screen, and a page that stops moving
  // under the thumb reads as broken. Sideways turns the model, and two fingers
  // move and zoom it. Full screen has no page to scroll, so there every
  // gesture is the model's.
  //
  // A tap is a pointerup close to where the press began, so a swipe that
  // starts here to scroll past is not one.
  const [engaged, setEngaged] = useState(false)
  const press = useRef(null)
  const onPressStart = (event) => {
    press.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }
  const onPressEnd = (event) => {
    const start = press.current
    press.current = null
    if (start?.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) < TAP_SLOP) {
      setEngaged(true)
    }
  }
  useEffect(() => {
    if (!engaged) return undefined
    const release = (event) => {
      if (!containerRef.current?.contains(event.target)) setEngaged(false)
    }
    document.addEventListener('pointerdown', release)
    return () => document.removeEventListener('pointerdown', release)
  }, [engaged])

  // `frameloop="demand"` is the right idle behaviour but the wrong interactive
  // one: it draws one frame per input event, so damped orbit advances in steps
  // instead of gliding. While the pointer is over the viewer we run a real
  // 60fps loop, and drop back to demand a beat after it leaves — so the GPU
  // still goes fully idle for a visitor who is only scrolling past.
  const [live, setLive] = useState(false)
  const idleTimer = useRef(null)

  const wake = useCallback(() => {
    clearTimeout(idleTimer.current)
    setLive(true)
  }, [])

  const sleepSoon = useCallback(() => {
    clearTimeout(idleTimer.current)
    idleTimer.current = setTimeout(() => setLive(false), 1200)
  }, [])

  useEffect(() => () => clearTimeout(idleTimer.current), [])

  // A drag that starts inside the viewer keeps the loop live even if the
  // pointer wanders outside it mid-gesture.
  const startDrag = useCallback(() => {
    wake()
    setDragging(true)
    setHovered(null)
  }, [wake])

  const endDrag = useCallback(() => {
    setDragging(false)
    sleepSoon()
  }, [sleepSoon])

  const handleError = useCallback(
    (error, reason = 'load') => {
      setFailure({ url, reason })
      if (onError) onError(error, reason)
      else reportError(error, { where: 'model-viewer', reason, url })
    },
    [onError, url],
  )
  const file = useModelFile(url, handleError)
  // The context-loss listener is attached once, when the canvas is created,
  // and has to reach the current handler rather than the one from then.
  const handleErrorRef = useRef(handleError)
  handleErrorRef.current = handleError
  // R3F forces a context loss itself when it disposes an unmounted canvas,
  // half a second after the fact. That one is housekeeping, not a failure —
  // reported, it overwrote the real reason the viewer was unmounted ("didn't
  // load") with "interrupted".
  const unmounted = useRef(false)
  useLayoutEffect(() => {
    unmounted.current = false
    return () => {
      unmounted.current = true
    }
  }, [])

  const handleReady = useCallback(
    (payload) => {
      // Kept as the same object when nothing moved. The admin rebuilds the
      // scene on every tag (which shapes are addressable changed), and new
      // bounds with identical numbers re-ran the camera framing — the view
      // snapped back to default after each click of a building-by-building,
      // unit-by-unit tagging pass.
      setBounds((previous) =>
        previous && JSON.stringify(previous) === JSON.stringify(payload.bounds) ? previous : payload.bounds,
      )
      setReadyUrl(url)
      onModelReady?.(payload.meshNames)
    },
    [onModelReady, url],
  )

  const selected = useMemo(() => new Set(selection), [selection])

  // What the camera flies to. With several units selected it is the frame that
  // holds all of them, which is the whole point of comparing on a plan: you
  // want the two shops you are weighing up on screen together, not the camera
  // parked on whichever you happened to tap last.
  const focus = useMemo(() => {
    if (!frames) return null
    if (wholeIndexes?.length && bounds) {
      const whole = wholeIndexes.map((index) => frames.get(index)).filter((frame) => frame && frame.radius < bounds.radius * OVERSIZE_SHARE)
      if (whole.length) return wholeFrame(whole)
    }
    if (!selection.length) return null
    const picked = selection.map((index) => frames.get(index)).filter(Boolean)
    if (!picked.length) return null
    // Identity matters here — CameraRig re-frames whenever `focus` changes —
    // so a single selection returns the stored frame rather than a copy of it.
    if (picked.length === 1) return picked[0]

    return unionFrames(picked)
  }, [frames, selection, wholeIndexes, bounds])

  const home = useMemo(() => {
    if (!frames || !bounds || !homeIndexes?.length) return null
    // A frame that is most of the model by itself is not a building: it is a
    // ground slab or a stretch of road that was tagged as one, and framing it
    // frames the whole site — the thing `homeIndexes` exists to avoid. Centro
    // Plaza's Building 2 carries one. Skipped here rather than trusted, so a
    // single bad tag cannot undo the framing for the rest.
    const picked = homeIndexes
      .map((index) => frames.get(index))
      .filter((frame) => frame && frame.radius < bounds.radius * OVERSIZE_SHARE)
    return picked.length ? unionFrames(picked) : null
  }, [frames, bounds, homeIndexes])

  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === containerRef.current)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  // iPhone Safari implements the Fullscreen API on <video> only — an arbitrary
  // element has no `requestFullscreen` at all, so the optional call below is a
  // silent no-op there. That left the control drawn on the one platform where
  // the panel is most cramped, and pressing it did nothing; it now asks before
  // drawing itself rather than offering an action the browser cannot perform.
  const canFullscreen =
    typeof document !== 'undefined' &&
    Boolean(document.fullscreenEnabled) &&
    typeof Element !== 'undefined' &&
    typeof Element.prototype.requestFullscreen === 'function'

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.()
    else containerRef.current?.requestFullscreen?.()
  }

  // Mirrors CameraRig's `panFirst`: the hand shows exactly when a primary drag
  // moves the site rather than orbits it. Plan view is always in that state,
  // because rotation is disabled there.
  const handCursor = navMode === 'pan' || mode === '2d'

  // `0` is a real orientation (north already up), so this checks for a value
  // rather than truthiness.
  const hasOrientation = orientation != null && Number.isFinite(orientation)
  const dialRef = useRef(null)
  const headingRef = useRef(null)

  // What the compass says about the selection, which it can only do for one
  // unit at a time — several at once face several ways.
  const facing = useMemo(() => {
    if (!hasOrientation || selection.length !== 1) return null
    const index = selection[0]
    const bearing = facings?.get(index)
    if (!Number.isFinite(bearing)) return null
    const label = siteEntries
      ? siteEntries.find((entry) => entry.index === index && entry.kind === 'unit')?.label
      : units?.find((unit) => unit.index === index)?.label
    return { bearing, text: `${formatUnitLabel(label) || 'Unit'} faces ${bearingLabel(bearing)}` }
  }, [hasOrientation, selection, facings, siteEntries, units])
  const compassLabel = !hasOrientation
    ? 'Compass — direction not set for this model'
    : facing
      ? `Compass. ${facing.text}`
      : 'Compass — north is marked N'

  const chip = useMemo(() => {
    // A hover carrying no unit is a binding-mode highlight: it colours the
    // shape under the cursor but has nothing to put in a tooltip.
    if (!hovered?.unit || !containerRef.current) return null
    const rect = containerRef.current.getBoundingClientRect()
    return {
      unit: hovered.unit,
      left: hovered.clientX - rect.left,
      top: hovered.clientY - rect.top,
    }
  }, [hovered])

  return (
    <div
      ref={containerRef}
      // The site runs Lenis smooth scroll, which swallows wheel and touch
      // events globally — so a wheel over the model scrolled the page instead
      // of zooming, and the scroll animation competed with the render loop for
      // the main thread, which is a large part of why orbiting felt heavy.
      // `data-lenis-prevent` makes Lenis ignore gestures that start in here.
      data-lenis-prevent
      onPointerEnter={wake}
      onPointerLeave={sleepSoon}
      onPointerDown={onPressStart}
      onPointerUp={onPressEnd}
      onPointerCancel={() => {
        press.current = null
      }}
      // `pan-y` hands up-and-down swipes to the page. Set here and, where it
      // actually counts, on the controls' own element — see CameraRig. Nothing
      // sets `overscroll-behavior: contain`: Chrome applies it to a box that
      // cannot scroll as well, and the page then never moves.
      style={{ touchAction: isFullscreen ? 'none' : 'pan-y' }}
      // `isolate` is load-bearing, not cosmetic: `relative` alone leaves
      // z-index:auto, so descendants compete with the whole page. Isolating
      // means nothing inside the viewer can ever paint over the navbar or the
      // mobile nav overlay, whatever z-index a library reaches for.
      className={`relative isolate overflow-hidden rounded-2xl border border-[var(--color-site-line)] bg-site-surface-alt ${isFullscreen ? 'h-screen' : height}`}
    >
      <Canvas
        frameloop={live ? 'always' : 'demand'}
        dpr={[1, 1.6]}
        // The hand tool made visible. Without a cursor the pan mode is a
        // button that silently changes what a drag does, which is the kind of
        // mode you forget you are in; grab/grabbing says it before you drag
        // and confirms it while you do. Applied to the canvas wrapper only, so
        // the control buttons keep their own pointer.
        style={{ cursor: handCursor ? (dragging ? 'grabbing' : 'grab') : undefined }}
        gl={{
          antialias: true,
          powerPreference: 'high-performance',
          // Transparent, so the panel's ground is the container's `bg-site-surface-alt`
          // and follows the theme. Opaque was cheaper, but it clears to black
          // whatever the CSS says — the reason an earlier attempt to light this
          // panel by restyling the wrapper had no visible effect at all.
          alpha: true,
          stencil: false,
          // Only for the admin capture flow — keeping the drawing buffer around
          // costs memory and bandwidth on every frame, so visitors never pay it.
          preserveDrawingBuffer: Boolean(onCaptureReady),
        }}
        onCreated={({ gl }) => {
          // iOS drops the context of a backgrounded tab, and phones evict
          // the oldest when too many are live. Reported as its own reason:
          // a Retry mounts a fresh canvas, so this one is recoverable.
          gl.domElement.addEventListener('webglcontextlost', (event) => {
            event.preventDefault()
            if (!unmounted.current) handleErrorRef.current(new Error('WebGL context lost'), 'context')
          })
          onCaptureReady?.(
            () => new Promise((resolve) => gl.domElement.toBlob(resolve, 'image/jpeg', 0.85)),
          )
        }}
      >
        {mode === '2d' ? (
          <OrthographicCamera makeDefault near={0.1} far={5000} />
        ) : (
          <PerspectiveCamera makeDefault fov={42} near={0.1} far={5000} />
        )}

        {/* No shadow maps. They are the single most expensive thing available
            and contribute nothing to flat massing — depth reads from the
            hemisphere gradient and the model's own baked AO. */}
        <hemisphereLight args={['#ffffff', '#4a5560', 1.15]} />
        <directionalLight position={[1, 2, 1.4]} intensity={1.5} />
        <directionalLight position={[-1.5, 1, -1]} intensity={0.4} />

        {!groundless && <SiteGround bounds={bounds} dark={groundIsDark} />}

        {/* Keyed on the URL, so a replaced model gets a clean boundary
            rather than inheriting the last one's failure. */}
        <ModelErrorBoundary key={url} onError={handleError}>
          {/* Null because a canvas has no DOM to fall back to; the loading
              overlay below the canvas is what the visitor sees instead. */}
          <Suspense fallback={null}>
            {file && <Model
              url={file}
              units={units}
              bindings={bindings}
              siteEntries={siteEntries}
              dark={groundIsDark}
              focusMeshes={focusMeshes}
              isolateFocus={isolateFocus}
              floor={floor}
              labelKinds={labelKinds}
              rotation={orientation ?? 0}
              selected={selected}
              hoveredName={hovered?.name ?? null}
              statusFilter={statusFilter}
              // Each drei <Html> label writes a CSS transform every frame.
              // Nine of them during a drag is real main-thread cost for
              // something you cannot read while the model is moving anyway.
              showLabels={showLabels && !dragging}
              compass={compass}
              flaggedMeshes={flaggedMeshes}
              onHover={setHovered}
              onSelect={onSelect}
              onMeshClick={onMeshClick}
              onReady={handleReady}
              onFrames={setFrames}
              onFacings={handleFacings}
              onFloors={onFloors}
            />}
          </Suspense>
        </ModelErrorBoundary>

        <CameraRig
          bounds={bounds}
          focus={focus}
          home={home}
          fixedZoom={fixedZoom}
          mode={mode}
          navMode={navMode}
          resetSignal={resetSignal}
          fullscreen={isFullscreen}
          onDragStart={startDrag}
          onDragEnd={endDrag}
        />

        {compass && hasOrientation && <CompassNeedle dialRef={dialRef} headingRef={headingRef} bounds={bounds} />}
      </Canvas>

      {failed ? (
        <div role="status" className="absolute inset-0 z-20 flex items-center justify-center bg-site-surface-alt p-6 text-center">
          <p className="max-w-xs font-site-body text-[13px] leading-relaxed text-site-content/75">
            {failure.reason === 'context'
              ? 'The 3D view was interrupted. Reload the page to bring it back.'
              : 'The 3D model didn’t load. Reload the page to try again.'}
          </p>
        </div>
      ) : (
        readyUrl !== url && <LoadingOverlay poster={poster} fileSize={fileSize} />
      )}

      {/* A compass, not a picture of one. Once the model's angle is set the rose
          turns with the camera — in plan view and in 3D — so N is always the
          real north on screen; the small mark at its top is the way the view is
          looking. Pick one unit and an arrow on the rim shows which way it
          faces, and the line beneath says so. Until the angle is set it is held
          still and dimmed: it knows nothing, and says so, rather than pointing
          up and calling it north. */}
      {compass && (
      <div
        role="img"
        aria-label={compassLabel}
        title={compassLabel}
        className="pointer-events-none absolute bottom-4 right-4 z-10 flex flex-col items-end gap-1.5"
      >
        <div
          className={`relative size-[4.75rem] rounded-full border border-[var(--color-site-line-inv)] bg-site-void/85 shadow-[0_12px_30px_-18px_rgba(0,0,0,.8)] backdrop-blur ${hasOrientation ? '' : 'opacity-60'}`}
        >
          <span aria-hidden className="absolute -top-1 left-1/2 size-2 -translate-x-1/2 rotate-45 border-b border-r border-site-bone/70 bg-site-void" />
          <div ref={dialRef} className="absolute inset-0 transition-none">
            <svg viewBox="0 0 100 100" aria-hidden className="absolute inset-0 size-full">
              {[30, 60, 120, 150, 210, 240, 300, 330].map((deg) => (
                <line key={deg} x1="50" y1="4" x2="50" y2="9" transform={`rotate(${deg} 50 50)`} className="stroke-site-bone/35" strokeWidth="1.4" strokeLinecap="round" />
              ))}
              {hasOrientation && (
                <>
                  <polygon points="50,29 55.5,50 44.5,50" className="fill-site-ember" />
                  <polygon points="50,71 55.5,50 44.5,50" className="fill-site-bone/25" />
                </>
              )}
              {facing && <path transform={`rotate(${facing.bearing} 50 50)`} d="M50 0.5 L57.5 13 L50 9 L42.5 13 Z" className="fill-site-accent-soft" />}
            </svg>
            {!hasOrientation && (
              <span aria-hidden className="absolute inset-0 flex items-center justify-center font-site-display text-lg font-bold text-site-bone/50">
                ?
              </span>
            )}
            {(hasOrientation ? [
              ['N', 'left-1/2 top-[8px] -translate-x-1/2', 'text-site-ember'],
              ['E', 'right-[9px] top-1/2 -translate-y-1/2', 'text-site-bone/70'],
              ['S', 'bottom-[8px] left-1/2 -translate-x-1/2', 'text-site-bone/70'],
              ['W', 'left-[9px] top-1/2 -translate-y-1/2', 'text-site-bone/70'],
            ] : []).map(([letter, place, tone]) => (
              <span key={letter} aria-hidden className={`absolute ${place}`}>
                <span className={`block font-site-body text-[9px] font-bold leading-none ${tone}`} style={{ transform: 'rotate(calc(var(--rose, 0deg) * -1))' }}>
                  {letter}
                </span>
              </span>
            ))}
          </div>
        </div>
        {hasOrientation && (
          <div className="rounded-full border border-[var(--color-site-line-inv)] bg-site-void/85 px-2.5 py-1 font-site-body text-[10px] font-bold uppercase tracking-[0.1em] text-site-bone/80 backdrop-blur">
            {facing ? <span className="text-site-accent-soft">{facing.text}</span> : <span ref={headingRef}>View N</span>}
          </div>
        )}
      </div>
      )}

      {engaged && !isFullscreen && (
        <p className="pointer-events-none absolute bottom-[4.25rem] left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-full bg-site-void/85 px-3 py-1.5 font-site-body text-[11px] font-semibold text-site-bone/85 sm:hidden">
          Two fingers to move
        </p>
      )}

      <div className="pointer-events-none absolute bottom-4 left-1/2 z-10 hidden -translate-x-1/2 rounded-full border border-[var(--color-site-line-inv)] bg-site-void/75 px-4 py-2 font-site-body text-[10px] font-bold uppercase tracking-[0.1em] text-site-bone/65 backdrop-blur sm:block">
        {mode === '2d' ? `Drag to pan · select a ${noun}` : `Drag to explore · select a ${noun}`}
      </div>
      {/* Hover chip lives in the DOM rather than in the scene: it stays crisp
          at any zoom and costs nothing to render. Suppressed on touch, where
          there is no hover and the detail panel does this job. */}
      {chip && (
        <div
          className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-[calc(100%+14px)] rounded-lg border border-[var(--color-site-line)] bg-site-surface/95 px-3 py-2 shadow-xl"
          style={{ left: chip.left, top: chip.top }}
        >
          <div className="flex items-center gap-2">
            {/* Road/building entries (whole-site model) have no status to
                swatch — a plain dot in their own fixed colour instead. */}
            <span
              aria-hidden
              className={`size-2 rounded-sm ${chip.unit.kind && chip.unit.kind !== 'unit' ? '' : unitStatusMeta(chip.unit.status).swatch}`}
              style={
                chip.unit.kind === 'road'
                  ? { backgroundColor: ROAD_HEX }
                  : chip.unit.kind === 'building'
                    ? { backgroundColor: BUILDING_HEX }
                    : undefined
              }
            />
            <span className="font-site-display text-sm font-medium text-site-content">{chip.unit.label}</span>
          </div>
          <div className="mt-0.5 font-site-body text-[11px] text-site-content/70">
            {chip.unit.kind === 'road' ? 'Road' : chip.unit.kind === 'building' ? 'Building' : unitTag(chip.unit.unit ?? chip.unit).label}
            {(!chip.unit.kind || chip.unit.kind === 'unit') && formatArea((chip.unit.unit ?? chip.unit).size)
              ? ` · ${formatArea((chip.unit.unit ?? chip.unit).size)}`
              : ''}
            {(chip.unit.unit ?? chip.unit).tenant ? ` · ${(chip.unit.unit ?? chip.unit).tenant}` : ''}
          </div>
        </div>
      )}

      <div className={`absolute bottom-4 left-4 z-10 flex flex-col gap-1.5 ${compass ? '' : 'max-sm:flex-row'}`}>
        <ViewerButton hidden={!canFullscreen} label="Toggle fullscreen" onClick={toggleFullscreen}>
          {isFullscreen ? '⤡' : '⤢'}
        </ViewerButton>
        <ViewerButton label="Recenter view" onClick={() => setResetSignal((n) => n + 1)}>
          ⌖
        </ViewerButton>
        <ViewerButton
          // Hidden in plan view, where the primary drag already pans and the
          // toggle would be a control with nothing to switch.
          hidden={mode === '2d'}
          label={navMode === 'pan' ? 'Drag to rotate' : 'Hand tool — drag to move the model'}
          active={navMode === 'pan'}
          onClick={() => setNavMode((m) => (m === 'pan' ? 'orbit' : 'pan'))}
        >
          <HandIcon />
        </ViewerButton>
        <ViewerButton
          label={showLabels ? `Hide ${noun} labels` : `Show ${noun} labels`}
          active={showLabels}
          onClick={() => setShowLabels((v) => !v)}
        >
          ⌗
        </ViewerButton>
      </div>

      {/* The one control that changes what the visitor is looking at, so it is
          a labelled button in its own corner rather than another glyph in the
          stack of view options. Its old form — a 11px square reading "3D" —
          was the only route from the plan into the model, and nothing about it
          said so. Same corner in both modes, so it never moves out from under
          the pointer that just used it. */}
      <button
        type="button"
        onClick={() => setMode((m) => (m === '3d' ? '2d' : '3d'))}
        aria-label={mode === '2d' ? 'Switch to 3D' : 'Switch to 2D'}
        // Icon-only on a phone, so a toolbar beside it can share its line; and
        // no hover-expanded label while there is one, which would slide under
        // the first control in it.
        className="group absolute left-4 top-4 z-30 flex min-h-11 items-center gap-2 overflow-hidden rounded-full border border-white/12 bg-black/58 px-4 py-2.5 font-site-body text-[11px] font-bold uppercase tracking-[0.12em] text-site-bone shadow-[0_14px_32px_-22px_rgba(0,0,0,.9)] backdrop-blur-xl transition-[background-color,border-color,transform,translate,scale,rotate] duration-300 ease-brand hover:-translate-y-0.5 hover:border-white/30 hover:bg-black/72 active:translate-y-0 max-sm:w-11 max-sm:justify-center max-sm:px-0"
      >
        <span className="transition-transform duration-300 ease-brand group-hover:rotate-12">{mode === '2d' ? <CubeIcon /> : <PlanIcon />}</span>
        <span className="flex min-w-0 items-center overflow-hidden max-sm:hidden">
          <span className={`max-w-10 whitespace-nowrap opacity-100 transition-[max-width,opacity,transform,translate,scale,rotate] duration-300 ease-brand ${toolbar ? '' : 'group-hover:max-w-0 group-hover:-translate-y-2 group-hover:opacity-0'}`}>{mode === '2d' ? '3D' : '2D'}</span>
          {!toolbar && <span className="max-w-0 translate-y-2 overflow-hidden whitespace-nowrap opacity-0 transition-[max-width,opacity,transform,translate,scale,rotate] duration-300 ease-brand group-hover:max-w-28 group-hover:translate-y-0 group-hover:opacity-100">{mode === '2d' ? 'Switch to 3D' : 'Switch to 2D'}</span>}
        </span>
      </button>

      {toolbar}
    </div>
  )
}

// An isometric box for "3D" and a stack of rooms for "plan". Both drawn for
// the same reason as the hand: the glyphs that would do this job do not render
// consistently, and this button is too load-bearing to risk a tofu box.
function CubeIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className="size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z" />
      <path d="M4 7.5 12 12l8-4.5M12 12v9" />
    </svg>
  )
}

function PlanIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className="size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3.5" y="3.5" width="17" height="17" rx="1.5" />
      <path d="M3.5 10h10M13.5 3.5v17M13.5 15h7" />
    </svg>
  )
}

// The other controls are unicode glyphs, but no hand renders reliably across
// the fonts this site ships. Drawn instead, at the same optical weight — and a
// hand rather than a four-way arrow because it is the same tool every map and
// drawing app calls a hand, and it matches the grab cursor the mode turns on.
function HandIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className="size-[18px]"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9 11V5.6a1.4 1.4 0 0 1 2.8 0V11" />
      <path d="M11.8 10.6V4.4a1.4 1.4 0 0 1 2.8 0v6.2" />
      <path d="M14.6 11V6.2a1.4 1.4 0 0 1 2.8 0V14a6 6 0 0 1-6 6h-.6a5 5 0 0 1-3.6-1.6l-3.2-3.6a1.4 1.4 0 0 1 2-2L9 14.4V11" />
    </svg>
  )
}

/**
 * What the viewer shows while the model downloads and is prepared.
 *
 * It used to show nothing: Suspense inside a canvas has no DOM to fall back
 * to, so a 4.7 MB model meant seconds of an empty grey box that read as
 * broken. Progress comes from three's loading manager, which counts files
 * rather than bytes, so a single .glb reads as "loading" and then
 * "preparing". That is still the honest split — the second phase (parsing,
 * merging, framing) is real time on a phone.
 */
function LoadingOverlay({ poster, fileSize }) {
  const { active, progress, total } = useProgress()
  // A percentage only means something across several files — a model with
  // embedded textures. One file reads 0 and then 100, so it gets a pulse.
  const percent = active && total > 1 && progress > 0 && progress < 100 ? Math.round(progress) : null
  const size = formatBytes(fileSize)
  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-site-surface-alt">
      {poster && <img src={sized(poster, 'card')} alt="" className="absolute inset-0 size-full object-contain opacity-25" />}
      <div role="status" className="relative flex w-60 max-w-[80%] flex-col items-center gap-3 text-center">
        <span className="eyebrow text-site-content/75">{active ? 'Loading 3D model' : 'Preparing the model'}</span>
        <span className="relative h-1 w-full overflow-hidden rounded-full bg-site-content/15">
          {percent == null ? (
            <span className="absolute inset-0 rounded-full bg-site-accent/70 motion-safe:animate-pulse" />
          ) : (
            <span className="absolute inset-y-0 left-0 rounded-full bg-site-accent transition-[width] duration-300" style={{ width: `${percent}%` }} />
          )}
        </span>
        <span className="font-site-body text-[11px] tabular-nums text-site-content/55">
          {percent != null ? `${percent}%` : (size ?? '\u00a0')}
        </span>
      </div>
    </div>
  )
}

function ViewerButton({ children, label, onClick, active, hidden }) {
  if (hidden) return null
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={`flex size-11 items-center justify-center rounded-lg border text-sm backdrop-blur transition-colors duration-200 ${
        active
          ? 'border-site-accent bg-site-accent/15 text-site-accent'
          : 'border-[var(--color-site-line)] bg-site-surface/80 text-site-content/70 hover:border-site-content/35 hover:text-site-content'
      }`}
    >
      {children}
    </button>
  )
}
