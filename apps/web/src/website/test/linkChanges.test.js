import { test } from 'vitest'
import assert from 'node:assert/strict'
import { linkChanges } from '../admin/linkChanges.js'

test('only a changed link asks; words, spaces and empty fields do not', () => {
  const saved = { ctaHref: '/properties/centro-plaza', ctaLabel: 'View' }
  assert.deepEqual(linkChanges(saved, { ...saved, ctaLabel: 'See it', ctaHref: ' /properties/centro-plaza ', secondaryHref: '' }), [])
  assert.deepEqual(linkChanges(saved, { ...saved, ctaHref: '/contact' }), [{ label: 'Main button', from: '/properties/centro-plaza', to: '/contact' }])
  assert.deepEqual(linkChanges(saved, { ...saved, secondaryHref: '/news' }), [{ label: 'Second button', from: '', to: '/news' }])
})
