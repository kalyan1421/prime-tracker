import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { FiArrowLeft as ArrowLeft } from 'react-icons/fi'
import { useSection, useContentRefetch, useSectionDefaults, useSectionVersion } from '../context/ContentContext'
import { api } from '../lib/api'
import { SECTIONS } from './content/sectionEditors'
import { SECTION_PATHS } from './content/sectionMeta'
import { EditorBar, LeaveGuard, SavedElsewhere } from './components/EditorChrome'
import { useLinkConfirm } from './components/LinkConfirm'
import { mergeFields, stable, useAdminTitle } from './adminUtils'
import { Alert, Button, EmptyState } from './components/ui'

export default function ContentSectionPage() {
  const { section } = useParams()
  const meta = SECTIONS.find((s) => s.key === section)
  const current = useSection(section)
  const version = useSectionVersion(section)
  const defaults = useSectionDefaults(section)
  const refetch = useContentRefetch()
  useAdminTitle(meta?.label ?? 'Site content')

  const [value, setValue] = useState(current)
  // What `value` is compared against to know whether there is anything to
  // save: the section as opened, then as last saved.
  const [baseline, setBaseline] = useState(current)
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState(null)
  const [error, setError] = useState(null)
  // The saved version `baseline` came from. The website refuses a save made from an older one.
  const [startedFrom, setStartedFrom] = useState(version)
  const [conflict, setConflict] = useState(false)
  const { confirmLinks, linkDialog } = useLinkConfirm()

  // Reset local edits whenever a different section is opened.
  useEffect(() => {
    setValue(current)
    setBaseline(current)
    setStartedFrom(version)
    setConflict(false)
    setSavedAt(null)
    setError(null)
  }, [section]) // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = stable(value) !== stable(baseline)

  if (!meta) {
    return (
      <EmptyState
        title="That section doesn't exist"
        action={
          <Button to="/website/content" icon={ArrowLeft}>
            All site content
          </Button>
        }
      >
        It may have been renamed or removed.
      </EmptyState>
    )
  }

  // A value may be an updater of its field — every list editor sends one (see
  // resolveNext in adminUtils).
  const patch = (partial) => setValue((v) => mergeFields(v, partial))

  /** Resolves true when the save landed — LeaveGuard's "Save and leave" relies on it. */
  const save = async ({ force = false } = {}) => {
    if (!force && !(await confirmLinks(baseline, value))) return false
    setSaving(true)
    setError(null)
    setConflict(false)
    // Only what actually differs from the defaults. The editor is seeded from
    // the *merged* object, so saving `value` wholesale wrote every default this
    // section happened to carry into the row — and because the row shadows the
    // code for any key it holds, that froze the copy at whatever it was on the
    // day someone first opened the page. Later edits to DEFAULTS then had no
    // effect and no explanation: interiors_page is the section that already
    // went this way.
    //
    // The API upserts `data` wholesale, so a key left out here is genuinely
    // absent from the row afterwards and falls through to the default again —
    // which also means clearing a field back to its default now un-authors it,
    // rather than pinning the same text forever.
    const authored = Object.fromEntries(
      Object.entries(value).filter(([key, v]) => stable(v) !== stable(defaults[key])),
    )
    const snapshot = value
    try {
      const expectedUpdatedAt = force ? ((await api.get('/admin/content/versions'))[section] ?? null) : startedFrom
      const saved = await api.put(`/content/${section}`, { data: authored, expectedUpdatedAt })
      setStartedFrom(saved.updatedAt)
    } catch (err) {
      setSaving(false)
      if (err?.status === 409) setConflict(true)
      else setError(err.message)
      return false
    }
    setSaving(false)
    setSavedAt(Date.now())
    setBaseline(snapshot)
    refetch()
    return true
  }

  const { Editor } = meta

  return (
    <div className="pb-24">
      <EditorBar
        backTo="/website/content"
        backLabel="Site content"
        title={meta.label}
        viewHref={SECTION_PATHS[section]}
        dirty={dirty}
        saving={saving}
        savedAt={savedAt}
        error={error || conflict}
        onSave={save}
      >
        {meta.description && <p className="mt-2 hidden max-w-prose text-sm text-gray-500 sm:block">{meta.description}</p>}
      </EditorBar>

      <LeaveGuard when={dirty} onSave={save} />
      {linkDialog}

      <div>
        {conflict && (
          <SavedElsewhere onSaveAnyway={() => save({ force: true })}>
            Someone saved this page&apos;s text after you opened it. Saving now would undo their change. Reload to start
            from the latest (your changes here will be lost), or save anyway.
          </SavedElsewhere>
        )}
        {error && (
          <div className="mt-4">
            <Alert>Couldn&apos;t save — {error}</Alert>
          </div>
        )}

        <div className="mt-4 flex flex-col gap-4">
          <Editor value={value} onChange={patch} />
        </div>
      </div>
    </div>
  )
}
