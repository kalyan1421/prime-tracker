import { useEffect, useRef, useState } from 'react'
import { linkChanges } from '../linkChanges'
import { Button } from './ui'

/**
 * A second question before a banner's button is pointed somewhere else. A wrong
 * link on the homepage sends every visitor who clicks it to the wrong page, and
 * nothing on the page looks broken.
 *
 *   const { confirmLinks, linkDialog } = useLinkConfirm()
 *   if (!(await confirmLinks(saved, edited))) return false
 */
export function useLinkConfirm() {
  const dialogRef = useRef(null)
  const [asking, setAsking] = useState(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (asking && dialog && !dialog.open) dialog.showModal()
  }, [asking])

  const answer = (yes) => {
    dialogRef.current?.close()
    asking?.resolve(yes)
    setAsking(null)
  }

  /** Resolves true when no link changed, or the change was confirmed. */
  const confirmLinks = (saved, edited) => {
    const changes = linkChanges(saved, edited)
    if (!changes.length) return Promise.resolve(true)
    return new Promise((resolve) => setAsking({ changes, resolve }))
  }

  const linkDialog = (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault()
        answer(false)
      }}
      aria-labelledby="link-confirm-title"
      className="m-auto w-[calc(100%-2rem)] max-w-lg rounded-xl border border-gray-300 bg-white p-6 text-gray-900 shadow-2xl backdrop:bg-black/50"
    >
      <h2 id="link-confirm-title" className="text-lg font-semibold">
        Change where this banner goes?
      </h2>
      <p className="mt-2 text-sm text-gray-600">Visitors who click it will land on the new page as soon as you save.</p>
      {asking?.changes.map(({ label, from, to }) => (
        <dl key={label} className="mt-4 rounded-lg border border-gray-200 p-3 text-sm">
          <dt className="font-medium">{label}</dt>
          <dd className="mt-1 break-all text-gray-500">Now: {from || 'no link'}</dd>
          <dd className="mt-1 break-all font-medium text-gray-900">New: {to || 'no link'}</dd>
        </dl>
      ))}
      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="ghost" onClick={() => answer(false)} autoFocus className="max-sm:w-full">
          Keep editing
        </Button>
        <Button variant="primary" onClick={() => answer(true)} className="max-sm:w-full">
          Yes, change the link
        </Button>
      </div>
    </dialog>
  )

  return { confirmLinks, linkDialog }
}
