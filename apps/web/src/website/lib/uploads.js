import { apiFetch } from './api'
import { rememberModelFile } from './modelFile'

/**
 * Admin file uploads, through the API.
 *
 * The browser holds no storage credential. It posts the file to the tracker's
 * API, which passes it to the website's; that one checks it, stores it (S3 in
 * production, a local folder in development) and returns the public URL under
 * the site's /media.
 */

/**
 * What the API will accept, restated here so the browser can refuse a file
 * before spending a minute uploading it only to be told no. These must track
 * UploadsService — a limit only the server knows is a limit the editor meets
 * as a failure at the end of a slow upload.
 *
 * SVG is deliberately absent: it can carry script, and these files are served
 * from a public bucket these screens embed.
 */
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024

/**
 * Keyed by MIME type, valued by how the format actually behaves once it is on
 * the site — which is what an editor choosing between two exports needs to
 * know, and what the accept list alone cannot tell them.
 *
 * Everything is served through the API's resizer (/api/img), which re-encodes to
 * WebP. So the stored format mostly
 * decides upload size and how much detail survives that re-encode, not what
 * visitors download — with one exception worth stating: PNG is lossless, so a
 * photograph stored as PNG is many times larger than the same frame as JPEG
 * for no visible gain, and it is the format the client's exports kept arriving
 * in.
 */
export const IMAGE_TYPES = [
  { mime: 'image/webp', ext: 'WebP', note: 'Best. Smallest upload, and already the format visitors are served.' },
  { mime: 'image/avif', ext: 'AVIF', note: 'Smallest of all, but slower to encode and not every tool exports it.' },
  { mime: 'image/jpeg', ext: 'JPEG', note: 'Right for photographs. Use this if WebP is not an option.' },
  { mime: 'image/png', ext: 'PNG', note: 'Logos and flat graphics only — lossless, so photographs come out huge.' },
]

export const IMAGE_ACCEPT = IMAGE_TYPES.map((t) => t.mime).join(',')

export const formatBytes = (bytes) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`

/** Throws with a message meant for the editor, not for a log. */
export function assertImageOk(file) {
  if (!IMAGE_TYPES.some((t) => t.mime === file.type)) {
    throw new Error(
      `${file.type || 'That file'} is not an image type we accept. Use ${IMAGE_TYPES.map((t) => t.ext).join(', ')}.`,
    )
  }
  if (file.size > IMAGE_MAX_BYTES) {
    throw new Error(
      `That image is ${formatBytes(file.size)} — the limit is ${formatBytes(IMAGE_MAX_BYTES)}. ` +
        'Export it smaller, or save it as WebP or JPEG rather than PNG.',
    )
  }
}

async function upload(kind, file, folder) {
  const body = new FormData()
  body.append('file', file)
  body.append('folder', folder)

  const { url } = await apiFetch(`/uploads/${kind}`, { method: 'POST', body, timeout: 5 * 60_000 })
  return url
}

export const uploadImage = (file, folder) => {
  assertImageOk(file)
  return upload('image', file, folder)
}
export async function uploadModel(file, folder) {
  const url = await upload('model', file, folder)
  rememberModelFile(url, file)
  return url
}
