import { test } from 'vitest'
import assert from 'node:assert/strict'
import { capFigures, withUnitMedia, withUnitStatus } from '../lib/capListings.js'

const property = (...rows) => ({
  slug: 'plaza',
  detail: { floorPlans: { buildings: [{ building: 'Building 1', unitList: rows.map(([label, status]) => ({ label, status })) }] } },
})
const deal = (units, status = 'listed') => ({ propertySlug: 'plaza', units, status, price: 884000 })

test('an open deal is shown as sold once its unit is sold, at the price it was listed at', () => {
  for (const typed of ['listed', 'under-contract']) {
    const shown = withUnitStatus(deal('102', typed), [property(['102', 'sold'])])
    assert.deepEqual([shown.status, shown.unitSold], ['sold', true])
    assert.deepEqual(capFigures(shown)[0], { key: 'price', label: 'Listed at', value: '$884,000' })
  }
})

test('a deal over several suites closes when all of them are sold, however the rows are joined', () => {
  assert.equal(withUnitStatus(deal('203, 204'), [property(['201+202+203+204', 'sold'])]).status, 'sold')
  assert.equal(withUnitStatus(deal('513, 515'), [property(['513', 'sold'], ['515', 'sold'])]).status, 'sold')
  assert.equal(withUnitStatus(deal('902-B'), [property(['902A', 'available'], ['902B', 'sold'])]).status, 'sold')
  assert.equal(withUnitStatus(deal('1101, 1102'), [property(['1101', 'sold'], ['1102', 'leased'])]).status, 'listed')
})

test('a deal stays as typed when its unit is not sold, not listed, or not known yet', () => {
  assert.equal(withUnitStatus(deal('702'), [property(['702', 'leased'])]).status, 'listed')
  assert.equal(withUnitStatus(deal('999'), [property(['702', 'sold'])]).status, 'listed')
  assert.equal(withUnitStatus(deal('702'), []).status, 'listed')
  assert.equal(withUnitStatus({ units: '702', status: 'listed' }, [property(['702', 'sold'])]).status, 'listed')
})

test('a deal typed as sold keeps the price it sold at', () => {
  const shown = withUnitStatus(deal('702', 'sold'), [property(['702', 'sold'])])
  assert.equal(shown.unitSold, undefined)
  assert.equal(capFigures(shown)[0].label, 'Sold at')
})

test('a deal without its own pictures borrows its unit\'s, but not one tenant\'s logo for several', () => {
  const property = { slug: 'plaza', detail: { floorPlans: { buildings: [{ building: 'Building 9', unitList: [
    { label: '901', images: ['901.jpg'], logo: 'a.png' },
    { label: '902B', images: [], logo: 'b.png' },
  ] }] } } }
  const one = withUnitMedia({ propertySlug: 'plaza', units: '901', photo: '', logo: '' }, [property])
  assert.deepEqual([one.photo, one.logo], ['901.jpg', 'a.png'])
  const both = withUnitMedia({ propertySlug: 'plaza', units: '901, 902-B', photo: '', logo: '' }, [property])
  assert.deepEqual([both.photo, both.logo], ['901.jpg', ''])
  const own = { propertySlug: 'plaza', units: '901', photo: 'own.jpg', logo: 'own.png' }
  assert.equal(withUnitMedia(own, [property]), own)
})
