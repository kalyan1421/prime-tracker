import { test } from 'vitest'
import assert from 'node:assert/strict'
import { UNIT_STATUSES, unitExtraTags, unitTag } from '../lib/unitStatus.js'
import { STATUS_WORDS } from '../admin/completeness.js'

test('every status the website can store has words and colours here', () => {
  assert.deepEqual(UNIT_STATUSES.map((s) => s.value).sort(), ['available', 'coming-soon', 'for-sale-with-tenant', 'leased', 'sold', 'under-contract'])
  for (const { value, label, pill, hex } of UNIT_STATUSES) assert.ok(STATUS_WORDS[value] && label && pill && hex, value)
})

test('an available unit is named by its offer; a taken one never is', () => {
  assert.equal(unitTag({ status: 'available', offer: 'For Lease' }).label, 'For Lease')
  assert.equal(unitTag({ status: 'sold', offer: 'For Lease' }).label, 'Sold')
  assert.deepEqual(unitExtraTags({ use: 'Retail', tags: ['CAP', 'Retail', ''] }), ['CAP', 'Retail'])
})
