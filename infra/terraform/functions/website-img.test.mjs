// The /api/img/* viewer-request function (website-img.js): canonical sizes are served
// from the stored variant in S3, anything else is redirected the way the resizer does.
//
//   node --test infra/terraform/functions/website-img.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// CloudFront runs the file as-is (no exports), so load it the same way.
const src = readFileSync(new URL('./website-img.js', import.meta.url), 'utf8')
const handler = new Function(`${src}; return handler`)()

const req = (uri, qs = {}) => ({
  request: {
    uri,
    querystring: Object.fromEntries(Object.entries(qs).map(([k, v]) => [k, { value: v }])),
    headers: {},
  },
})

test('a canonical request is pointed at its stored variant', () => {
  const out = handler(req('/api/img/images/site/hero/a.jpg', { width: '1200', quality: '75' }))
  assert.equal(out.uri, '/v/images/site/hero/a.jpg/w1200-q75.webp')
})

test('every width and quality the API accepts is served as-is', () => {
  for (const w of [160, 200, 240, 300, 360, 400, 450, 480, 600, 640, 700, 900, 960, 1200, 1280, 1600, 1920]) {
    for (const q of [60, 75, 90]) {
      const out = handler(req('/api/img/images/a.png', { width: String(w), quality: String(q) }))
      assert.equal(out.uri, `/v/images/a.png/w${w}-q${q}.webp`)
    }
  }
})

test('an off-ladder size is redirected permanently to the next width up, like the resizer', () => {
  const out = handler(req('/api/img/images/a.jpg', { width: '961', quality: '74' }))
  assert.equal(out.statusCode, 308)
  assert.equal(out.headers.location.value, '/api/img/images/a.jpg?width=1200&quality=75')
})

test('missing or junk parameters redirect to the defaults', () => {
  assert.equal(handler(req('/api/img/images/a.jpg')).headers.location.value, '/api/img/images/a.jpg?width=1920&quality=75')
  assert.equal(
    handler(req('/api/img/images/a.jpg', { width: 'abc', quality: '100' })).headers.location.value,
    '/api/img/images/a.jpg?width=1920&quality=90',
  )
  assert.equal(
    handler(req('/api/img/images/a.jpg', { width: '99999', quality: '75' })).headers.location.value,
    '/api/img/images/a.jpg?width=1920&quality=75',
  )
})

test('another bucket or a path that climbs out is a 404, never an origin request', () => {
  for (const uri of ['/api/img/constructor/a.jpg', '/api/img/__proto__/a.jpg', '/api/img/toString/a.jpg', '/api/img/models/a.glb', '/api/img/images/../secret', '/api/img/images//a.jpg', '/api/img/images/', '/api/img/images']) {
    const out = handler(req(uri, { width: '1200', quality: '75' }))
    assert.equal(out.statusCode, 404, uri)
  }
})
