import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { FiExternalLink, FiInbox, FiMail, FiPhone, FiSearch, FiTrash2, FiUser } from 'react-icons/fi'
import { useAuthStore } from '../../store/authStore'
import { useProperties } from '../context/ContentContext'
import { api } from '../lib/api'
import { siteUrl } from '../lib/site'
import { LEAD_STATUSES, useFilteredLeads, useLeads } from './LeadsContext'
import { Alert, Badge, Button, Card, ConfirmButton, EmptyState, PageHeader, SearchInput, Skeleton, focusRing } from './components/ui'
import { timeAgo, useAdminTitle } from './adminUtils'

const FILTERS = [{ value: 'all', label: 'All' }, ...LEAD_STATUSES]

const matches = (lead, q) =>
  [lead.name, lead.email, lead.phone, lead.message, lead.source, lead.unitAttributions?.[0]?.unitLabel, lead.owner?.name]
    .filter(Boolean)
    .some((field) => String(field).toLowerCase().includes(q))

const chip = (active, tone = 'border-blue-500 bg-blue-50 text-blue-700') =>
  `inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border px-3 text-xs font-medium transition-colors ${focusRing} ${
    active ? tone : 'border-gray-300 bg-white text-gray-600 hover:border-gray-400 hover:text-gray-900'
  }`

/**
 * Enquiries from the website's forms. Whoever opens one first answers it to the end, so the
 * details stay closed until someone presses Open, and the owner's name is on every card.
 */
