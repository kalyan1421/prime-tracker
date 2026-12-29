// The ground of a rebuilt site model, by mesh name.
//
// The models scripts/site-models/ writes name everything that is not a unit,
// a lot or a named road `scenery-<layer>`. The viewer throws a file's own
// materials away, so without this list the grass, asphalt, pavements and lane
// markings would all come out one grey. Keep it in step with COLOURS in
// scripts/site-models/kit.py.
//
// A file without these names (any older export) is untouched by this: its
// scenery is merged and drawn grey, as before.
const PREFIX = 'scenery-'

export const LAYER_HEX = {
  ground: '#b9d29f',
  road: '#565c63',
  paving: '#8a9197',
  walk: '#d9d6cf',
  kerb: '#eceae4',
  marking: '#f7f7f5',
  line: '#fca42e',
  water: '#8fc1e3',
  basin: '#9dbb80',
  park: '#9ccb86',
  context: '#c3c8cc',
}

/** The layer a mesh belongs to, or null when it is not one of these. */
export function siteLayer(meshName) {
  const name = String(meshName ?? '').trim().toLowerCase()
  if (!name.startsWith(PREFIX)) return null
  const layer = name.slice(PREFIX.length)
  return Object.hasOwn(LAYER_HEX, layer) ? layer : null
}
