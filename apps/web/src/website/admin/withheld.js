// Saved values an editor is not sent: a sold unit's owner, and what a let or sold unit went for.
//
// The website's server takes them out of a unit and leaves a note in their place (editor-view.ts
// there): `withheld: { ref, fields: { soldPrice: 'saved' }, tracker: ['soldPrice'] }`. `fields`
// names each value the editor cannot see and what to do with it on saving: keep what is 'saved',
// or take the 'tracker' value. `tracker` names the fields where Prime Tracker's own value is
// hidden too. A field typed over leaves `fields`, and what is typed is what is stored.
//
// `replaced` names the fields typed over, so "Keep the saved value" can undo it. The server reads
// it too: a hidden value named in neither was saved after the form loaded, and it refuses the
// save rather than take the form's empty box for an answer.

/** 'saved', 'tracker', or null when the editor can see this field or has typed over it. */
export const withheldAs = (unit, field) => unit?.withheld?.fields?.[field] ?? null

/** Whether the unit has a value here at all, seen or not. */
export const hasValue = (unit, field) => String(unit?.[field] ?? '').trim() !== '' || withheldAs(unit, field) !== null

/** Whether Prime Tracker has a value here that the editor may not see. */
export const trackerHides = (unit, field) => Boolean(unit?.withheld?.tracker?.includes(field))

/** The field the editor typed over a hidden value in, if they did. */
export const wasReplaced = (unit, field) => Boolean(unit?.withheld?.replaced?.[field])

/** After an edit: any hidden field the edit wrote to is the editor's now, emptied ones included. */
export function noteTyped(unit, previous) {
  const hidden = Object.keys(unit?.withheld?.fields ?? {}).filter((field) => unit[field] !== undefined && unit[field] !== previous?.[field])
  if (!hidden.length) return unit
  const fields = { ...unit.withheld.fields }
  const replaced = { ...unit.withheld.replaced }
  for (const field of hidden) {
    replaced[field] = fields[field]
    delete fields[field]
  }
  return { ...unit, withheld: { ...unit.withheld, fields, replaced } }
}

/** Undoes typing over a hidden value. */
export function keepSaved(unit, field) {
  const { [field]: was, ...replaced } = unit.withheld?.replaced ?? {}
  if (!was) return unit
  const { [field]: _typed, ...rest } = unit
  return { ...rest, withheld: { ...unit.withheld, fields: { ...unit.withheld.fields, [field]: was }, replaced } }
}

/** Every field whose tracker value is hidden is set to take it on saving. */
export function takeHiddenTrackerValues(unit) {
  const hidden = unit?.withheld?.tracker ?? []
  if (!hidden.length) return unit
  const next = { ...unit, withheld: { ...unit.withheld, fields: { ...unit.withheld.fields } } }
  for (const field of hidden) {
    delete next[field]
    next.withheld.fields[field] = 'tracker'
  }
  return next
}

const NAMES = { tenant: 'owner', leasePrice: 'lease price', salePrice: 'sale price', soldPrice: 'sold price', rate: 'rate' }

/** "Owner and sold price saved, hidden", for a list row. Null when nothing is. */
export function withheldSummary(unit) {
  const names = Object.keys(NAMES).filter((field) => withheldAs(unit, field)).map((field) => NAMES[field])
  if (!names.length) return null
  const text = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]
  return `${text[0].toUpperCase()}${text.slice(1)} saved, hidden`
}

const mapUnits = (detail, change) =>
  Array.isArray(detail?.floorPlans?.buildings)
    ? {
        ...detail,
        floorPlans: {
          ...detail.floorPlans,
          buildings: detail.floorPlans.buildings.map((building, b) =>
            Array.isArray(building?.unitList) ? { ...building, unitList: building.unitList.map((unit, u) => change(unit, b, u)) } : building,
          ),
        },
      }
    : detail

/** `note` after a save: pointing at the unit as stored, with what the form typed and the save hid. */
export function renewed(note, stored) {
  const typed = Object.keys(stored.fields ?? {}).filter((field) => !(field in (note.fields ?? {})) && !(field in (note.replaced ?? {})))
  return {
    ...note,
    ref: stored.ref,
    ...(typed.length && { replaced: { ...note.replaced, ...Object.fromEntries(typed.map((field) => [field, 'saved'])) } }),
  }
}

/**
 * `detail` with its notes pointing at the units as they were just stored. A note names its unit by
 * building, label and place, so after a save that renamed or moved one, the old note would find
 * nothing and the next save would be refused. `sent` and `saved` are the same units in the same order.
 *
 * A value typed in that save may be hidden now. It is still on the form, and still the editor's.
 */
export function renewNotes(detail, sent, saved) {
  const now = new Map()
  mapUnits(sent, (unit, b, u) => {
    const note = saved?.floorPlans?.buildings?.[b]?.unitList?.[u]?.withheld
    if (unit?.withheld && note?.ref) now.set(unit.withheld.ref, note)
    return unit
  })
  if (!now.size) return detail
  return mapUnits(detail, (unit) => (now.has(unit?.withheld?.ref) ? { ...unit, withheld: renewed(unit.withheld, now.get(unit.withheld.ref)) } : unit))
}
