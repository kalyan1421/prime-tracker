// Viewer request on the website's /api/img/* behaviour (cloudfront-js-2.0).
//
// /api/img/images/<path>?width=W&quality=Q is a resized image. Every size the site
// uses is made ahead of time and stored in the website bucket as
// media/v/images/<path>/wW-qQ.webp, so this points the request at that file: the
// behaviour's origin group reads it from S3 (origin path /media) and only when it is
// missing fails over to the resizer (origin path /website-api/api/img), which makes
// it, stores it and serves it. Each size is then rendered once, ever, instead of
// once per CloudFront edge on a t3.micro, which is what left US visitors with
// half-loaded pages (Dec 2026).
//
// Sizes off the list get the same permanent redirect the resizer gives, so an
// arbitrary width can never reach an origin. Keep both lists in step with
// WIDTH_LADDER and QUALITIES in the website repo,
// apps/api/src/modules/media/image-variants.ts.
var WIDTHS = [160, 200, 240, 300, 360, 400, 450, 480, 600, 640, 700, 900, 960, 1200, 1280, 1600, 1920];
var QUALITIES = [60, 75, 90];
var DEFAULT_WIDTH = 1920;
var DEFAULT_QUALITY = 75;
// An array, not an object: a lookup on an object also finds inherited names
// (constructor, toString, __proto__) and would let them through.
var BUCKETS = ['images'];

function param(qs, name) {
  var p = qs && qs[name];
  return p && p.value !== undefined ? String(p.value) : '';
}

function canonicalWidth(raw) {
  var n = parseInt(raw, 10);
  if (!(n > 0)) return DEFAULT_WIDTH;
  for (var i = 0; i < WIDTHS.length; i++) if (WIDTHS[i] >= n) return WIDTHS[i];
  return WIDTHS[WIDTHS.length - 1];
}

function canonicalQuality(raw) {
  var n = parseInt(raw, 10);
  if (isNaN(n)) return DEFAULT_QUALITY;
  var best = QUALITIES[0];
  for (var i = 1; i < QUALITIES.length; i++) {
    if (Math.abs(QUALITIES[i] - n) < Math.abs(best - n)) best = QUALITIES[i];
  }
  return best;
}

function notFound() {
  return { statusCode: 404, statusDescription: 'Not Found', headers: { 'cache-control': { value: 'no-store' } } };
}

function handler(event) {
  var request = event.request;
  var m = /^\/api\/img\/([^/]+)\/(.+)$/.exec(request.uri);
  if (!m || BUCKETS.indexOf(m[1]) === -1) return notFound();
  var parts = m[2].split('/');
  for (var i = 0; i < parts.length; i++) if (parts[i] === '' || parts[i] === '..') return notFound();

  var width = param(request.querystring, 'width');
  var quality = param(request.querystring, 'quality');
  var w = canonicalWidth(width);
  var q = canonicalQuality(quality);
  if (String(w) !== width || String(q) !== quality) {
    return {
      statusCode: 308,
      statusDescription: 'Permanent Redirect',
      headers: {
        location: { value: request.uri + '?width=' + w + '&quality=' + q },
        'cache-control': { value: 'public, max-age=31536000' },
      },
    };
  }

  request.uri = '/v/' + m[1] + '/' + m[2] + '/w' + w + '-q' + q + '.webp';
  return request;
}
