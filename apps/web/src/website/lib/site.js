// The public website's address, as the API gives it (GET /website/status). Set once, before
// any screen renders.
let origin = ''

export const setSiteOrigin = (url) => {
  origin = String(url ?? '').replace(/\/+$/, '')
}

/** A page or file of the website. Stored paths are often `/images/…`, which is on that site, not this one. */
export const siteUrl = (path) => (typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') ? `${origin}${path}` : path)
