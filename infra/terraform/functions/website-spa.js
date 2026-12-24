import cf from 'cloudfront';
const routes = cf.kvs('__ROUTES_STORE_ID__');

/*
 * The website's viewer-request function (website.tf, aws_cloudfront_function.website_spa).
 * It does two things, in this order:
 *
 * 1. www -> the bare domain, same path and query. The site is built for one origin: its
 *    data, photos and 3D models are all requested from https://<domain>, and its
 *    Content-Security-Policy allows only 'self'. On www, 'self' is a different origin, so
 *    the browser blocked all of them and property pages came up blank (18 to 24 Dec 2026).
 * 2. App routes (no file extension) to their prerendered page, or to the app shell.
 *
 * Tests: node --test infra/terraform/functions/website-spa.test.mjs
 */
function queryString(query) {
  var parts = [];
  for (var name in query) {
    var item = query[name];
    // A repeated parameter (?a=1&a=2) arrives with every value in multiValue.
    var values = item.multiValue ? item.multiValue : [item];
    for (var i = 0; i < values.length; i++) {
      parts.push(values[i].value === '' ? name : name + '=' + values[i].value);
    }
  }
  return parts.length ? '?' + parts.join('&') : '';
}

async function handler(event) {
  var request = event.request;

  var host = request.headers.host ? request.headers.host.value.toLowerCase() : '';
  if (host.indexOf('www.') === 0) {
    return {
      statusCode: 301,
      statusDescription: 'Moved Permanently',
      headers: {
        location: { value: 'https://' + host.slice(4) + request.uri + queryString(request.querystring) },
        // A day, not for ever: browsers keep a bare 301 indefinitely, which could not be undone.
        'cache-control': { value: 'public, max-age=86400' },
      },
    };
  }

  var last = request.uri.split('/').pop();
  if (last.indexOf('.') !== -1) {
    return request;
  }
  var path = request.uri.replace(/\/+$/, '');
  if (path !== '') {
    try {
      if (await routes.exists(path)) {
        request.uri = path + '/index.html';
        return request;
      }
    } catch (e) {
      // fall through to the shell
    }
  }
  request.uri = '/index.html';
  return request;
}
