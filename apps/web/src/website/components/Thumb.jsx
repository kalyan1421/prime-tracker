import { useState } from 'react'
import { sized } from '../lib/images'
import { siteUrl } from '../lib/site'

/** A small copy of a photo, or the photo itself when the website has no small copy of it. */
export default function Thumb({ src, size = 'thumb', ...rest }) {
  const [failed, setFailed] = useState(null)
  return <img src={failed === src ? siteUrl(src) : sized(src, size)} alt="" loading="lazy" {...rest} onError={() => setFailed(src)} />
}
