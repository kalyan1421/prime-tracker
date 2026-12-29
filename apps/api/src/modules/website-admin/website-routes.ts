/**
 * The website's admin routes the tracker passes on, and nothing else: an address that is not
 * here is a 404, whatever the website may add later. Enquiries are not here because the
 * tracker decides who may change one (website-leads.service.ts).
 */
const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const NAME = '[A-Za-z0-9][A-Za-z0-9_-]{0,199}';

type Audited = { action: 'CREATE' | 'UPDATE' | 'DELETE'; what: string };
interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: RegExp;
  /** Absent on reads. The first group in `path` is the audited id. */
  audit?: Audited;
}

const route = (method: Route['method'], path: string, audit?: Audited): Route => ({ method, path: new RegExp(`^/${path}$`), audit });

export const WEBSITE_ROUTES: Route[] = [
  route('GET', 'admin/properties'),
  route('GET', `admin/properties/${NAME}`),
  route('POST', 'admin/properties', { action: 'CREATE', what: 'property' }),
  route('PATCH', `admin/properties/(${ID})`, { action: 'UPDATE', what: 'property' }),
  route('PUT', `admin/properties/(${ID})/tracker-link`, { action: 'UPDATE', what: 'property link' }),
  route('DELETE', `admin/properties/(${ID})`, { action: 'DELETE', what: 'property' }),

  route('GET', 'admin/content'),
  route('GET', 'admin/content/versions'),
  route('GET', 'admin/content/built-in'),
  route('PUT', `content/(${NAME})`, { action: 'UPDATE', what: 'page text' }),

  route('GET', 'admin/news'),
  route('GET', `admin/news/${NAME}`),
  route('POST', 'admin/news', { action: 'CREATE', what: 'news post' }),
  route('PATCH', `admin/news/(${ID})`, { action: 'UPDATE', what: 'news post' }),
  route('DELETE', `admin/news/(${ID})`, { action: 'DELETE', what: 'news post' }),

  route('GET', 'admin/history'),
  route('POST', `admin/history/(${ID})/restore`, { action: 'UPDATE', what: 'earlier version' }),
];

export function matchRoute(method: string, path: string): { audit?: Audited; id?: string } | null {
  for (const candidate of WEBSITE_ROUTES) {
    if (candidate.method !== method) continue;
    const match = candidate.path.exec(path);
    if (match) return { audit: candidate.audit, id: match[1] };
  }
  return null;
}

/**
 * A 3D file on the website, or null. The website's CDN sends no cross-origin permission, so
 * the browser cannot read these from the tracker's address and asks the tracker for them.
 * Only `.glb` files under the site's own model folders: this must not fetch anything else.
 */
export function modelUrl(src: unknown, origins: string[]): URL | null {
  if (typeof src !== 'string' || src.length > 1000) return null;
  try {
    const url = new URL(src, origins[0]);
    const path = decodeURIComponent(url.pathname);
    const allowed = origins.includes(url.origin) && /^\/(media\/)?models\/[\w./ -]+\.glb$/i.test(path) && !path.includes('..');
    return allowed ? new URL(url.pathname, url.origin) : null;
  } catch {
    return null;
  }
}
