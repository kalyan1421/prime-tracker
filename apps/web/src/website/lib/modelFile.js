import { useEffect, useState } from 'react'
import { apiFetch } from './api'

/**
 * 3D files live on the website's file server, which lets no other site read them. The tracker's
 * API fetches them instead, and only for someone signed in, so the viewer is given a local copy
 * rather than an address. Kept for the visit: switching tabs should not download 5 MB again.
 */
const copies = new Map()

/** The file just uploaded is already here. */
export function rememberModelFile(url, file) {
  copies.set(url, Promise.resolve(URL.createObjectURL(file)))
}

function load(url) {
  if (!copies.has(url)) {
    const copy = apiFetch('/model', { params: { src: url }, responseType: 'blob', timeout: 5 * 60_000 }).then((blob) => URL.createObjectURL(blob))
    copies.set(url, copy)
    copy.catch(() => copies.delete(url))
  }
  return copies.get(url)
}

/** Calls `onError` if the file can't be had. Null until it is here. */
export function useModelFile(url, onError) {
  const [file, setFile] = useState(null)
  useEffect(() => {
    let current = true
    load(url).then(
      (src) => current && setFile({ url, src }),
      (error) => current && onError(error),
    )
    return () => {
      current = false
    }
  }, [url]) // eslint-disable-line react-hooks/exhaustive-deps
  return file?.url === url ? file.src : null
}
