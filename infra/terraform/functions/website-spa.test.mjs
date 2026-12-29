// node --test infra/terraform/functions/website-spa.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// CloudFront provides the 'cloudfront' module; a stand-in route store replaces it here.
const source = readFileSync(new URL('./website-spa.js', import.meta.url), 'utf8')
const load = (exists) =>
  new Function('cf', `${source.replace(/^import cf from 'cloudfront';$/m, '')}\nreturn handler`)({ kvs: () => ({ exists }) })

const known = new Set(['/properties/pow-leander', '/about'])
const handler = load(async (path) => known.has(path))
const event = (uri, { host = 'theprimedeveloper.com', querystring = {} } = {}) => ({
  request: { method: 'GET', uri, querystring, headers: { host: { value: host } } },
})
const www = { host: 'www.theprimedeveloper.com' }

test('www goes to the bare domain on the same page', async () => {
  const res = await handler(event('/properties/pow-leander', www))
  assert.equal(res.statusCode, 301)
  assert.equal(res.headers.location.value, 'https://theprimedeveloper.com/properties/pow-leander')
})

test('www keeps the query, repeated and valueless parameters included', async () => {
  const querystring = {
    deal: { value: 'shop%20one' },
    unit: { value: '1', multiValue: [{ value: '1' }, { value: '2' }] },
    preview: { value: '' },
  }
  const res = await handler(event('/enterprise/invest', { ...www, querystring }))
  assert.equal(res.headers.location.value, 'https://theprimedeveloper.com/enterprise/invest?deal=shop%20one&unit=1&unit=2&preview')
})

test('www files and the home page redirect too, whatever the case of the host', async () => {
  assert.equal((await handler(event('/', { host: 'WWW.theprimedeveloper.com' }))).headers.location.value, 'https://theprimedeveloper.com/')
  assert.equal((await handler(event('/sitemap.xml', www))).headers.location.value, 'https://theprimedeveloper.com/sitemap.xml')
})

test('the redirect is not kept for ever', async () => {
  assert.match((await handler(event('/', www))).headers['cache-control'].value, /max-age=86400/)
})

test('the bare domain and the CloudFront address are not redirected', async () => {
  for (const host of ['theprimedeveloper.com', 'dtw8rs0oq8bpp.cloudfront.net']) {
    assert.equal((await handler(event('/about', { host }))).uri, '/about/index.html')
  }
})

test('routing is as before: file, prerendered page, trailing slash, unknown page, home', async () => {
  assert.equal((await handler(event('/assets/index-abc.js'))).uri, '/assets/index-abc.js')
  assert.equal((await handler(event('/properties/pow-leander/'))).uri, '/properties/pow-leander/index.html')
  assert.equal((await handler(event('/properties/new-one'))).uri, '/index.html')
  assert.equal((await handler(event('/'))).uri, '/index.html')
})

test('a store that fails still serves the app', async () => {
  const broken = load(async () => { throw new Error('unavailable') })
  assert.equal((await broken(event('/about'))).uri, '/index.html')
})

test('an address outside every section is a real 404', async () => {
  for (const uri of ['/no-such-page', '/index.php/old', '/wp-admin', '/About-us/']) {
    const res = await handler(event(uri))
    assert.equal(res.statusCode, 404, uri)
    assert.match(res.body, /noindex/)
  }
})

test('a new listing with no key yet, the admin and the old addresses still open', async () => {
  for (const uri of ['/properties/new-one', '/news/just-posted', '/cap-properties/shop', '/admin/leads', '/projects/centro', '/blog/x']) {
    assert.equal((await handler(event(uri))).uri, '/index.html', uri)
  }
})

test('with the store down an unknown address gets the app, not a 404', async () => {
  const broken = load(async () => { throw new Error('unavailable') })
  assert.equal((await broken(event('/no-such-page'))).uri, '/index.html')
})
