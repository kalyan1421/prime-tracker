import { useEffect, useState } from 'react'
import { api } from '../../lib/api'
import { SelectField, TextField } from './Field'
import { Alert, Button } from './ui'

/**
 * Which tracker project feeds this property's units. The nightly refresh only
 * updates a property somebody has linked here; it never claims one by its
 * address (security audit M3).
 *
 * Saved on its own endpoint, not with the rest of the form, and it leaves the
 * property's updatedAt alone, so linking never collides with an unsaved edit.
 */
export default function TrackerLinkPanel({ propertyId, initialId }) {
  const [linked, setLinked] = useState(initialId ?? null)
  const [projects, setProjects] = useState(null)
  const [choice, setChoice] = useState('')
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    let current = true
    // Without the names, an ID can still be typed.
    api.get('/projects').then((list) => current && setProjects(list), () => current && setProjects([]))
    return () => {
      current = false
    }
  }, [])

  const save = async (trackerProjectId) => {
    setBusy(true)
    setError(null)
    try {
      const saved = await api.put(`/admin/properties/${propertyId}/tracker-link`, { trackerProjectId })
      setLinked(saved?.trackerProjectId ?? null)
      setChoice('')
      setTyped('')
    } catch (err) {
      setError(err?.message || 'The link could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  const project = projects?.find((p) => p.id === linked)
  const next = typed.trim() || choice

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm leading-relaxed text-gray-500">
        {linked ? (
          <>
            Units, statuses and totals follow the tracker project{' '}
            {project ? <strong className="font-medium text-gray-900">{project.name}</strong> : <code className="text-gray-900">{linked}</code>}.
          </>
        ) : (
          <>Not linked: the tracker cannot update this property&apos;s units until it is.</>
        )}
      </p>
      {linked && project && !project.websiteSlug && (
        <p className="text-sm text-amber-700">
          That project is not set to update the website yet, so nothing arrives from it. Whoever manages the project sets its website address.
        </p>
      )}
      {error && <Alert>{error}</Alert>}
      {linked ? (
        <div>
          <Button size="sm" disabled={busy} onClick={() => save(null)}>
            Unlink
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <SelectField
              label="Tracker project"
              value={choice}
              onChange={setChoice}
              options={[
                { value: '', label: projects ? 'Choose a project…' : 'Loading projects…' },
                ...(projects ?? []).map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
            <TextField
              label="Or its ID"
              value={typed}
              onChange={setTyped}
              placeholder="e.g. cmtiyjnbg01bdh360e0mfslii"
              hint="The long ID in the project's address in the tracker."
            />
          </div>
          <div>
            <Button size="sm" variant="primary" disabled={busy || !next} onClick={() => save(next)}>
              Link
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
