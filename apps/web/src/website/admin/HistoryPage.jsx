import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { FiClock, FiRotateCcw } from 'react-icons/fi'
import { useContentRefetch } from '../context/ContentContext'
import { api } from '../lib/api'
import { SECTIONS } from './content/sectionEditors'
import { Alert, Badge, Button, Card, ConfirmButton, EmptyState, PageHeader, Skeleton, focusRing } from './components/ui'
import { timeAgo, useAdminTitle } from './adminUtils'

const PAGE_SIZE = 30
const KINDS = [
  { value: '', label: 'Everything' },
  { value: 'property', label: 'Properties' },
  { value: 'content', label: 'Page text' },
  { value: 'news', label: 'News' },
]
const ACTIONS = {
  create: { text: 'Added', tone: 'success' },
  update: { text: 'Changed', tone: 'accent' },
  delete: { text: 'Deleted', tone: 'danger' },
  link: { text: 'Tracker link', tone: 'neutral' },
  restore: { text: 'Restored', tone: 'ember' },
}
const WHAT = { property: 'Property', content: 'Page text', news: 'News post' }

/** CAP listings and featured cards are stored as page text; the rest are named by their editor. */
const nameOf = (entry) =>
  entry.entity === 'content' ? (entry.entityKey === 'cap_listings' ? 'CAP / NNN listings' : (SECTIONS.find((s) => s.key === entry.entityKey)?.label ?? entry.label)) : entry.label

/** Field names as stored: `detail.floorPlans` reads better as "floor plans". */
const words = (field) => field.replace(/^detail\./, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase()

/** Every change to the website, and a way back from each. */
export default function HistoryPage() {
  useAdminTitle('History')
  const [params, setParams] = useSearchParams()
  const refetch = useContentRefetch()
  const [entries, setEntries] = useState(null)
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState(null)
  const [done, setDone] = useState(null)
  const kind = params.get('kind') ?? ''

  const load = useCallback(
    async (before) => {
      const query = new URLSearchParams({ limit: String(PAGE_SIZE), ...(kind && { entity: kind }), ...(before && { before }) })
      try {
        const page = await api.get(`/admin/history?${query}`)
        setEntries((list) => (before ? [...(list ?? []), ...page] : page))
        setHasMore(page.length >= PAGE_SIZE)
        setError(null)
      } catch (err) {
        setError(err.message)
      }
    },
    [kind],
  )
  useEffect(() => {
    setEntries(null)
    load()
  }, [load])

  const restore = async (entry) => {
    setDone(null)
    try {
      await api.post(`/admin/history/${entry.id}/restore`)
      await Promise.all([refetch(), load()])
      setDone(`${nameOf(entry)} is back to how it was before that change.`)
    } catch (err) {
      setError(`Could not restore that — ${err.message}`)
    }
  }

  return (
    <div>
      <PageHeader title="History" description="Every change to the website, who made it, and a way to undo it. Undoing is itself recorded, so it can be undone too." />

      <div role="group" aria-label="Show" className="mt-4 flex flex-wrap gap-1.5">
        {KINDS.map((k) => (
          <button
            key={k.value}
            type="button"
            aria-pressed={kind === k.value}
            onClick={() => setParams(k.value ? { kind: k.value } : {}, { replace: true })}
            className={`inline-flex min-h-9 cursor-pointer items-center rounded-lg border px-3 text-xs font-medium transition-colors ${focusRing} ${
              kind === k.value ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-300 bg-white text-gray-600 hover:border-gray-400 hover:text-gray-900'
            }`}
          >
            {k.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="mt-4">
          <Alert action={<Button size="sm" onClick={() => load()}>Try again</Button>}>{error}</Alert>
        </div>
      )}
      <p role="status" className={done ? 'mt-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700' : 'sr-only'}>
        {done}
      </p>

      <div className="mt-4">
        {!entries && !error && <Skeleton className="h-64" />}
        {entries?.length === 0 && (
          <EmptyState icon={FiClock} title="No changes yet">
            Changes made from here on are listed, newest first.
          </EmptyState>
        )}
        {entries?.length > 0 && (
          <Card as="ul" className="divide-y divide-gray-100">
            {entries.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2">
                    <Badge tone={ACTIONS[entry.action]?.tone}>{ACTIONS[entry.action]?.text ?? entry.action}</Badge>
                    <span className="text-sm font-medium text-gray-900">{nameOf(entry)}</span>
                    <span className="text-xs text-gray-500">{WHAT[entry.entity]}</span>
                  </p>
                  <p className="mt-1 text-xs text-gray-500">
                    {entry.actorName ?? 'Someone'} · <span title={new Date(entry.createdAt).toLocaleString()}>{timeAgo(entry.createdAt)}</span>
                    {entry.action === 'update' && entry.changed?.length > 0 && ` · ${entry.changed.slice(0, 4).map(words).join(', ')}${entry.changed.length > 4 ? ` and ${entry.changed.length - 4} more` : ''}`}
                  </p>
                </div>
                {entry.restorable && (
                  <ConfirmButton
                    icon={FiRotateCcw}
                    label={entry.action === 'delete' ? 'Bring back' : 'Undo to here'}
                    prompt={entry.action === 'delete' ? 'Put it back on the website?' : `Go back to how it was before this change? Later changes to it are undone too${entry.entity === 'property' ? ', including unit statuses typed in by hand. Check those afterwards.' : '.'}`}
                    confirmLabel={entry.action === 'delete' ? 'Yes, bring it back' : 'Yes, go back'}
                    busyLabel="Restoring…"
                    ariaLabel={`Undo: ${nameOf(entry)}, ${timeAgo(entry.createdAt)}`}
                    onConfirm={() => restore(entry)}
                  />
                )}
              </li>
            ))}
          </Card>
        )}
        {hasMore && (
          <div className="flex justify-center py-4">
            <Button size="sm" onClick={() => load(entries.at(-1).createdAt)}>
              Show older changes
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
