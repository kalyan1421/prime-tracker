import { test } from 'vitest'
import assert from 'node:assert/strict'
import { unitMissing } from '../admin/completeness.js'
import { replaceWithTracker } from '../admin/unitChecks.js'
import { unitChangedSince } from '../admin/unitsStore.js'
import { hasValue, keepSaved, noteTyped, renewNotes, takeHiddenTrackerValues, withheldAs, withheldSummary } from '../admin/withheld.js'

const sold = (more = {}) => ({ label: '101', status: 'sold', withheld: { ref: '0.0.aa', fields: { tenant: 'saved', soldPrice: 'saved' }, tracker: ['soldPrice'], ...more } })
const detail = (...units) => ({ floorPlans: { buildings: [{ building: 'Building 1', unitList: units }] } })

test('a hidden value counts as filled in, and is described without being shown', () => {
  assert.equal(hasValue(sold(), 'soldPrice'), true)
  assert.equal(hasValue({ label: '102' }, 'soldPrice'), false)
  assert.equal(withheldSummary(sold()), 'Owner and sold price saved, hidden')
  assert.equal(withheldSummary({ label: '102' }), null)
  assert.ok(!unitMissing(sold()).some((m) => /owner|price/i.test(JSON.stringify(m))))
})

test('typing over a hidden value makes it the editor\'s, and it can be undone', () => {
  const before = sold()
  const typed = noteTyped({ ...before, soldPrice: '$1' }, before)
  assert.equal(withheldAs(typed, 'soldPrice'), null)
  assert.equal(withheldAs(typed, 'tenant'), 'saved')
  const back = keepSaved(typed, 'soldPrice')
  assert.equal(withheldAs(back, 'soldPrice'), 'saved')
  assert.equal('soldPrice' in back, false)
})

test('emptying a value the editor typed is not the same as keeping the saved one', () => {
  const before = sold()
  const typed = noteTyped({ ...before, soldPrice: '$1' }, before)
  const emptied = noteTyped({ ...typed, soldPrice: '' }, typed)
  assert.equal(withheldAs(emptied, 'soldPrice'), null)
})

test('an edit that touches nothing hidden leaves the note alone', () => {
  const before = sold()
  const after = { ...before, status: 'leased' }
  assert.equal(noteTyped(after, before), after)
})

test('taking the tracker\'s values takes the hidden ones too', () => {
  assert.equal(withheldAs(takeHiddenTrackerValues({ ...sold(), soldPrice: '$1' }), 'soldPrice'), 'tracker')
  assert.equal(withheldAs(replaceWithTracker({ ...sold(), trackerUnitIds: ['t1'], tracker: { values: { status: 'sold' } } }), 'soldPrice'), 'tracker')
})

test('after a save the notes follow a renamed unit, and unsaved typing survives', () => {
  const sent = detail(sold(), { label: '102' })
  const saved = detail({ ...sold(), label: '101A', withheld: { ref: '0.0.bb', fields: { tenant: 'saved', soldPrice: 'saved' } } }, { label: '102' })
  const [typing] = [noteTyped({ ...sold(), soldPrice: '$2' }, sold())]
  // The two units have changed places on screen since the save was sent.
  const next = renewNotes(detail({ label: '102' }, typing), sent, saved).floorPlans.buildings[0].unitList
  assert.equal(next[1].withheld.ref, '0.0.bb')
  assert.equal(next[1].soldPrice, '$2')
  assert.equal(withheldAs(next[1], 'soldPrice'), null)
  assert.equal(next[0].withheld, undefined)
})

test('a price typed on a unit that is sold by now stays the editor\'s after the save', () => {
  const sent = detail({ label: '103', status: 'sold', soldPrice: '$5', withheld: { ref: '0.0.aa', fields: {} } })
  const saved = detail({ label: '103', status: 'sold', withheld: { ref: '0.0.aa', fields: { soldPrice: 'saved' } } })
  const [unit] = renewNotes(sent, sent, saved).floorPlans.buildings[0].unitList
  assert.equal(unit.soldPrice, '$5')
  assert.deepEqual(unit.withheld, { ref: '0.0.aa', fields: {}, replaced: { soldPrice: 'saved' } })
})

test('a unit changed since the form loaded it is noticed, and one that only moved is not', () => {
  const loaded = { ...sold(), index: 0, size: '900', tracker: { syncedAt: 'a' } }
  assert.equal(unitChangedSince(loaded, { ...loaded, index: 4, tracker: { syncedAt: 'b' }, withheld: { ...loaded.withheld, ref: '0.4.aa' } }), false)
  assert.equal(unitChangedSince(loaded, { ...loaded, size: '950' }), true)
  assert.equal(unitChangedSince(loaded, { ...loaded, hidden: true }), true)
  // Sold since, with a price this person is only told exists.
  const free = { label: '101', status: 'available', withheld: { ref: '0.0.aa', fields: {} } }
  assert.equal(unitChangedSince(free, { ...free, withheld: { ref: '0.0.aa', fields: { soldPrice: 'saved' } } }), true)
})

test('a property without units is returned as it was', () => {
  const plain = { acres: 3 }
  assert.equal(renewNotes(plain, plain, plain), plain)
})
