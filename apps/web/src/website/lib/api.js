import tracker from '../../lib/api'

/**
 * The website's API, through the tracker's (apps/api/src/modules/website-admin). Paths are the
 * website's own: `/admin/properties` is sent to `/api/website/admin/properties`. Signing in,
 * refreshing and the daily code are the tracker's, in ../../lib/api.
 */

/** A failed request. `status` lets callers tell a conflict (409) from the rest. */
export class ApiError extends Error {
  constructor(message, status, details) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.details = details
  }
}

function toApiError(err) {
  const status = err?.response?.status ?? 0
  const raw = err?.response?.data?.message
  const said = Array.isArray(raw) ? raw.join('. ') : raw
  if (status === 429) return new ApiError('Too many requests at once. Wait a few seconds and try again.', status)
  if (said) return new ApiError(said, status, err.response.data)
  if (status) return new ApiError(`Request failed (${status})`, status, err.response.data)
  // No answer: a dropped connection or a timeout, or the person closed the code prompt.
  if (!err?.isAxiosError) return new ApiError(err?.message ?? 'The request failed.', 0)
  return new ApiError('Could not reach the server. Check your connection and try again.', 0)
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms))

export async function apiFetch(path, { method = 'GET', body, ...config } = {}) {
  // Several people opening the editor in the same second share one office address and can pass
  // the limit on requests. Reading again a moment later is harmless; a save is never repeated.
  for (let triesLeft = method === 'GET' ? 2 : 0; ; triesLeft--) {
    try {
      const { data } = await tracker.request({ url: `/website${path}`, method, data: body, timeout: 60_000, ...config })
      return data === '' ? null : data
    } catch (err) {
      if (err?.response?.status !== 429 || triesLeft <= 0) throw toApiError(err)
      await wait(1200)
    }
  }
}

export const api = {
  get: (path, opts) => apiFetch(path, { ...opts, method: 'GET' }),
  post: (path, body, opts) => apiFetch(path, { ...opts, method: 'POST', body }),
  patch: (path, body, opts) => apiFetch(path, { ...opts, method: 'PATCH', body }),
  put: (path, body, opts) => apiFetch(path, { ...opts, method: 'PUT', body }),
  del: (path, opts) => apiFetch(path, { ...opts, method: 'DELETE' }),
}
