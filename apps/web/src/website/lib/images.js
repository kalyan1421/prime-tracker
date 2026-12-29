import { siteUrl } from './site'

// The website keeps photographs as they were uploaded, about a megabyte each, and serves small
// WebP copies at /api/img. Widths are ones it already has made (SRCSET in the website's images.js).
const WIDTHS = { thumb: 360, card: 1200 }
const STORED = /\/media\/images\/(?=[^?#]+\.(?:jpe?g|png|webp|avif)$)/i

/** A copy of one of the website's own photos no wider than its slot needs. Anything else as it is. */
export function sized(src, size) {
  const url = siteUrl(src)
  if (typeof url !== 'string' || !STORED.test(url) || !url.startsWith(siteUrl('/media/'))) return url
  return `${url.replace(STORED, '/api/img/images/')}?width=${WIDTHS[size] ?? size}&quality=75`
}