export default function LeadsPage() {
  useAdminTitle('Leads')
  const inbox = useLeads()
  const { summary } = inbox
  // "Show filtered" swaps the inbox for the submissions the spam checks caught
  // — kept, not dropped, so a person who tripped one by mistake can be found
  // here and moved back.
  const [showFiltered, setShowFiltered] = useState(false)
  const filteredList = useFilteredLeads(showFiltered)
  const list = showFiltered ? filteredList : inbox
  const { leads, error, reload, hasMore, loadMore, loadingMore } = list
  const properties = useProperties()
  const [params, setParams] = useSearchParams()
  const { hash } = useLocation()
  const [query, setQuery] = useState('')

  // In the URL so the dashboard can link straight to "new", and a filtered
  // view survives a reload.
  const filter = FILTERS.some((f) => f.value === params.get('status')) ? params.get('status') : 'all'
  const setFilter = (value) =>
    setParams(
      (p) => {
        if (value === 'all') p.delete('status')
        else p.set('status', value)
        return p
      },
      { replace: true },
    )

  const slugsByProperty = useMemo(() => Object.fromEntries(properties.map((p) => [p.id, p.slug])), [properties])

  // The inbox's chips count every lead on the server; the list holds only the
  // pages loaded so far. The filtered view counts what it has loaded.
  const counts = useMemo(() => {
    if (!showFiltered && summary?.byStatus) return { all: summary.total, ...summary.byStatus }
    const c = { all: leads?.length ?? 0 }
    for (const l of leads ?? []) c[l.status] = (c[l.status] ?? 0) + 1
    return c
  }, [leads, showFiltered, summary])

  const q = query.trim().toLowerCase()
  const shown = (leads ?? []).filter((l) => (filter === 'all' || l.status === filter) && (!q || matches(l, q)))

  // The dashboard and the hand-over notice link to one lead by hash. The router doesn't scroll to
  // hashes on its own, so this does — once per link, when the list it points into exists.
  const scrolledTo = useRef(null)
  useEffect(() => {
    if (!hash || !leads || scrolledTo.current === hash) return
    scrolledTo.current = hash
    document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' })
  }, [hash, leads])

  return (
    <div>
      <PageHeader
        title="Leads"
        description="Enquiries from the contact, brochure and floor-plan forms on the public site. Whoever opens one first answers it to the end."
      />

      <div className="mt-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => (
            <button key={f.value} type="button" aria-pressed={filter === f.value} onClick={() => setFilter(f.value)} className={chip(filter === f.value)}>
              {f.label}
              <span className="tabular-nums">{counts[f.value] ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            aria-pressed={showFiltered}
            onClick={() => setShowFiltered((on) => !on)}
            className={chip(showFiltered, 'border-amber-500 bg-amber-50 text-amber-700')}
          >
            Show filtered
            {summary?.filtered != null && <span className="tabular-nums">{summary.filtered}</span>}
          </button>
          <SearchInput value={query} onChange={setQuery} placeholder="Search name, email, unit…" label="Search leads" icon={FiSearch} />
        </div>
      </div>

      {showFiltered && (
        <p className="mt-4 max-w-prose text-sm leading-relaxed text-gray-500">
          Submissions the spam checks caught: a hidden field a person never sees was filled in, or the form was sent
          faster than anyone could type it. Nobody was emailed about these. If one is a real enquiry, move it to the
          inbox.
        </p>
      )}

      {error && (
        <div className="mt-4">
          <Alert action={<Button size="sm" onClick={reload}>Try again</Button>}>{error}</Alert>
        </div>
      )}

      <div className="mt-4 flex flex-col gap-3">
        {!leads && !error && Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28" />)}

        {leads?.length === 0 &&
          (showFiltered ? (
            <EmptyState icon={FiInbox} title="Nothing filtered">
              Nothing has tripped the spam checks.
            </EmptyState>
          ) : (
            <EmptyState icon={FiInbox} title="No enquiries yet">
              Submissions from the contact, brochure and floor-plan forms land here.
            </EmptyState>
          ))}

        {leads?.length > 0 && shown.length === 0 && (
          <EmptyState icon={FiSearch} title="No leads match" action={<Button size="sm" onClick={() => { setQuery(''); setFilter('all') }}>Clear filters</Button>}>
            Try another status or search term.
          </EmptyState>
        )}

        {shown.map((lead) => (
          <LeadCard
            key={lead.id}
            lead={lead}
            list={list}
            unitSlug={slugsByProperty[lead.unitAttributions?.[0]?.propertyId]}
          />
        ))}

        {/* The list arrives a page at a time, newest first. The chips count
            every lead on the server; search covers what has been loaded. */}
        {hasMore && (
          <div className="flex flex-col items-center gap-2 py-4">
            <Button size="sm" onClick={loadMore} disabled={loadingMore}>
              {loadingMore ? 'Loading…' : 'Load older leads'}
            </Button>
            <span className="text-xs text-gray-500">Showing the newest {leads.length}. Search covers these only.</span>
          </div>
        )}
      </div>
    </div>
  )
}

function LeadCard({ lead, list, unitSlug }) {
  const me = useAuthStore((s) => s.user?.id)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const [isOpen, setIsOpen] = useState(false)
  const [opening, setOpening] = useState(false)
  const attribution = lead.unitAttributions?.[0] ?? null
  const isNew = lead.status === 'new'
  const mine = lead.owner?.id === me
  // The server's rule: the person answering an enquiry changes it, or someone who runs the website.
  const mayChange = !lead.owner || mine || hasPermission('website:manage')

  const onOpen = async () => {
    if (isOpen) return setIsOpen(false)
    // Looking through the filtered ones is not answering them.
    if (!lead.owner && !lead.spam) {
      setOpening(true)
      const ok = await list.open(lead.id)
      setOpening(false)
      if (!ok) return undefined
    }
    return setIsOpen(true)
  }

  return (
    <Card
      as="article"
      id={`lead-${lead.id}`}
      aria-labelledby={`lead-${lead.id}-name`}
      className={`scroll-mt-20 p-4 sm:p-5 ${isNew && !lead.spam ? 'border-l-4 border-l-amber-500' : ''}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <div className="mb-1.5 flex flex-wrap items-center gap-2">
            {lead.spam && <Badge tone="danger">Filtered{lead.spamReason ? `: ${lead.spamReason}` : ''}</Badge>}
            {isNew && !lead.spam && <Badge tone="ember">New</Badge>}
            {/* `contact` is the plain enquiry, so there is nothing to say about it. */}
            {lead.source && lead.source !== 'contact' && <Badge>{lead.source}</Badge>}
            {/* Written by the floor-plan enquiry, so the call opens already knowing the unit. */}
            {attribution && <Badge tone="accent">Unit {attribution.unitLabel}</Badge>}
            {attribution?.buildingLabel && <span className="text-xs text-gray-500">{attribution.buildingLabel}</span>}
          </div>
          <h2 id={`lead-${lead.id}-name`} className="text-sm font-semibold text-gray-900">
            {lead.name}
          </h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500">
            <span title={new Date(lead.createdAt).toLocaleString()}>{timeAgo(lead.createdAt)}</span>
            {!lead.spam && (
              <span className={`inline-flex items-center gap-1 ${lead.owner ? '' : 'text-amber-700'}`}>
                <FiUser className="size-3.5" aria-hidden />
                {lead.owner ? (mine ? 'You are answering this' : `${lead.owner.name} is answering this`) : 'Nobody has opened this yet'}
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center">
            <span className="sr-only">Status for {lead.name}</span>
            <select
              value={lead.status}
              onChange={(e) => list.setStatus(lead.id, e.target.value)}
              disabled={!mayChange}
              title={mayChange ? undefined : `${lead.owner.name} is answering this enquiry`}
              className={`min-h-9 cursor-pointer rounded-lg border border-gray-300 bg-white px-2.5 text-xs font-medium text-gray-900 outline-none transition-colors hover:border-gray-400 focus:border-blue-500 disabled:cursor-not-allowed disabled:bg-gray-50 disabled:text-gray-500 ${focusRing}`}
            >
              {LEAD_STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          {lead.spam && (
            <Button size="sm" icon={FiInbox} onClick={() => list.moveToInbox(lead.id)}>
              Move to inbox
            </Button>
          )}
          <Button size="sm" variant={lead.owner || lead.spam || isOpen ? 'secondary' : 'primary'} onClick={onOpen} disabled={opening} aria-expanded={isOpen}>
            {opening ? 'Opening…' : isOpen ? 'Close' : 'Open'}
          </Button>
        </div>
      </div>

      {!isOpen && lead.message && <p className="mt-2 line-clamp-1 max-w-prose text-sm text-gray-600">{lead.message}</p>}

      {isOpen && (
        <div className="mt-4 border-t border-gray-100 pt-4">
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
            <a href={`mailto:${lead.email}`} className={`inline-flex min-h-9 items-center gap-1.5 rounded text-blue-600 hover:underline ${focusRing}`}>
              <FiMail className="size-4" aria-hidden />
              {lead.email}
            </a>
            {lead.phone && (
              <a href={`tel:${lead.phone}`} className={`inline-flex min-h-9 items-center gap-1.5 rounded text-blue-600 hover:underline ${focusRing}`}>
                <FiPhone className="size-4" aria-hidden />
                {lead.phone}
              </a>
            )}
          </div>

          {lead.message && <p className="mt-3 max-w-prose whitespace-pre-wrap text-sm leading-relaxed text-gray-700">{lead.message}</p>}

          {lead.context && Object.keys(lead.context).length > 0 && (
            <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 rounded-lg border border-gray-200 bg-gray-50 p-4 sm:grid-cols-3">
              {Object.entries(lead.context).map(([key, value]) => (
                <div key={key}>
                  <dt className="text-[11px] font-medium text-gray-600">{key}</dt>
                  <dd className="text-sm text-gray-900">{Array.isArray(value) ? value.join(', ') : String(value)}</dd>
                </div>
              ))}
            </dl>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {attribution && unitSlug && (
              <Button
                size="sm"
                href={siteUrl(`/properties/${unitSlug}?unit=${encodeURIComponent(attribution.unitLabel)}`)}
                target="_blank"
                rel="noreferrer"
                icon={FiExternalLink}
              >
                View the unit page
              </Button>
            )}
            {lead.trackerLead && hasPermission('lead:view') && (
              <Button size="sm" to={`/leads?lead=${lead.trackerLead.id}`}>
                Open in tracker Leads
              </Button>
            )}
            {!lead.spam && mayChange && <HandOver lead={lead} onHandOver={list.handOver} />}
            {mayChange && <ConfirmButton icon={FiTrash2} prompt="Delete this enquiry here and on the website?" onConfirm={() => list.remove(lead.id)} />}
          </div>
        </div>
      )}
    </Card>
  )
}

let people = null
/** Who an enquiry can go to. Asked for once: the list is the same for every card. */
const loadPeople = () => (people ??= api.get('/leads/people').catch((err) => { people = null; throw err }))

function HandOver({ lead, onHandOver }) {
  const [choices, setChoices] = useState(null)
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const start = async () => {
    setError(null)
    try {
      setChoices(await loadPeople())
    } catch (err) {
      setError(err.message)
    }
  }
  const send = async () => {
    setBusy(true)
    const ok = await onHandOver(lead.id, to)
    setBusy(false)
    if (ok) {
      setChoices(null)
      setTo('')
    }
  }

  if (!choices) {
    return (
      <>
        <Button size="sm" icon={FiUser} onClick={start}>
          Hand over
        </Button>
        {error && <span className="text-xs text-red-700">{error}</span>}
      </>
    )
  }
  // Someone in sales sees an enquiry only once it is a lead on the tracker's own Leads page.
  const able = choices.filter((p) => p.id !== lead.owner?.id && (p.website || lead.trackerLead))
  return (
    <span className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-2 text-xs text-gray-600">
        Hand over to
        <select
          value={to}
          onChange={(e) => setTo(e.target.value)}
          className={`min-h-9 rounded-lg border border-gray-300 bg-white px-2.5 text-xs text-gray-900 outline-none focus:border-blue-500 ${focusRing}`}
        >
          <option value="">Choose a person…</option>
          {able.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <Button size="sm" variant="primary" disabled={!to || busy} onClick={send}>
        {busy ? 'Handing over…' : 'Hand over'}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setChoices(null)} disabled={busy}>
        Cancel
      </Button>
    </span>
  )
}
